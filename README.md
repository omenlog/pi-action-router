# Jev Subagent Router

A Pi-Bolt extension that classifies each new text task with Jev and either keeps it in the parent agent or delegates it to a specialist using [pi-subagents](https://github.com/nicobailon/pi-subagents) internally.

Configured routes:

- `main` — continue in the parent agent.
- `lint` and `typecheck` — run `.pi/agents/lint-agent.md`.
- `test` — run `.pi/agents/testing-agent.md`.
- `general_question` — run `.pi/agents/general-question-agent.md` for context-free factual questions and lightweight web checks.

Delegated output is stored as a custom session entry, so it is visible in the transcript without being added to the parent model context.

## Setup

The project loads this extension through `.pi/settings.json`. It uses [pi-subagents](https://github.com/nicobailon/pi-subagents) internally as a pinned runtime dependency, so no separate npm installation is required.

Install dependencies with pnpm and provide the Jev credential:

```sh
pnpm install
```

Then:

```sh
export TYPESAFE_API_KEY="..."
pi-bolt
```

Without the key or Jev classifier, tasks continue to the parent agent.

## Execution flow

1. Ignore commands, images, streaming inputs, extension-generated inputs, and print mode.
2. Ask Jev which configured route best matches the input.
3. Continue normally for `main`.
4. For a delegated route, start the configured agent in a fresh context.
5. As soon as pi-subagents accepts the request, mark the original input as handled and leave the parent thread available for more messages.
6. Display the subagent result asynchronously when it finishes.

If pi-subagents cannot start the child, the task falls back to the parent agent. If a child starts and later fails, its failure is displayed rather than automatically repeating the task in the parent.

## Development

```sh
pnpm lint
pnpm test
pnpm typecheck
```
