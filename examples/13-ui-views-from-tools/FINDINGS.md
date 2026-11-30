# What we learned

Smoke: 29/29 offline. Live on `mycel:z-ai/glm-5.3-flash`, the model picked the right query for all three questions.

- **The model sees about 45 tokens; the user sees about 3,100.** Each `query_ontology` result is a 41–48 token summary for the model and a 2,500–3,100 token HTML view for the user. Live on Mycel, GLM-5.3-Flash picked the right query for all three questions and answered from the summary alone.
- **The ontology can pick the view.** Three rules on the result's shape (single focus → graph, grouping relation → grouped, key + money → table) chose a sensible default every time. The model only picks the query.
- **Plain tools can return views.** `DurableHabitat.open({ tools })` used to JSON-stringify a whole tool result into the model's context. Its bridge now splits `withUIResources(...)` results: the `ui://` view goes to `details.uiResources` and `ConversationUIResourcesDoc`, and the model gets only the rest. `query_ontology` is an ordinary `@umwelten/pi` `tool()`.
- **Views are durable.** They are kept in the tool result entry and in `ConversationUIResourcesDoc`, so reopening `habitat.sqlite` restores the transcript with its views.
- **A2A clients get the view too.** With `createA2ASurface({ uiResources: true })` the card advertises `text/html`, and each completed task carries its turn's views as `text/html` URL artifacts under `/a2a/ui/…`. pi-a2a only accepts URL artifacts on the agent's own origin, so the views are served there, behind the same authentication, with an unguessable MAC in the URL and a `sandbox` CSP.
- **The chat client is now agent-neutral.** An agent's `/api/state` can carry `ui: { sources: false, examplePrompt, empty }` to hide the MCP sources sidebar and set its own placeholder and empty state. Views can grow to 2,400px. MCP-UI `prompt`, `tool` and `intent` messages from a view become the user's next turn (the table's **Why?** buttons use this), and `link` opens a new tab.
