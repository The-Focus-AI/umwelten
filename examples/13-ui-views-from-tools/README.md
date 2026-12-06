---
title: A plain tool returns a ui:// view
track: surfaces
status: folded
tests: A plain tool passed to DurableAgent.open({ tools }) that returns withUIResources gives the model a short summary and the user a ui:// view, and the view stays with the conversation.
needs: [tool-calling]
run: pnpm exec tsx examples/13-ui-views-from-tools/run.ts
smoke: pnpm exec tsx examples/13-ui-views-from-tools/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/ooNhZe16stg
---

# A plain tool returns a ui:// view

A pi-durable `DurableAgent` that answers Acme finance questions from the Acme FinOps ontology. Each answer goes two ways: the model gets a one-line summary, and the user gets a `ui://` view of the facts. The ontology's display hints pick that view's default layout; the model never writes HTML.

![A plain tool returns a ui:// view](./preview.png)

```zsh
pnpm exec tsx examples/13-ui-views-from-tools/run.ts            # serveAgent() + /shell/ on :7740, offline demo model
pnpm exec tsx examples/13-ui-views-from-tools/run.ts --smoke    # offline, 7 checks, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/13-ui-views-from-tools/run.ts --model mycel:z-ai/glm-5.3-flash [--smoke]
pnpm exec tsx examples/13-ui-views-from-tools/agent.ts --port 7704 [--work-dir dir]   # standalone serveAgent()
```

Try "Which invoices count as Overdue A/R?", "Who owes us the most?" and "Why isn't INV-1051 overdue?".

- `ontology.ts`: classes with display hints, example QuickBooks data, the Overdue A/R rule, the three queries, and `chooseView`.
- `views.ts`: one self-contained HTML page per result, with table, by-customer, graph and facts views and a "Show excluded" toggle.
- `agent.ts`: wraps `serveAgent()` from `@umwelten/agent` with the `query_ontology` tool (a plain `tool()` returning `withUIResources`), an offline demo model, the built-in shell (`workbench-layout`, `chat`, `beats`), and A2A with views as artifacts.
- `run.ts`: starts `serveAgent()` in interactive mode at `/shell/`, or runs the smoke test.

## What the smoke checks

| Check | What it shows |
| --- | --- |
| `split: <question>` (×3) | `query_ontology` ran; the user got a `ui://ontology/…` HTML view; the model's tool result has no HTML and is under 120 tokens |
| `answered-from-summary: <question>` (×3) | The answer has the fact it needed from the summary alone |
| `views-kept` | All three views are in `ConversationUIResourcesDoc` and still in the transcript after reopening `agent.sqlite` |

Break it: in `packages/agent/src/durable/extensions.ts`, give the model the whole result (`const forModel = result`). The split checks fail with about 3,000 tokens of HTML in the model's context.

The demo does more than the smoke checks. The ontology's display hints pick each view's layout, the chat client hides its MCP sidebar and turns a view's **Why?** buttons into the next turn, and the agent serves A2A. Those aren't this lab's claim. A2A views have their own lab, [Lab 23](../23-a2a-view-artifacts/); the chat client is checked by `examples/_chat`.

Findings: [FINDINGS.md](./FINDINGS.md).

[`presentation.html`](./presentation.html) ([published copy](https://artifacts.thefocus.ai/a/ooNhZe16stg)) is a 8-slide deck in the style of [Lab 01's deck](../06-durable-crash-resume/presentation.html), covering the tool bridge, how the ontology picks a view, and the two-way [home lights](../14-two-way-mcp-app/README.md) panel. Open it in a browser and use the arrow keys, `N` for speaker notes, `G` for the slide grid.
