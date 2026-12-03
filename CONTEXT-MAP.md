# CONTEXT-MAP.md — Bounded Contexts & Dependencies

Umwelten focuses on reusable SDK building blocks, the Self-Contained Habitat Runtime, and the Umwelten Shell layered cleanly atop `@earendil-works/pi-*` and `@earendil-works/pi-durable`:

1. **Sensemaking & Pi Extension** (`@umwelten/sessions` → `@umwelten/pi`)
   - Ingests `SourceSession`s from Pi JSONL v3, Pi Durable SQLite, Claude Code, and Cursor; projects `Exploration`s; runs ripgrep search; promotes knowledge into `FACTS.md` and `AGENTS.md`.
   - `@umwelten/pi` also provides the thin, uncapped `runPiTurn` / `runPiStructuredObject` helpers over `@earendil-works/pi-ai` and the HTTP client (`registerMycelProviderOn`, `createMycelAI`, `listMycelModels`) for calling an external Mycel Exchange over OpenAI-compatible HTTP.
2. **Evaluation & Calibration** (`@umwelten/evaluation` → `@umwelten/pi`)
   - `EvalSuite`, `PairwiseRanker` (Elo), `Jev` probability judgments, and `combine` / `Reporter` scorecards.
3. **Protocols & Composable Shell** (`@umwelten/protocols`, `@umwelten/substrate`)
   - `@umwelten/protocols`: OAuth 2.1 `mcp-serve` server framework, `RemoteMcpClient` on the official MCP SDK 2.x (protocol `2026-07-28`, preserving `ui://` `EmbeddedResource`s), the MCP Skills extension host (`McpSkillHost`), and `@leocavalcante/pi-a2a`.
   - `@umwelten/substrate`: Zero-dependency isomorphic component/service runtime and the reusable zero-build ESM **Umwelten Shell** (`chat`, `beats`, `connections`, `workspace`, `traces`, `fleet-connections`) served via `@umwelten/substrate/serve`.
4. **Durable Habitats & Self-Contained Runtime** (`@umwelten/habitat` → `@umwelten/pi`, `@umwelten/protocols`, `@umwelten/substrate`)
   - Host-agnostic `DurableHabitat` and `HabitatHost` over `pi-durable` `Storage` + `ExecutionEnv`, `createMcpSkillsExtension`, and `serveHabitat()` (`habitat.json` manifest loader, `bwrap` sandboxed shell, Beat Lens, canonical HTTP/A2A/Host-API + `/shell/*` server, exposed via `umwelten habitat up`).

## Extracted Operational Services (Separate Repositories)

- **The Token Exchange & GPU Suppliers (`The-Focus-AI/habitats-mycel`)**: `@umwelten/mycel` (Exchange gateway, wire-level tracing, micro-dollar ledger) and `@umwelten/supplier` (outbound WebSocket GPU Supplier dial-in) moved to `habitats-mycel`. `@umwelten/pi` talks to it strictly over OpenAI-compatible HTTP.
- **Zero-Key Egress Proxy (`The-Focus-AI/habitats-auth-proxy`)**: The MITM HTTPS credential-injecting proxy and audit vault moved to `habitats-auth-proxy` (with zero `umwelten` dependencies).
- **Fleet Manager (`The-Focus-AI/habitats-gaia`)**: Multi-host fleet orchestration (`gaia-hub` + `gaia-node` running `serveHabitat()` and dialing into the fleet) moved to `habitats-gaia`.
