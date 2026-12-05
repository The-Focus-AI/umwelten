---
title: Two-way MCP App
track: surfaces
status: folded
tests: A ui:// view calls app-only tools on its MCP server through the host without a model turn, while the model changes the same state from chat.
needs: [tool-calling]
run: pnpm tsx examples/14-two-way-mcp-app/server.ts --port 7710
smoke: pnpm exec tsx examples/14-two-way-mcp-app/smoke.ts
deck: https://artifacts.thefocus.ai/a/ooNhZe16stg
---

# Two-way MCP App

A small MCP server whose `ui://home-lights/panel` view is a light panel you can use from the chat in either direction:

![Two-way MCP App](./preview.png)

- **Agent → panel.** Ask "turn off the kitchen and dim the living room to 25%". The model calls `set_light`, and the panel shows the change within 2 seconds, flagging "Changed outside this panel".
- **Panel → server.** Flip a switch or drag a slider. The view calls `set_light` through the host (`tools/call`). No model turn runs, and nothing is added to the transcript.
- **Panel → agent.** "Ask the agent: evening scene" sends a `ui/message`, which becomes your next chat message.

## How the round trip works

![Round trip: flip a switch, ask in chat, evening scene](./round-trip.svg)

1. **Flip a switch.** The panel runs in an iframe and can only talk to the chat page, so it posts a JSON-RPC `tools/call` with an id. The page knows which MCP server the view came from (`data-server="home"`) and sends `POST /api/apps/tools/call` to the agent. The agent calls `RemoteMcpClient.callToolForApp`, which refuses tools the server didn't list or didn't mark visible to apps, and sends a normal MCP `tools/call` to this server. The result comes back the same way, and the page posts it only to the iframe that asked, under the same id. The model is never called.
2. **Ask in chat.** A normal model turn. The model sees `show_lights` and `set_light`, but not `get_lights`, because the agent tool bridge skips app-only tools. The panel finds out on its next `get_lights` poll, which goes through the same path as step 1.
3. **Evening scene.** The panel sends `ui/message`. The page sends its text to `POST /api/chat` as your next message, so the model does the work.

The call goes through the agent rather than from the browser straight to the MCP server. That keeps the MCP connection and its credentials on the server side, where the visibility check runs.

| Tool | Visible to | Purpose |
| --- | --- | --- |
| `show_lights` | model + app | Opens the panel and returns the lights as `structuredContent` |
| `set_light` | model + app | `{room \| "all", on?, brightness?}` |
| `get_lights` | app only (`_meta.ui.visibility: ["app"]`) | The panel polls it; the model never sees it |

## Run it with the chat example

```sh
pnpm tsx examples/14-two-way-mcp-app/server.ts --port 7710
pnpm tsx examples/_chat/agent.ts --port 7702 \
  --model mycel:z-ai/glm-5.3-flash --connect home=http://127.0.0.1:7710/mcp
pnpm tsx examples/_chat/chat-ui.ts --port 7700 --agent http://127.0.0.1:7702
```

Then open http://localhost:7700 and say "Show me the lights in the house". `mycel:` models need `MYCEL_URL` and `MYCEL_API_KEY`; any `provider:model` that `@umwelten/pi` resolves works.

State lives in memory; restart the server to reset the lights.

## Smoke

```sh
pnpm exec tsx examples/14-two-way-mcp-app/smoke.ts
```

Runs offline with no API keys. It starts this server, the `_chat` agent and chat page on free ports, connects the server as `home`, and drives both directions. The view path goes through the host's `POST /api/apps/tools/call`. The model path is a real chat turn with a scripted pi-ai faux model that calls `set_light {room: "kitchen", on: false}`. It prints one `PASS`/`FAIL` line per check (tool visibility, the model's tool set, view get/set without a transcript entry, "all" off, refusals, the round trip, the `ui://` split, and the panel's protocol strings) and exits 1 if any check fails.

The last part of the tools-ui deck ([published](https://artifacts.thefocus.ai/a/ooNhZe16stg), [source](../13-ui-views-from-tools/presentation.html)) walks through this example.
