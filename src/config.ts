import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Config, Effect, Result, Schema } from "effect";

const SubagentRouteSchema = Schema.Struct({
  criteria: Schema.String,
  agent: Schema.String,
});

const ActionRouterSchema = Schema.Struct({
  classifier: Schema.Struct({
    threshold: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
  }),
  actions: Schema.Struct({
    subagents: Schema.Struct({
      routes: Schema.Record(Schema.String, SubagentRouteSchema).check(Schema.isMinProperties(1)),
    }),
  }),
});

const TYPESAFE_API_KEY = "TYPESAFE_API_KEY";

function getApiKey() {
  const ApiConfig = Config.String(TYPESAFE_API_KEY);
  return Effect.runSync(Effect.result(ApiConfig));
}

function getSettings(pi: ExtensionAPI) {
  const decoder = Schema.decodeUnknownResult(ActionRouterSchema);
  const piSettings = pi.getSettings() as {
    actionRouter?: unknown;
  };

  return decoder(piSettings.actionRouter);
}

export function getConfigs(pi: ExtensionAPI) {
  return Result.all({
    apiKey: Result.mapError(
      getApiKey(),
      (error) => `TYPESAFE_API_KEY is required: ${error.message}`,
    ),
    router: Result.mapError(
      getSettings(pi),
      (error) => `Invalid actionRouter settings\n${error.message}`,
    ),
  });
}
