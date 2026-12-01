# Prompt

```text
Build a lab under `examples/14-two-way-mcp-app/`: an MCP server for home lights whose `ui://home-lights/panel` view works in both directions inside the chat client in `examples/_chat/`.

Read first: `packages/protocols/src/mcp/client/remote.ts` (`callToolForApp`, `mcpToolVisibility`), `packages/habitat/src/durable/extensions.ts` (`bridgeMcpClientToExtension` skips tools not visible to the model), `examples/_chat/agent.ts` (`POST /api/apps/tools/call`) and `examples/_chat/ui/index.html` (the MCP Apps host: ui/initialize, tools/call, ui/message, ui/open-link).

Requirements:
1. `server.ts` exports `startHomeServer({ port })` and runs standalone with `--port` (default 7710). Five rooms with on/off and brightness, kept in memory.
2. Tools: `show_lights` (model + app) returns the panel view (mime `text/html;profile=mcp-app`) plus `structuredContent.lights`; `set_light` (model + app) takes `{ room | "all", on?, brightness? }`; `get_lights` is app-only (`_meta.ui.visibility: ["app"]`) and must never be offered to the model.
3. The panel speaks MCP Apps JSON-RPC over postMessage: ui/initialize, tools/call for switches, sliders and "All off" (no model turn), a polled get_lights every 2 s that flags rooms "Changed outside this panel", and an "Ask the agent: evening scene" button that sends ui/message so it becomes the next chat message.
4. README with a round-trip diagram (`round-trip.svg`) of the three flows: switch, ask in chat, evening scene.
Verify in a browser with the chat client on a real model (`--model mycel:z-ai/glm-5.3-flash`): the model opens the panel, a switch changes a light without adding to the transcript, and a chat request shows up on the panel. Strict TypeScript, no `any`.
```
