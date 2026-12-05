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

const JevRouterSchema = Schema.Struct({
  threshold: Schema.Finite,
  choices: ChoiceSchema,
});

export type JevRouterConfig = Schema.Schema.Type<typeof JevRouterSchema>;

const TYPESAFE_API_KEY = "TYPESAFE_API_KEY";

function getApiKey() {
  const ApiConfig = Config.String(TYPESAFE_API_KEY);
  return Effect.runSync(Effect.result(ApiConfig));
}

function getSettings(pi: ExtensionAPI) {
  const decoder = Schema.decodeUnknownResult(JevRouterSchema);
  const piSettings = pi.getSettings() as {
    jevRouter?: unknown;
  };

  return decoder(piSettings.jevRouter);
}

export function getConfigs(pi: ExtensionAPI) {
  return Result.all({
    apiKey: Result.mapError(
      getApiKey(),
      (error) => `TYPESAFE_API_KEY is required: ${error.message}`,
    ),
    jev: Result.mapError(
      getSettings(pi),
      (error) => `Invalid jevRouter settings\n${error.message}`,
    ),
  });
}
