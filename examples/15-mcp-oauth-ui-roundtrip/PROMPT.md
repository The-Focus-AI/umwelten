# Prompt

```text
Build a self-contained lab prototype under `examples/lab-05-mcp-oauth-ui/` testing the full OAuth 2.1 PKCE + Streamable HTTP MCP flow using `createMcpServer` (`@umwelten/protocols`), `RemoteMcpClient`, and `discoverAgentEndpoint`.

Read these files first to match exact types and invariants:
- `docs/specs/interfaces/protocols-and-extensions.md`
- `packages/protocols/src/mcp-serve/server.ts`
- `packages/protocols/src/mcp-serve/types.ts`
- `packages/protocols/src/mcp-serve/memory-store.ts`
- `packages/protocols/src/mcp/client/remote.ts`
- `packages/protocols/src/discovery/discover.ts`

Requirements:
1. Create `examples/lab-05-mcp-oauth-ui/run.ts` (plus `README.md`) with:
   - `--smoke`: fully automated loopback verification on ephemeral ports using a local mock upstream OAuth server (no external browser needed!).
   - `--serve --port 7455`: starts the `createMcpServer` instance on `127.0.0.1:7455` + mock upstream OAuth server so you can connect interactively or test PKCE login manually (`open`/browser).
   - `--probe <url> [--token <bearer>]`: runs `discoverAgentEndpoint` against any MCP or A2A URL.
2. Register two MCP tools in `McpToolRegistrar`:
   - `echo_identity`: proves `userId` and `getUpstreamToken()` resolved cleanly inside the tool handler without exposing raw upstream tokens to the model text.
   - `show_dashboard_card`: uses `buildHabitatUIResource` (or `createUIResource` from `@mcp-ui/server`) to return a concise 1-sentence text summary PLUS an `EmbeddedResource` (`uri: "ui://lab/dashboard"`, `mimeType: "text/html"`) and `_meta` fields.
3. In `--smoke` mode:
   - Call `discoverAgentEndpoint(mcpUrl)` without a token and assert `auth === "oauth-required"`.
   - Perform an automated loopback PKCE authorization-code exchange against `/oauth/register` -> `/oauth/authorize` -> local mock upstream redirect -> `/oauth/upstream-callback` -> `/oauth/token` (never touching `~/.umwelten/mcp-auth`; use a temp dir or in-memory bearer token).
   - Connect using `RemoteMcpClient` (`connect` -> `listTools` -> `callTool` on `show_dashboard_card`) and print the side-by-side **What the Model Sees** vs **What the Human Renders (`_uiResources` + `_meta`)** comparison table, asserting `_uiResources` contains `ui://lab/dashboard` and raw HTML was NOT stuffed into the plain model text!
4. Clean up servers and temp state in `finally` with zero `any` types and strict `tsc --noEmit` cleanliness.
```
