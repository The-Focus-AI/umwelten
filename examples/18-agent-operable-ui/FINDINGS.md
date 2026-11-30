# What we learned

Not run yet. When it is, record the scorecard (offline and live), whether pull mode held UI SDK's 2-call result inside the iframe, which hosts or renderers supported app-provided tools, and which findings should go through `spec-extract` into [`protocols-and-extensions.md`](../../docs/specs/interfaces/protocols-and-extensions.md). Candidates:

- Controls inside a `ui://` app have accessible names and roles, because agents find controls the same way screen readers do.
- Agent-callable actions are declared explicitly (app tools / `agent: { actions }`), not inferred from the page.
- Agent changes arrive tagged as the agent's and the app can refuse them; destructive ones need a person, approved as the viewing user.
- Emit UI only when the client advertises `io.modelcontextprotocol/ui`, and always return a text fallback.
