# What we learned

## The answer

Yes. A bridge of about 60 lines turns an A2A agent into one MCP tool. An ordinary MCP client (`RemoteMcpClient`) called `ask_build_agent` and got the agent's answer plus its `ui://builds/42` view as an embedded resource, ready for the chat client's view host (`_uiResources`). Nothing the client received contained the A2A token or a `/a2a/ui/` URL. No package code had to change.

## Findings

- **The bridge has to fetch the view, not forward it.** The agent's A2A surface sends a view as a URL artifact behind its bearer token. Passing that URL to an MCP client either fails (no token) or forces the bridge to hand over the token. Fetching it inside the bridge and returning the HTML under the artifact's `ui://` URI (from the part's `metadata.uri`) keeps the token in one place. The break test, which passes the URL through, fails both `view-arrives` and `token-stays-in-bridge`.
- **Only send the token back to the agent's own origin.** An artifact URL is data from the remote agent. The bridge skips any URL whose origin isn't the agent's, so a misbehaving agent can't make it send the token elsewhere.
- **The bridge needs the token before it can name its tool.** pi-a2a 0.5.1 authenticates the agent card (as Lab 23 found), so `connectAgent` gets the token in its `headers` callback before `getAgentCard()`.
- **A "no leak" check has to prove it saw the result.** The first version of `token-stays-in-bridge` passed on any non-empty recording. It now also requires the view's HTML in the recorded bytes, so a recording that missed the tool result can't pass.
- **Examples couldn't import pi-a2a.** It was a dependency of `@umwelten/agent` only, so `@leocavalcante/pi-a2a/client` didn't resolve from `examples/`. It's now a root devDependency (same 0.5.1; the existing `admit` patch applies). `@modelcontextprotocol/server` doesn't resolve from `examples/` either, so the bridge uses `createTestMcpServer` from `@umwelten/protocols`, which wraps the official SDK.

## Not tested

- **A real MCP host** (Claude Desktop, Cursor, the chat example) rendering the view. Only `RemoteMcpClient` was checked.
- **Long tasks.** The faux turn finishes at once; the bridge's MCP call blocks on `waitForTask` with no progress notifications.
- **Many callers.** Every MCP caller shares the bridge's one A2A identity, so they share one conversation on the agent.

## Smoke run

```text
  PASS  answer-arrives: ask_build_agent → "Build 42 is green: 214 tests passed."
  PASS  view-arrives: 1 ui:// resource(s): ui://builds/42 (text/html, 104 chars, the agent's HTML)
  PASS  token-stays-in-bridge: 3 MCP responses, 1207 bytes including the tool result; no A2A token, no /a2a/ui/ URL

  3/3 passed
```

## Fold-back

- Folded the bridge implementation (`createA2AToMcpBridge`, `fetchA2AViewArtifacts`, and supporting types) into [`packages/protocols/src/a2a/mcp-bridge.ts`](../../packages/protocols/src/a2a/mcp-bridge.ts), re-exported from `@umwelten/protocols` ([`packages/protocols/src/index.ts`](../../packages/protocols/src/index.ts)), with unit/integration coverage in [`packages/protocols/src/a2a/mcp-bridge.test.ts`](../../packages/protocols/src/a2a/mcp-bridge.test.ts).
- The package bridge uses `McpServer`, `createMcpHandler`, and `toNodeHandler` directly (removing the lab's `createTestMcpServer` and inline `fetchViews`/`startBridge` helpers), exposes `{ toolName, card, path, handle, listen, close }` for standalone serving or mounting on an existing HTTP server, enforces same-origin artifact fetching with `redirect: "error"`, and redacts bearer tokens and `/a2a/ui/` URLs from any error surfaced to the MCP client.
- `examples/17-a2a-to-mcp-bridge/run.ts` now imports `createA2AToMcpBridge` directly from `@umwelten/protocols`.
