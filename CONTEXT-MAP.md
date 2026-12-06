# CONTEXT-MAP.md — Bounded Contexts & Dependencies

Umwelten focuses on reusable SDK building blocks, the Self-Contained Agent Runtime, the Umwelten Shell, and Conversational Voice layered cleanly atop `@earendil-works/pi-*` and `@earendil-works/pi-durable`:

1. **Sensemaking & Pi Extension** (`@umwelten/sessions` → `@umwelten/pi`)
   - Ingests `SourceSession`s from Pi JSONL v3, Pi Durable SQLite, Claude Code, and Cursor; projects `Exploration`s; runs ripgrep search; promotes knowledge into `FACTS.md` and `AGENTS.md`.
   - `@umwelten/pi` also provides the thin, uncapped `runPiTurn` / `runPiStructuredObject` helpers over `@earendil-works/pi-ai` (`builtinModels()` + `~/.pi/agent/models.json`).
2. **Evaluation & Calibration** (`@umwelten/evaluation` → `@umwelten/pi`)
   - `EvalSuite`, `PairwiseRanker` (Elo), `Jev` probability judgments, coding benchmarks (`runCodingBenchmark`), and `combine` / `Reporter` scorecards.
3. **Protocols & Composable Shell** (`@umwelten/protocols`, `@umwelten/substrate`)
   - `@umwelten/protocols`: OAuth 2.1 `mcp-serve` server framework, `RemoteMcpClient` on the official MCP SDK 2.x (protocol `2026-07-28`, preserving `ui://` `EmbeddedResource`s), the MCP Skills extension host (`McpSkillHost`), `@leocavalcante/pi-a2a`, and `createA2AToMcpBridge`.
   - `@umwelten/substrate`: Zero-dependency isomorphic component/service runtime and the reusable zero-build ESM **Umwelten Shell** (17 built-in components including swappable ADR 0034 layouts `workbench-layout`, `bottom-dock-layout`, `focus-layout`, plus `chat`, `beats`, `connections`, `workspace`, `terminal`, `traces`, `fleet-connections`, `theme-switcher`) served via `@umwelten/substrate/serve`.
4. **Durable Agents & Self-Contained Runtime** (`@umwelten/agent` → `@umwelten/pi`, `@umwelten/protocols`, `@umwelten/substrate`)
   - Host-agnostic `DurableAgent` and `AgentHost` over `pi-durable` `Storage` + `ExecutionEnv`, `createMcpSkillsExtension`, `observeLiveGeneration` / `hasRunningTool`, `createOpenAiCompletionsHandler`, and `serveAgent()` (`agent.json` manifest loader, `bwrap` sandboxed shell, dual-scope Session & Beats lens, Streamable HTTP `/mcp`, `/api/terminal` WebSocket, canonical HTTP/A2A/Host-API + `/shell/*` server, exposed via `umwelten agent up`).
5. **Conversational Voice** (`@umwelten/voice` → `@umwelten/agent`, `@umwelten/pi`)
   - Ephemeral streaming voice over `DurableAgent` (`VoiceSessionDoc`, `VoiceMetaEntry`, `SpeakabilityChunker`, tool-safe `handleVoiceBargeIn`, `createCascadedVoiceBridge`, `createByoLlmVoiceBridge`, `createDualBrainLiveBridge`, shared `AudioWorklet` Substrate panels), exported from `umwelten/voice`.

## Extracted Operational Services (Separate Repositories)

- **The Token Exchange & GPU Suppliers (`The-Focus-AI/habitats-mycel`)**: `@umwelten/mycel` (Exchange gateway, wire-level tracing, micro-dollar ledger) and `@umwelten/supplier` (outbound WebSocket GPU Supplier dial-in) moved to `habitats-mycel` (with an example-only client helper in `examples/_shared/mycel.ts`).
- **Zero-Key Egress Proxy (`The-Focus-AI/habitats-auth-proxy`)**: The MITM HTTPS credential-injecting proxy and audit vault moved to `habitats-auth-proxy` (with zero `umwelten` dependencies).
- **Fleet Manager (`The-Focus-AI/habitats-gaia`)**: Multi-host fleet orchestration (`gaia-hub` + `gaia-node` running `serveAgent()` and dialing into the fleet) moved to `habitats-gaia`.
