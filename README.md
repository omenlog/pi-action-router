# Pi Action Router

A classifier-driven action router for Pi. It classifies each new text task with Jev and selects a configured route.

## Current support

At present, the only supported routed action is **agent delegation**:

- `action: "action"` — continue handling the task in the parent agent.
- `action: "delegate"` — delegate the task to a configured agent through [pi-subagents](https://github.com/nicobailon/pi-subagents).

The package uses [pi-subagents](https://github.com/nicobailon/pi-subagents) internally as a pinned runtime dependency. 
It does not bundle agent definitions: delegated agent names are resolved from the consumer's normal pi-subagents configuration, such as `.pi/agents/` or `~/.pi/agent/agents/`.

Delegated output is stored as a custom session entry, so it remains visible in the transcript without being added to the parent model context.

## Setup

Install the package through Pi:

```sh
pi install npm:pi-action-router
```

Provide the Jev credential:

```sh
export TYPESAFE_API_KEY="..."
```

Configure routes under `actionRouter` in the user or project Pi settings:

```json
{
  "actionRouter": {
    "threshold": 0.7,
    "choices": {
      "main": {
        "action": "action",
        "criteria": "Tasks that should continue in the parent agent."
      },
      "lint": {
        "action": "delegate",
        "agent": "lint-agent",
        "criteria": "Linting, formatting, or static-analysis tasks."
      }
    }
  }
}
```

The delegated agent must exist in the consumer's agent configuration. Without the API key, Jev classifier, or valid router configuration, tasks continue in the parent agent.

## Execution flow

1. Ignore commands, images, streaming inputs, extension-generated inputs, and print mode.
2. Ask Jev which configured route best matches the input.
3. Continue normally for the parent route.
4. For a delegated route, start the configured agent in a fresh context.
5. As soon as pi-subagents accepts the request, mark the original input as handled and leave the parent thread available for more messages.
6. Display the subagent result asynchronously when it finishes.

If pi-subagents cannot start the child, the task falls back to the parent agent. 
If a child starts and later fails, its failure is displayed rather than automatically repeating the task in the parent.

## Development

```sh
pnpm install
pnpm lint
pnpm test
pnpm typecheck
```
