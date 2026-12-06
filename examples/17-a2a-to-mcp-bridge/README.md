---
title: An A2A agent as an MCP tool
track: protocols
status: folded
tests: Through a thin A2A→MCP bridge, an ordinary MCP client calls an A2A agent as one tool and gets its text answer plus its ui:// view as an MCP embedded resource, without ever holding the agent's A2A token.
needs: [tool-calling]
run: pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts
smoke: pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts --smoke
---

# An A2A agent as an MCP tool

Built from [`PROMPT.md`](./PROMPT.md). What it taught us is in [`FINDINGS.md`](./FINDINGS.md).

![An A2A agent as an MCP tool](./preview.png)

Most hosts (pi, Claude Desktop, Cursor) speak MCP, not A2A. This lab puts a thin bridge in front of a `DurableAgent`'s A2A surface so an MCP client can call it as one tool, `ask_<agent>`, and still get the view the agent's turn produced.

The bridge has to translate what the agent really sends. With `createA2ASurface({ uiResources: true })` a completed task carries each view as a `text/html` **URL artifact** on the agent's origin, behind its bearer token (see [Lab 23](../23-a2a-view-artifacts/)). The bridge fetches that URL with the token it holds and returns the HTML as an MCP `EmbeddedResource` under the view's original `ui://` URI.

The checks:

| Check | What it shows |
| --- | --- |
| `answer-arrives` | The MCP tool result's text is the agent's answer |
| `view-arrives` | The result carries one `ui://` embedded resource with the agent's view HTML, under the URI the agent's tool gave it |
| `token-stays-in-bridge` | Nothing the MCP client receives contains the A2A token or a `/a2a/ui/` URL |

## Run it

```bash
pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts --smoke   # checks, then exit
pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts           # serve the bridge until Ctrl-C
```

Offline, no keys. Everything runs on loopback:

1. A `DurableAgent` with a faux model and one tool, `show_status`, that returns a summary plus a `ui://builds/42` view, served with `createA2ASurface({ uiResources: true, bearerToken })`.
2. `createA2AToMcpBridge` (`@umwelten/protocols`) holds the token. It reads the agent card with pi-a2a's `connectAgent`, names its one MCP tool after it (`ask_build_agent`), and serves it on an official-SDK MCP server (`McpServer` + `createMcpHandler` + `toNodeHandler`). A call sends the message with `sendText`, waits with `waitForTask`, fetches each `text/html` URL artifact on the agent's origin with the token (`fetchA2AViewArtifacts`), and returns the answer text plus one `resource` block per view under its `ui://` URI.
3. The smoke connects `RemoteMcpClient` to the bridge through a fetch that records every response body, so `token-stays-in-bridge` searches exactly what the MCP client received.

## Break it

Make the bridge pass the artifact URL through instead of fetching the HTML: in `packages/protocols/src/a2a/mcp-bridge.ts` (`fetchA2AViewArtifacts`), replace `text: await res.text()` with `text: url.toString()`. The smoke exits 1:

```text
  FAIL  view-arrives: 1 ui:// resource(s): ui://builds/42 (text/html, 67 chars)
  FAIL  token-stays-in-bridge: 3 MCP responses, 1168 bytes, tool result NOT recorded; found /a2a/ui/
```

## Moved out

- **Probing any URL as A2A or MCP** (`discoverAgentEndpoint`) was the other half. Its two bugs, ignoring `supportedInterfaces` and labelling bearer-only MCP as OAuth, were fixed with regression tests (D-30); a URL inspector UI can be its own lab later.

## Known going in

- `packages/agent/src/ui-resources.ts` still exports `uiResourceToA2APart` (`text/html+mcp` DataParts), but the agent's A2A surface doesn't use it; don't build the bridge against that shape.
- pi-a2a 0.5.1 also requires the token for the agent card.
