# Lab 04: ontology agent with `ui://` result views

A pi-durable `DurableHabitat` that answers Acme finance questions from the Acme FinOps ontology. Each answer goes two ways: the model gets a one-line summary, and the user gets a `ui://` view of the facts. The ontology's display hints pick that view's default layout; the model never writes HTML.

```zsh
pnpm exec tsx examples/lab-04-ontology-ui/run.ts            # agent :7704 + chat UI :7740, offline demo model
pnpm exec tsx examples/lab-04-ontology-ui/run.ts --smoke    # offline, 29 checks, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-04-ontology-ui/run.ts --model mycel:z-ai/glm-5.3-flash [--smoke]
pnpm exec tsx examples/lab-04-ontology-ui/agent.ts --port 7704 [--work-dir dir]   # the agent alone
```

Try "Which invoices count as Overdue A/R?", "Who owes us the most?" and "Why isn't INV-1051 overdue?".

- `ontology.ts`: classes with display hints, example QuickBooks data, the Overdue A/R rule, the three queries, and `chooseView`.
- `views.ts`: one self-contained HTML page per result, with table, by-customer, graph and facts views and a "Show excluded" toggle.
- `agent.ts`: the `DurableHabitat`, the `query_ontology` tool (a plain `tool()` returning `withUIResources`), an offline demo model, the host API, and A2A with views as artifacts.
- `run.ts`: starts the agent behind the existing chat client `examples/mcp-skills-chat/chat-ui.ts`, or runs the smoke test.

Walkthrough and findings: [the lab guide](../labs/04-adaptive-dev-result-ui.md).

[`presentation.html`](./presentation.html) ([published copy](https://artifacts.thefocus.ai/a/ooNhZe16stg)) is a 8-slide deck in the style of [Lab 01's deck](../lab-01-pi-durable/presentation.html), covering the tool bridge, how the ontology picks a view, and the two-way [home lights](../home-lights-mcp/README.md) panel. Open it in a browser and use the arrow keys, `N` for speaker notes, `G` for the slide grid.
