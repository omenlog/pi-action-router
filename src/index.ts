import {
  getMarkdownTheme,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { ClassifierApi, ClassifierContext, ClassifierModel } from "@earendil-works/pi-ai";
import { Box, Markdown, parseColor, Spacer, Text } from "@earendil-works/pi-tui";
import { Effect, Result, Context, Fiber } from "effect";
import { getConfigs, type ActionRouterConfig } from "./config.ts";
import { run, type DelegationStartError, type RunningDelegation } from "./delegation.ts";
import { LazyArg } from "effect/Function";
import registerSubagentExtension from "pi-subagents";

type Program = Effect.Effect<any, never, never>;

const sync = (fn: LazyArg<unknown>) => Effect.sync(fn);

class Subagent extends Context.Service<
  Subagent,
  {
    readonly run: (
      pi: ExtensionAPI,
      ctx: ExtensionContext,
      agent: string,
      task: string,
    ) => Effect.Effect<RunningDelegation, DelegationStartError>;
  }
>()("SubagentService") {}

const OUTPUT_ENTRY = "action-router-output";

interface RouterOutput {
  route: string;
  agent: string;
  output: string;
  status: string;
}

function shouldRouteInput(
  event: {
    text: string;
    images?: unknown[];
    source: string;
    streamingBehavior?: string;
  },
  ctx: ExtensionContext,
): boolean {
  if (event.source === "extension" || event.streamingBehavior !== undefined) return false;
  if (ctx.mode === "print") return false;
  if (event.images && event.images.length > 0) return false;
  const text = event.text.trim();
  return Boolean(text) && !text.startsWith("/");
}

function getRouteKey(answer: unknown): string | undefined {
  if (!answer || typeof answer !== "object") return undefined;
  const choice = (answer as { choice?: unknown }).choice;
  return typeof choice === "string" ? choice : undefined;
}

export default function (pi: ExtensionAPI) {
  registerSubagentExtension(pi);
  let criteria: Record<string, string> | undefined;
  let choices: ActionRouterConfig["choices"] | undefined;
  let jev: ClassifierModel<ClassifierApi> | undefined;
  // let sessionActive = false;
  const activeSubagents = new Map<string, RunningDelegation & { fiber: Fiber.Fiber<any> }>();

  pi.registerEntryRenderer<RouterOutput>(OUTPUT_ENTRY, (entry, _options, theme) => {
    const data = entry.data;
    if (!data) return new Text(theme.fg("error", "Invalid action router output"), 0, 0);
    const icon = data.status === "completed" ? theme.fg("success", "✓") : theme.fg("error", "✗");
    const title = theme.bold(`Jev → ${data.route.toUpperCase()}`);
    const details = theme.fg("dim", `(${data.agent}, ${data.status})`);
    const box = new Box(1, 1, (text) => theme.style(text, { bg: parseColor("#262626") }));
    box.addChild(new Text(`${icon} ${title} ${details}`, 0, 0));
    box.addChild(new Spacer(1));
    box.addChild(new Markdown(data.output.trim(), 1, 0, getMarkdownTheme()));
    return box;
  });

  function error(ctx: ExtensionContext, message: string) {
    if (ctx.hasUI) {
      ctx.ui.notify(message, "error");
    } else {
      console.error(message);
    }
  }

  function classifyRoute(
    ctx: ExtensionContext,
    classifier: ClassifierModel<ClassifierApi>,
    args: ClassifierContext,
  ) {
    return Effect.tryPromise({
      try: () => ctx.modelRegistry.classify(classifier, args),
      catch: (error) =>
        `Jev request failed: ${error instanceof Error ? error.message : String(error)}`,
    }).pipe(Effect.map((response) => getRouteKey(response.answers.route)));
  }

  pi.on("session_start", (_, ctx) => {
    const configsResult = getConfigs(pi);

    if (Result.isFailure(configsResult)) {
      error(ctx, configsResult.failure);
      return;
    }

    const configs = configsResult.success;
    choices = configs.router.choices;
    criteria = Object.fromEntries(
      Object.entries(configs.router.choices).map(([name, choice]) => [name, choice.criteria]),
    );
    jev = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest");
    if (!jev) error(ctx, "Jev classifier is unavailable; configure TYPESAFE_API_KEY");
  });

  pi.on("session_shutdown", async (_, ctx) => {
    const delegations = [...activeSubagents.values()];

    await Effect.runPromise(Fiber.interruptAll(delegations.map(({ fiber }) => fiber)));

    for (const delegation of delegations) {
      delegation.cancel();
      ctx.ui.setStatus(`action-router-${delegation.subagentId}`, undefined);
    }

    activeSubagents.clear();
  });

  pi.on("input", async (event, ctx) => {
    const extension = Effect.gen(function* () {
      if (!shouldRouteInput(event, ctx) || !criteria || !choices || !jev)
        return { action: "continue" };
      const routeCriteria = criteria;
      const routeChoices = choices;
      const classifier = jev;

      const classifierArgs = {
        state: { input: event.text },
        questions: {
          route: {
            type: "choice" as const,
            instructions: "Which configured route best matches the user's request in `input`?",
            criteria: routeCriteria,
          },
        },
      };
      const request = classifyRoute(ctx, classifier, classifierArgs).pipe(
        Effect.catch((message) => Effect.sync(() => error(ctx, message))),
      );

      const routeKey = yield* request;
      if (!routeKey || routeKey === "main") return { action: "continue" };

      const choice = routeChoices[routeKey];
      if (!choice || choice.action !== "delegate" || !choice.agent) {
        error(ctx, `Route ${routeKey} does not name a delegate agent`);
        return { action: "continue" };
      }

      const agent = choice.agent;
      const subagent = yield* Subagent;
      const delegation = yield* subagent.run(pi, ctx, agent, event.text.trim());

      const fiber = yield* delegation.result.pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            pi.appendEntry<RouterOutput>(OUTPUT_ENTRY, {
              route: routeKey,
              agent,
              output: result,
              status: "completed",
            });
          }),
        ),
        Effect.catch((failure) => sync(() => error(ctx, failure.message))),
        Effect.ensuring(
          Effect.sync(() => {
            activeSubagents.delete(delegation.subagentId);
            ctx.ui.setStatus(`action-router-${delegation.subagentId}`, undefined);
          }),
        ),
        Effect.forkDetach,
      );

      // storing current session data
      activeSubagents.set(delegation.subagentId, { ...delegation, fiber });

      ctx.ui.setStatus(`action-router-${delegation.subagentId}`, `Running ${agent} subagent...`);

      return { action: "handled" as const };
    });

    const program: Program = extension.pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          error(ctx, failure.message);
          ctx.ui.setStatus("action-router", undefined);
          return { action: "continue" as const };
        }),
      ),
      Effect.provideService(Subagent, { run }),
    );

    return await Effect.runPromise(program);
  });
}
