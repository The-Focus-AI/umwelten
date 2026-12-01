# Prompt

```text
Build `examples/17-a2a-to-mcp-bridge/run.ts`: a thin bridge that exposes an A2A DurableHabitat as one MCP tool, and an offline smoke that checks an MCP client gets the answer and the habitat's ui:// view without ever seeing the A2A token.

Read first: `examples/23-a2a-view-artifacts/run.ts` (how the habitat's A2A surface sends views: text/html URL artifacts on its origin, behind its bearer token, with the ui:// URI in the artifact's name and part metadata), `packages/habitat/src/durable/durable-habitat.ts` (`createA2ASurface`), `@leocavalcante/pi-a2a/client` (`connectAgent`, `sendText`, `waitForTask`), and `packages/protocols/src/mcp/client/remote.ts`. Don't import from another lab; copy what you need.

1. Start a DurableHabitat on a loopback port with a scripted faux model and one tool returning withUIResources(summary, view), served with createA2ASurface({ uiResources: true, bearerToken }).
2. The bridge holds that token. It serves one MCP tool, `ask_<agent>(message)`, on a loopback MCP server built with the official MCP SDK (no hand-rolled JSON-RPC). On a call it sends the message over A2A, waits for the task, fetches each text/html URL artifact with the token, and returns a CallToolResult with the answer text plus one `{ type: "resource", resource: { uri, mimeType: "text/html", text } }` block per view, using the view's original ui:// URI.
3. `--smoke` connects RemoteMcpClient to the bridge, calls the tool, and prints one PASS/FAIL line per check, exiting 1 on any failure: answer-arrives; view-arrives (one ui:// embedded resource with the habitat's HTML under the tool's URI); token-stays-in-bridge (the token and any /a2a/ui/ URL appear nowhere in what the MCP client received).
4. Strict TypeScript, no `any`; close everything in `finally`. README frontmatter (status built) and a FINDINGS.md with what building it taught us.
```
