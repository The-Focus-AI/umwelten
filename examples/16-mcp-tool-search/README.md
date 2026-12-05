---
title: Many MCP tools behind tool_search
track: protocols
status: proposed
tests: With 60 bridged MCP tools marked deferred and pi-durable's tool_search installed, each turn's prompt carries far fewer tokens than with all 60 schemas offered, and the model still calls the right tools.
needs: [tool-calling]
run:
smoke:
---

# Many MCP tools behind tool_search

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

![Many MCP tools behind tool_search](./preview.png)

An agent connected to several MCP servers sends every tool schema on every turn. pi-durable can hold tools back (`deferred`) until the model finds them with `tool_search`. This lab measures what that saves and whether the model still picks the right tools, on one set of tasks run two ways:

| Mode | What the model is offered |
| --- | --- |
| `direct` | All 60 bridged MCP tool schemas, every turn |
| `tool-search` | `tool_search` only; the 60 MCP tools are deferred until it loads them |

The checks the build should end with: per-turn prompt tokens drop by a large margin in `tool-search` mode, and every task's answer is right with the expected tools called, in both modes. Offline it uses a scripted faux model; live it runs `mycel:` models only (D-28).

## Known going in

- **The MCP bridge can't defer tools yet.** `bridgeMcpClientToExtension` (`packages/agent/src/durable/extensions.ts`) registers every model-visible tool as always offered. pi-durable's `ToolRegistration` has `deferred?: true`; the bridge needs an option to set it. That change is part of building this lab.
- `tool_search` comes from `@earendil-works/pi-durable/tool-search` (`createToolSearchExtension`); `packages/evaluation/src/coding/extensions.ts` shows it installed.

## Moved out

- **Codemode** (one JS snippet chaining tool calls) was a third mode. It's a different question, chaining cost rather than schema cost, and it can be its own lab.
