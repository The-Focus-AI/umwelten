# Lab 04 — Ontology Agent with `ui://` Result Views

- **Goal:** Show how to build the agent half of a chat product from umwelten's pi / pi-durable primitives: a `DurableHabitat` that answers questions from an ontology and returns each answer twice, a one-line summary for the model and a `ui://` view of the facts for the user. Any client that renders `ui://` resources can sit in front of it; here that is the existing `mcp-skills-chat` chat client, unchanged.
- **Modes:** Offline demo model (default, no keys) and any pi model (`--model mycel:<id>` with `MYCEL_URL` and `MYCEL_API_KEY`).
- **Repo Anchors:** [`packages/habitat/src/ui-resources.ts`](../../packages/habitat/src/ui-resources.ts) (`buildHabitatUIResource`), [`packages/habitat/src/durable/extensions.ts`](../../packages/habitat/src/durable/extensions.ts) (`ConversationUIResourcesDoc`, how the MCP bridge keeps `ui://` out of the model's view), [`examples/mcp-skills-chat/chat-ui.ts`](../mcp-skills-chat/chat-ui.ts) (the chat client), [`examples/client-env/run.ts`](../client-env/run.ts) (where the Acme FinOps "Overdue A/R" rule comes from).
- **Prototype:** [`examples/lab-04-ontology-ui/`](../lab-04-ontology-ui/README.md)

---

## 1. What You're Testing

- **Who decides the display:** A query returns typed facts (subject, predicate, object, source). Can display hints in the ontology (which property is the key, which is money or a date, which relations to follow) pick a good layout from the shape of the result, so the model never writes HTML?
- **Model vs. user split:** Does sending the facts to the screen and only a summary to the model keep follow-up turns small?
- **Durability and reach:** Do the views survive a restart with the conversation, and what does an A2A client get?

## 2. Visual Target

```mermaid
flowchart LR
    U["Chat client (mcp-skills-chat/chat-ui.ts)"] -->|"POST /api/chat"| A["DurableHabitat (ontology-agent)"]
    A -->|"query_ontology"| O["Acme FinOps ontology + QuickBooks facts"]
    O -->|"facts + display hints"| A
    A -->|"summary line"| M["Model context"]
    A -->|"details.uiResources ui://ontology/..."| U
    A -->|"ConversationUIResourcesDoc"| S[("habitat.sqlite")]
    P["Other agents"] -->|"A2A SendMessage"| A
```

| Question | Result shape | Opens on |
| :--- | :--- | :--- |
| Which invoices count as Overdue A/R? | rows of one class with a key and money | Table |
| Who owes us the most? | grouped along the `billedTo` relation | By customer |
| Why isn't INV-1051 overdue? | one entity's derived fact | Graph of the links that decide it |

Every view also offers Facts (every fact with its source) and a "Show excluded" toggle for the invoices the rule ruled out.

## 3. Run It

```zsh
pnpm exec tsx examples/lab-04-ontology-ui/run.ts            # agent :7704 + chat UI :7740
pnpm exec tsx examples/lab-04-ontology-ui/run.ts --smoke    # 29 checks, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-04-ontology-ui/run.ts --model mycel:z-ai/glm-5.3-flash --smoke
```

## 4. Interactive Walkthrough

1. Open the chat UI and ask the three questions above. Each answer shows a `Used query_ontology` event, the view, and a one-sentence reply.
2. In the first view, tick **Show excluded**: INV-1051 (GL 6410 pass-through) and INV-1055 (19 days past due) appear in gray; the total stays $6,450.
3. Switch the same view to **Graph** and **Facts**. No new agent turn happens; the page already holds the facts.
4. Click **Why?** on an excluded row. The view sends an MCP-UI `prompt` action, and the chat client sends it as your next message.
5. Run the agent alone with storage on disk (`agent.ts --work-dir /tmp/lab04`), point the chat UI at it (`examples/mcp-skills-chat/chat-ui.ts --agent http://127.0.0.1:7704`), ask a question, then restart the agent: the transcript comes back with its views. The smoke does the same.

## 5. What We Learned

**Deck:** [The Model Gets a Summary, the User Gets the Facts — Lab 04](https://artifacts.thefocus.ai/a/ooNhZe16stg) (unlisted link). The source is [`examples/lab-04-ontology-ui/presentation.html`](../lab-04-ontology-ui/presentation.html). Its last part covers the two-way [home lights](../home-lights-mcp/README.md) example.

- **The model sees about 45 tokens; the user sees about 3,100.** Each `query_ontology` result is a 41–48 token summary for the model and a 2,500–3,100 token HTML view for the user. Live on Mycel, GLM-5.3-Flash picked the right query for all three questions and answered from the summary alone.
- **The ontology can pick the view.** Three rules on the result's shape (single focus → graph, grouping relation → grouped, key + money → table) chose a sensible default every time. The model only picks the query.
- **Plain tools can return views.** `DurableHabitat.open({ tools })` used to JSON-stringify a whole tool result into the model's context. Its bridge now splits `withUIResources(...)` results: the `ui://` view goes to `details.uiResources` and `ConversationUIResourcesDoc`, and the model gets only the rest. `query_ontology` is an ordinary `@umwelten/pi` `tool()`.
- **Views are durable.** They are kept in the tool result entry and in `ConversationUIResourcesDoc`, so reopening `habitat.sqlite` restores the transcript with its views.
- **A2A clients get the view too.** With `createA2ASurface({ uiResources: true })` the card advertises `text/html`, and each completed task carries its turn's views as `text/html` URL artifacts under `/a2a/ui/…`. pi-a2a only accepts URL artifacts on the agent's own origin, so the views are served there, behind the same authentication, with an unguessable MAC in the URL and a `sandbox` CSP.
- **The chat client is now agent-neutral.** An agent's `/api/state` can carry `ui: { sources: false, examplePrompt, empty }` to hide the MCP sources sidebar and set its own placeholder and empty state. Views can grow to 2,400px. MCP-UI `prompt`, `tool` and `intent` messages from a view become the user's next turn (the table's **Why?** buttons use this), and `link` opens a new tab.
