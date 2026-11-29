import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ClassifierApi, ClassifierContext, ClassifierModel } from "@earendil-works/pi-ai";
import { Effect, Result } from "effect"
import { getConfigs } from "./config.ts"

function shouldRouteInput(event: {
	text: string;
	images?: unknown[];
	source: string;
	streamingBehavior?: string;
}, ctx: ExtensionContext): boolean {
	if (event.source === "extension" || event.streamingBehavior !== undefined) return false;
	if (ctx.mode === "print") return false;
	if (event.images && event.images.length > 0) return false;
	const text = event.text.trim();
	return Boolean(text) && !text.startsWith("/");
}

function getRouteKey(answer: unknown): string | undefined {
	if (!answer || typeof answer !== "object") return undefined
	const choice = (answer as { choice?: unknown }).choice
	return typeof choice === "string" ? choice : undefined
}

export default function(pi: ExtensionAPI) {
	let criteria: Record<string, string> | undefined
	let jev: ClassifierModel<ClassifierApi> | undefined

	function error(ctx: ExtensionContext, message: string) {
		if (ctx.hasUI) {
			ctx.ui.notify(message, "error")
		} else {
			console.error(message)
		}
	}

	function info(ctx: ExtensionContext, message: string) {
		if (ctx.hasUI) {
			ctx.ui.notify(message, "info")
		} else {
			console.log(message)
		}
	}

	function classifyRoute(
		ctx: ExtensionContext,
		classifier: ClassifierModel<ClassifierApi>,
		args: ClassifierContext
	) {
		return Effect.tryPromise({
			try: () => ctx.modelRegistry.classify(classifier, args),
			catch: (error) => `Jev request failed: ${error instanceof Error ? error.message : String(error)}`
		}).pipe(
			Effect.map((response) => getRouteKey(response.answers.route))
		)
	}

	pi.on("session_start", (_, ctx) => {
		const configsResult = getConfigs(pi)

		if (Result.isFailure(configsResult)) {
			error(ctx, configsResult.failure)
			return
		}

		const configs = configsResult.success
		criteria = Object.fromEntries(
			Object.entries(configs.jev.choices).map(([name, choice]) => [name, choice.criteria])
		)
		jev = ctx.modelRegistry.findOfType("classifier", "typesafe", "jev-latest")
		if (!jev) error(ctx, "Jev classifier is unavailable; configure TYPESAFE_API_KEY")
	})

	pi.on("input", async (event, ctx) => {
		if (!shouldRouteInput(event, ctx) || !criteria || !jev) return { action: "continue" };
		const routeCriteria = criteria
		const classifier = jev

		const classifierArgs = {
			state: { input: event.text },
			questions: {
				route: {
					type: "choice" as const,
					instructions: "Which configured route best matches the user's request in `input`?",
					criteria: routeCriteria
				}
			}
		}
		const request = classifyRoute(ctx, classifier, classifierArgs).pipe(
			Effect.catch((message) => Effect.sync(() => {
				error(ctx, message)
				return undefined
			}))
		)

		const routeKey = await Effect.runPromise(request)
		return { action: routeKey === "main" ? "continue" : "handled" }
	})
}

