import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Config, Effect, Result, Schema } from "effect";

const ChoiceSchema = Schema.Record(
  Schema.String,
  Schema.Struct({
    action: Schema.Literals(["action", "delegate"]),
    criteria: Schema.String,
    agent: Schema.optional(Schema.String),
  }),
);

const ActionRouterSchema = Schema.Struct({
  threshold: Schema.Finite,
  choices: ChoiceSchema,
});

export type ActionRouterConfig = Schema.Schema.Type<typeof ActionRouterSchema>;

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
