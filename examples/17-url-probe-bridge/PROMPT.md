# Prompt

```text
Build a self-contained lab prototype under `examples/lab-08-url-bridge/` that combines a universal URL protocol inspector (`discoverAgentEndpoint`) with a thin MCP-to-A2A bridge translating an A2A `DurableHabitat` (including `ui://` `DataPart` payloads) onto a local Streamable HTTP MCP server.

Read these repo files first:
- `packages/protocols/src/discovery/discover.ts`
- `packages/protocols/node_modules/@leocavalcante/pi-a2a/src/client.ts`
- `packages/habitat/src/ui-resources.ts` (`UI_OUTPUT_MODE`, `HabitatUIResource`)
- `packages/protocols/src/mcp/client/remote.ts`

Requirements:
1. Create `examples/lab-08-url-bridge/run.ts` (plus `README.md`) supporting:
   - `--probe <url> [--token <bearer>]`: runs `discoverAgentEndpoint` and renders normalized `kind`, resolved endpoint `url`, `auth`, `streaming`, and capabilities.
   - `--serve --port 7458`: runs a loopback Warm Paper web UI where you can paste any URL to probe it live AND click to mount an A2A endpoint onto the local bridge (`127.0.0.1:7458`).
   - `--smoke` (and default): runs an end-to-end automated round-trip on ephemeral loopback ports (`127.0.0.1:0`).
2. Bridge mechanics (`A2A -> MCP`):
   - Connect to the target A2A endpoint using `@leocavalcante/pi-a2a/client` (`connectAgent`, `sendText`, `isTask`, `waitForTask`).
   - Expose one MCP tool per A2A skill (or `ask_<agent>`) via `@modelcontextprotocol/sdk`'s `McpServer` + `StreamableHTTPServerTransport` (do NOT roll a custom JSON-RPC MCP client!).
   - When an A2A completed task contains both text parts and a `DataPart` tagged with `outputMode: "text/html+mcp"` (or a `HabitatUIResource`-shaped object), translate it back into a standard MCP `CallToolResult` containing the text block AND a `{ type: "resource", resource: uiResource }` block.
3. In automated `--smoke` mode:
   - Start a mock `DurableHabitat` A2A server whose tool publishes a `ui://bridge/report` resource via `buildHabitatUIResource` / `publishUIResource`.
   - Start an open mock MCP server as a second probe target.
   - Probe both with `discoverAgentEndpoint` (asserting `kind === "a2a"` on one and `kind === "mcp"` on the other).
   - Start the A2A->MCP bridge targeting the `DurableHabitat`, connect `RemoteMcpClient` (`@umwelten/protocols`) to the bridge, call the bridged tool, and verify BOTH the concise text answer AND `_uiResources` preserving `ui://bridge/report` arrive intact at the MCP client!
4. Clean shutdown in `finally`, zero `any` types, strict `tsc --noEmit` passing.
```
