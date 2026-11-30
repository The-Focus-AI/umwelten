# What we learned

Checked live in the chat client on `mycel:z-ai/glm-5.3-flash`: the model chose `show_lights` itself, a switch turned the bedroom on through `set_light` without adding to the transcript, and "turn off the kitchen and dim the living room to 25%" became two `set_light` calls that the panel showed within 2 seconds.

## Answers

- **View tool calls never touch the model.** They go panel → chat page (postMessage) → agent (`POST /api/apps/tools/call`) → `RemoteMcpClient.callToolForApp` → MCP server, and back under the same JSON-RPC id. Routing through the agent keeps the MCP connection and its credentials server-side, where visibility is enforced.
- **`_meta.ui.visibility` decides who sees a tool.** `callToolForApp` refuses tools the server didn't list or didn't mark visible to apps; the habitat bridge skips app-only tools when registering tools for the model. A habitat test fails without that skip.

## Gotchas

- **Views reload when the transcript re-renders.** The host re-sends the view's latest result as `ui/notifications/tool-result` after `ui/notifications/initialized`, or a reloaded panel shows stale state until its next poll.
- **The host has to know which server a view came from.** The chat page tags each iframe with `data-server` when it renders the view.
- **Older MCP-UI views** send `{ type, messageId }` messages and expect `ui-message-received` / `ui-message-response` acknowledgements.
- **The lab had no check of its own.** Its `smoke:` used to be `pnpm run demo:mcp-skills`, which runs `_chat/e2e.ts` and never starts this server. `smoke.ts` now covers both paths offline. The offline `_chat` demo model has no lights rule, so the smoke scripts its own faux model through `startAgent({ model: "faux-home:lights" })` after registering the provider on `getPiModels()`.

## Not done

- The panel learns about the agent's changes by polling every 2 s. A server push is the next step.
- "All off" and the evening scene button were not clicked in the live run.
