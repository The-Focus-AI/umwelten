# Prompt

```text
Build a lab under `examples/13-ui-views-from-tools/`: a `DurableHabitat` agent that answers finance questions from a small ontology and returns each answer twice, a one-line summary for the model and a `ui://` HTML view of the facts for the user. The model must never write HTML.

Read first: `packages/habitat/src/ui-resources.ts` (`buildHabitatUIResource`, `withUIResources`), `packages/habitat/src/durable/extensions.ts` (how tool results carry `details.uiResources` and `ConversationUIResourcesDoc`), `packages/habitat/src/durable/durable-habitat.ts`, and the chat client in `examples/_chat/` (`chat-ui.ts`, `ui/index.html`).

Requirements:
1. `ontology.ts`: classes with display hints (key property, money and date properties, relations to follow), example QuickBooks-style invoices and customers, an "Overdue A/R" rule (more than 30 days past due, excluding GL 6410 pass-through), three queries (overdue-ar, by-customer, why <invoice>), and `chooseView(result)` picking table, grouped or graph from the result's shape.
2. `views.ts`: one self-contained HTML page per result with table, by-customer, graph and facts views, a "Show excluded" toggle, and "Why?" buttons on excluded rows that send an MCP-UI `prompt` action.
3. `agent.ts`: `DurableHabitat.open({ tools: { query_ontology } })` where `query_ontology` is an ordinary @umwelten/pi `tool()` returning `withUIResources(summary, view)`; an offline demo model; the host API the chat client expects (`/api/state`, `/api/chat`, views in the transcript, `ui` settings to hide MCP sources).
4. `run.ts` starts the agent behind `examples/_chat/chat-ui.ts`. `--smoke` asks the three questions and checks, one PASS/FAIL line each, that each called query_ontology, that the user got a ui:// HTML view while the model's tool result has no HTML and stays under 120 tokens, that the answer has the fact it needed from that summary, and that all three views are in ConversationUIResourcesDoc and still in the transcript after reopening habitat.sqlite. `--model mycel:<id>` runs live.
Strict TypeScript, no `any`.
```
