---
title: An agent operates its own ui:// app
track: surfaces
status: proposed
tests: For state that lives only inside a ui:// app, pull (the host calls tools the app registered) finishes a form task in fewer tool calls and characters read than clicking the app, while push alone can't finish it.
needs: [tool-calling]
run:
smoke:
---

# An agent operates its own ui:// app

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

![An agent operates its own ui:// app](./preview.png)

The other labs cover state that lives on the server: [Lab 13](../13-ui-views-from-tools/) sends a view next to a summary, and [home lights](../14-two-way-mcp-app/) has the model and the view share one MCP server. This lab is about state that lives **only in the view**, like an unsaved form. The agent sent the user a `ui://` settings form and now wants to fill it in. There are three ways:

| Mode | How the agent reaches the form |
| --- | --- |
| push | The app sends its state to the model (`ui/update-model-context`, stable MCP Apps spec). The model can read but not act. |
| pull | The host calls tools the app registered (`app.registerTool`, the draft spec's app-provided tools): UI SDK's generic `snapshot`, `query`, `act`. |
| click | Browser automation against the iframe's accessibility tree. |

The same task runs in each mode. The scorecard counts tool calls, characters returned to the model and wall time, and a run is correct when the form saved once with exactly the task's values.

The checks the build should end with: pull is correct; click is correct; pull uses fewer tool calls and fewer characters than click; push reports that it can't act; the model-facing text never contains the app's HTML.

## Known going in (checked 2026-12-01)

- **ext-apps 2.x on both sides.** `@modelcontextprotocol/ext-apps@^2.1.0` is a root dev dependency and matches the repo's v2 MCP SDK: `App`, `app.registerTool()`, `oncalltool` in the app; `AppBridge` and `PostMessageTransport` from `@modelcontextprotocol/ext-apps/app-bridge` in the host, with `bridge.listTools()` / `bridge.callTool()`.
- **Don't host it with `@mcp-ui/client`.** Its `AppRenderer` ref can't reach host→app `callTool`, and its `AppFrame` depends on ext-apps 1.x. The host creates the sandboxed iframe and connects a 2.x `AppBridge` itself.
- **App-provided tools are draft-spec only.** The app must declare the `tools` capability; record which side refuses if they don't match.
- **UI SDK is `@ui-sdk/web` (`0.1.0-beta.23`)** with `createAgent` and `agentTools` in `@ui-sdk/web/agent`. Its `registerTools` writes to `document.modelContext`, which a sandboxed iframe doesn't have, so register through `app.registerTool`.
- **`snapshot()` sees only UI SDK components**; a bare `<button>` is invisible to it.

## Moved out

- **The person-gate** (`data-agent-confirm` steps approved as the viewing user) is a second question and blocked on identity: there is no `runWithSpeaker` in the code, only in the archived ADR 0005. It can be its own lab once an approval can carry a verified speaker.
- **Driving a view from the chat client** (the page sending `tools/call` to a view on the model's behalf) needs a relay from the agent process to the browser that doesn't exist yet; D-21 holds the design.
