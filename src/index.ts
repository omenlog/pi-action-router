import {
  getMarkdownTheme,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type {
  ClassifierApi,
  ClassifierContext,
  ClassifierModel,
  ClassifierResult,
} from "@earendil-works/pi-ai";
import { Box, Markdown, parseColor, Spacer, Text } from "@earendil-works/pi-tui";
import { Effect, Result, Context, Fiber } from "effect";
import { getConfigs } from "./config.ts";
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

interface SubagentRoute {
  readonly criteria: string;
  readonly agent: string;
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

function getRouteDecision(
  response: ClassifierResult,
): { route: string; delegationProbability: number } | undefined {
  const route = response.answers.route;
  const shouldDelegate = response.answers.shouldDelegate;
  if (route?.type !== "choice" || shouldDelegate?.type !== "bool") return undefined;

  return {
    route: route.choice,
    delegationProbability: shouldDelegate.probability,
  };
}

export default function (pi: ExtensionAPI) {
  registerSubagentExtension(pi);
  let criteria: Record<string, string> | undefined;
  let routes: Readonly<Record<string, SubagentRoute>> | undefined;
  let threshold: number | undefined;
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
    }).pipe(Effect.map(getRouteDecision));
  }

  pi.on("session_start", (_, ctx) => {
    const configsResult = getConfigs(pi);

    if (Result.isFailure(configsResult)) {
      error(ctx, configsResult.failure);
      return;
    }

    const configs = configsResult.success;
    const router = configs.router;

    routes = router.actions.subagents.routes;
    threshold = router.classifier.threshold;
    criteria = Object.fromEntries(
      Object.entries(routes).map(([name, route]) => [name, route.criteria]),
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
      if (!shouldRouteInput(event, ctx) || !criteria || !routes || threshold === undefined || !jev)
        return { action: "continue" };
      const routeCriteria = criteria;
      const routeConfigs = routes;
      const delegationThreshold = threshold;
      const classifier = jev;

      const classifierArgs = {
        state: {
          input: event.text,
          subagentRoutes: routeCriteria,
        },
        questions: {
          shouldDelegate: {
            type: "bool" as const,
            instructions:
              "Does `input` clearly match at least one specialized route in `subagentRoutes`?",
            criteria: {
              true: "The task is clearly covered by at least one specialized subagent route.",
              false:
                "The task is general, mixed, ambiguous, or not clearly covered by a specialized subagent route.",
            },
          },
          route: {
            type: "choice" as const,
            instructions: "Which specialized subagent route best matches `input`?",
            criteria: routeCriteria,
          },
        },
      };
      const request = classifyRoute(ctx, classifier, classifierArgs).pipe(
        Effect.catch((message) => Effect.sync(() => error(ctx, message))),
      );

      const decision = yield* request;
      if (!decision || decision.delegationProbability < delegationThreshold)
        return { action: "continue" };

      const route = routeConfigs[decision.route];
      if (!route?.agent) {
        error(ctx, `Subagent route ${decision.route} does not name an agent`);
        return { action: "continue" };
      }

      const routeKey = decision.route;
      const agent = route.agent;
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
