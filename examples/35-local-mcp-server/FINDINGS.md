# Findings — Lab 35: Local Agent Outbound MCP Server (`/mcp`)

1. **Unified `/mcp` Surface Behind Bearer Auth:** `serveAgent()` mounts `createAgentMcpHandler()` at `/mcp`, rejecting unauthenticated calls with `401` (`WWW-Authenticate: Bearer`) when `allowUnauthenticatedLoopback: false` and classifying cleanly via `discoverAgentEndpoint()`.
2. **Tools, `ui://` Views, Skills, and Exclusions:** Authenticated `RemoteMcpClient` sees `ask` plus domain tools (`lookup_item`, preserving embedded `ui://` HTML resources), respects `excludeTools` (`internal_admin` omitted), and lists workspace skills (`demo-skill`) via `skills/list`.
3. **Clean Opt-Out & Model Ref Isolation:** Setting `mcpServer: false` omits `mcpUrl` and returns `404` on `POST /mcp`. During review, we fixed `noMcpSrv` in `run.ts` to construct its own `fauxProvider` matching its `model` ref rather than referencing the primary server's provider name.
