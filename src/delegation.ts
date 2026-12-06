import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Effect, Deferred } from "effect";

const REQUEST_EVENT = "prompt-template:subagent:request";
const STARTED_EVENT = "prompt-template:subagent:started";
const RESPONSE_EVENT = "prompt-template:subagent:response";
const CANCEL_EVENT = "prompt-template:subagent:cancel";

const START_TIMEOUT_MS = 15_000;
const RUN_TIMEOUT_MS = 30 * 60_000;

interface DelegationEvent {
  requestId?: string;
  ownerRunId?: string;
  nodeId?: string;
  runId?: string;
}

interface DelegationResponse extends DelegationEvent {
  status?: string;
  error?: string;
  result?: { kind: "text"; text: string } | { kind: "structured"; value: unknown };
}

export type DelegationStartFailed = {
  readonly _tag: "DelegationStartFailed";
  readonly message: string;
};

export type DelegationStartError = DelegationStartTimeout | DelegationStartFailed;

export type DelegationStartTimeout = {
  readonly _tag: "DelegationStartTimeout";
  readonly message: string;
};

export type SubagentExecutionTimeout = {
  readonly _tag: "SubagentExecutionTimeout";
  readonly message: string;
};

export type SubagentExecutionFailed = {
  readonly _tag: "SubagentExecutionFailed";
  readonly message: string;
};

export interface RunningDelegation {
  readonly result: Effect.Effect<string, SubagentExecutionTimeout | SubagentExecutionFailed>;
  readonly cancel: () => void;
  readonly subagentId: string;
}

function matches(
  payload: DelegationEvent,
  requestId: string,
  ownerRunId: string,
  nodeId: string,
): boolean {
  if (payload.requestId !== requestId) return false;
  if (payload.ownerRunId !== undefined && payload.ownerRunId !== ownerRunId) return false;
  if (payload.nodeId !== undefined && payload.nodeId !== nodeId) return false;
  return true;
}

export function run(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  agent: string,
  task: string,
): Effect.Effect<RunningDelegation, DelegationStartError> {
  const requestId = randomUUID();
  const ownerRunId = `action-router:${ctx.sessionManager.getSessionId()}`;
  const nodeId = `route:${randomUUID()}`;

  return Effect.gen(function* () {
    const startedDeffered = yield* Deferred.make<void, DelegationStartFailed>();

    const unsubscribe = pi.events.on(STARTED_EVENT, (raw) => {
      const event = raw as DelegationEvent;
      if (!matches(event, requestId, ownerRunId, nodeId)) return;
      Deferred.doneUnsafe(startedDeffered, Effect.undefined);
    });

    const resultDeferred = yield* Deferred.make<string, SubagentExecutionFailed>();
    const unsubscribeResponse = pi.events.on(RESPONSE_EVENT, (raw) => {
      const response = raw as DelegationResponse;
      if (!matches(response, requestId, ownerRunId, nodeId)) return;

      if (response.error || response.status !== "completed") {
        Deferred.doneUnsafe(
          resultDeferred,
          Effect.fail({
            _tag: "SubagentExecutionFailed" as const,
            message: response.error ?? `Subagent execution failed ${response.status ?? "unknown"}`,
          }),
        );

        Deferred.doneUnsafe(
          startedDeffered,
          Effect.fail({
            _tag: "DelegationStartFailed" as const,
            message: response.error ?? `Subagent execution failed ${response.status ?? "unknown"}`,
          }),
        );
        return;
      }

      const output =
        response.result?.kind === "text"
          ? response.result.text
          : response.result?.kind === "structured"
            ? JSON.stringify(response.result.value, null, 2)
            : "";

      Deferred.doneUnsafe(resultDeferred, Effect.succeed(output));
    });

    pi.events.emit(REQUEST_EVENT, {
      requestId,
      ownerRunId,
      nodeId,
      agent,
      task,
      context: "fresh",
      cwd: ctx.cwd,
      timeoutMs: RUN_TIMEOUT_MS,
      result: { kind: "text" },
    });

    // wait for the agent to start
    yield* Deferred.await(startedDeffered).pipe(
      Effect.ensuring(Effect.sync(unsubscribe)),
      Effect.timeoutOrElse({
        duration: START_TIMEOUT_MS,
        orElse: () =>
          Effect.fail({
            _tag: "DelegationStartTimeout" as const,
            message: "Subagent did not start in time",
          }),
      }),
      Effect.tapError(() => Effect.sync(unsubscribeResponse)),
    );

    // wait for the agent result
    const result = Deferred.await(resultDeferred).pipe(
      Effect.ensuring(Effect.sync(unsubscribeResponse)),
      Effect.timeoutOrElse({
        duration: RUN_TIMEOUT_MS,
        orElse: () => {
          pi.events.emit(CANCEL_EVENT, { requestId, ownerRunId, nodeId });
          return Effect.fail({
            _tag: "SubagentExecutionTimeout" as const,
            message: "Subagent execution took too much time",
          });
        },
      }),
    );

    const cancel = () => {
      unsubscribe();
      unsubscribeResponse();

      const cancelled = Deferred.doneUnsafe(
        resultDeferred,
        Effect.fail({
          _tag: "SubagentExecutionFailed" as const,
          message: "Subagent execution was cancelled",
        }),
      );

      if (!cancelled) return;

      pi.events.emit(CANCEL_EVENT, { requestId, ownerRunId, nodeId });
    };

    return {
      result,
      cancel,
      subagentId: requestId,
    };
  });
}

