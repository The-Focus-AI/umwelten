---
title: Local Agent Outbound MCP Server (/mcp)
track: protocols
status: learned
tests: serveAgent() exposes Streamable HTTP /mcp with ask + domain tools (carrying ui:// resources) + workspace skills behind Bearer SHA-256 auth, excludeTools filtering, and mcpServer: false opt-out.
needs: [tool-calling, mcp]
run: pnpm exec tsx examples/35-local-mcp-server/run.ts
smoke: pnpm exec tsx examples/35-local-mcp-server/run.ts --smoke
---

# 35 · Local Agent Outbound MCP Server

![Local Agent Outbound MCP Server over Streamable HTTP /mcp](./preview.png)

Validates `@umwelten/agent`'s built-in Streamable HTTP `/mcp` server (`createAgentMcpHandler`) in isolation.

## Usage

```bash
# Offline verification (--smoke)
pnpm exec tsx examples/35-local-mcp-server/run.ts --smoke

# Interactive server on http://127.0.0.1:7465/mcp
pnpm exec tsx examples/35-local-mcp-server/run.ts --port 7465 --token dev-secret
```

## Checks (`--smoke`)

| Check | What it proves |
| --- | --- |
| `mcp-bearer-auth` | `POST /mcp` without Bearer token returns `401`; `discoverAgentEndpoint(mcpUrl)` classifies `{ kind: "mcp", auth: "bearer" }`. |
| `mcp-discovery-and-exclude` | Authenticated `discoverAgentEndpoint` lists `ask` and `lookup_item` and excludes `internal_admin`. |
| `mcp-tools-and-ui-resource` | `RemoteMcpClient` calls `lookup_item` (returns JSON text + embedded `ui://` resource) and `ask` (returns durable agent reply). |
| `mcp-skills-exposed` | Authenticated `RemoteMcpClient` sees workspace skill `demo-skill` via `skills/list`. |
| `mcp-opt-out` | `serveAgent({ mcpServer: false })` leaves `mcpUrl` undefined and returns `404` on `POST /mcp`. |
