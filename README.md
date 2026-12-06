# Pi Action Router

A classifier-driven action router for Pi. It classifies each new text task with Jev and selects a configured route.

## Current support

At present, the only supported routed action is **subagent delegation** through [pi-subagents](https://github.com/nicobailon/pi-subagents). Subagent routes live under `actionRouter.actions.subagents.routes`. Inputs that do not match a configured route strongly enough remain in the parent agent.

The package uses [pi-subagents](https://github.com/nicobailon/pi-subagents) internally as a pinned runtime dependency.
It does not bundle agent definitions: delegated agent names are resolved from the consumer's normal pi-subagents configuration, such as `.pi/agents/` or `~/.pi/agent/agents/`.

> **Pi-Bolt compatibility:** Pi-Bolt 1.4 bundles Pi 1.7. This package therefore pins `pi-subagents` to `0.89.2` and its development Pi SDK packages to `1.7.0`. Do not upgrade either set independently until Pi-Bolt updates its bundled Pi runtime; mixing them with Pi 1.8 can fail when a subagent starts with `Export named 'decodePrintableKey' not found`.

Delegated output is stored as a custom session entry, so it remains visible in the transcript without being added to the parent model context.

## Setup

Install the package through Pi-Bolt:

```sh
pi-bolt install npm:pi-action-router
```

Provide the Jev credential:

```sh
export TYPESAFE_API_KEY="..."
```

Configure routes under `actionRouter` in the user or project Pi settings:

```json
{
  "actionRouter": {
    "classifier": {
      "threshold": 0.7
    },
    "actions": {
      "subagents": {
        "routes": {
          "lint": {
            "agent": "lint-agent",
            "criteria": "Linting, formatting, or static-analysis tasks."
          }
        }
      }
    }
  }
}
```

The delegated agent must exist in the consumer's agent configuration. Without the API key, Jev classifier, or valid router configuration, tasks continue in the parent agent.

## Execution flow

```mermaid
flowchart TD
    A[New text input] --> B{Eligible input?}
    B -- No: command, image, stream,<br/>extension input, or print mode --> C[Continue in parent]
    B -- Yes --> D[Jev classifies configured routes]
    D --> E{Route matches threshold?}
    E -- No --> C
    E -- Yes --> F[Start configured pi-subagents agent<br/>in a fresh context]
    F --> G{Child started?}
    G -- No --> C
    G -- Yes --> H[Mark input handled; parent remains available]
    H --> I[Display child result asynchronously]
    I --> J{Child succeeded?}
    J -- Yes --> K[Store result as a custom session entry]
    J -- No --> L[Display child failure]
```

1. Ignore commands, images, streaming inputs, extension-generated inputs, and print mode.
2. Ask Jev whether the input matches any configured subagent route and which route fits best.
3. Continue in the parent when the delegation probability is below `classifier.threshold`.
4. For a matching route, start its configured agent in a fresh context.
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
