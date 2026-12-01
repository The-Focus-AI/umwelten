# Prompt

```text
Build `examples/16-mcp-tool-search/run.ts`: a lab that checks whether deferring bridged MCP tools behind pi-durable's `tool_search` cuts per-turn prompt tokens without the model picking wrong tools.

Read first: `packages/habitat/src/durable/extensions.ts` (`bridgeMcpClientToExtension`), `node_modules/@earendil-works/pi-durable/dist/tool-search/tool-search.d.ts` and the `deferred` field on `ToolRegistration` in `harness/types.d.ts`, `packages/evaluation/src/coding/extensions.ts` (how `createToolSearchExtension` is installed), and `packages/protocols/src/mcp/client/remote.ts`.

1. Add a `deferred` option to `bridgeMcpClientToExtension` that marks the bridged tools `deferred: true`, with a unit test.
2. In the lab, serve 60 synthetic tools (15 each in billing, calendar, issues, audit-logs, with realistic JSON Schemas and deterministic in-memory data) from a loopback MCP server, and connect them with RemoteMcpClient through the bridge into a DurableHabitat.
3. Define 4 tasks that each need 2–3 specific tools from at least 2 domains and have an exact answer a verifier checks.
4. Run every task in two modes: `direct` (all 60 tools offered) and `tool-search` (tools deferred, `tool_search` installed). Record per-turn prompt tokens, turns, tools called and pass/fail.
5. Offline (default and `--smoke`), script a faux model per mode. Print one PASS/FAIL line per check and exit 1 on any failure: tool-search-cuts-prompt (median per-turn prompt tokens in tool-search mode under half of direct mode); right-tools (every task in both modes calls exactly its expected tools and passes its verifier).
6. `--live --model mycel:<id>` runs the same tasks on a Mycel model (no direct vendor keys, D-28) and prints the same table.
7. Strict TypeScript, no `any`; close servers and the habitat in `finally`. README frontmatter (status built) and a FINDINGS.md with what building it taught us.
```
