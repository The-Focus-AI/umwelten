# Prompt — Local Agent Outbound MCP Server

Build `examples/35-local-mcp-server/run.ts` demonstrating `@umwelten/agent`'s built-in `/mcp` server (`createAgentMcpHandler` wired inside `serveAgent()`).

1. In interactive mode (`--port N`, `--token SECRET`), boot `serveAgent()` with a `lookup_item` tool returning `withUIResources(...)`, an `internal_admin` tool excluded via `mcpServer.excludeTools`, and a workspace skill `skills/demo-skill/SKILL.md`.
2. In `--smoke` mode, run 5 checks against a temp workspace + faux model:
   - `mcp-bearer-auth`
   - `mcp-discovery-and-exclude`
   - `mcp-tools-and-ui-resource`
   - `mcp-skills-exposed`
   - `mcp-opt-out`
3. Clean up all clients, servers, and temp directories in `finally`. Strict ESM TypeScript, no `any`.
