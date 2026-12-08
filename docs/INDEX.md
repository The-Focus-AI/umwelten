# Umwelten — Modular Specifications & Verification Index

Multi-model evaluation suites, cross-harness **Explorations** and knowledge promotion, host-agnostic **DurableAgents** & self-contained **`serveAgent` runtime**, and the composable **Umwelten Workbench Shell** (`@umwelten/substrate`) — built strictly on top of `@earendil-works/pi-*` and `@earendil-works/pi-durable`.

The operational services have moved to dedicated repositories: Mycel Exchange + GPU Suppliers → `The-Focus-AI/habitats-mycel`, zero-key MITM egress proxy → `The-Focus-AI/habitats-auth-proxy`, and Gaia fleet manager → `The-Focus-AI/habitats-gaia`.

Historical VitePress documentation and numbered ADRs (`0001–0036`) are preserved in [`../docs-archive/`](../docs-archive/).

---

## Operational Defaults & Port Map (`74xx` Block)

| Surface / Setting | Default | Contract |
| :--- | :--- | :--- |
| **Node.js / Package Manager** | `Node.js >= 22.19` (`24 LTS` in CI), `pnpm@11.0.8` | Required for `@earendil-works/pi-*` (`node:sqlite`) and `--experimental-strip-types` |
| **Self-Contained Agent (`umwelten agent up`)** | Port `7460` (configurable) | `serveAgent()` HTTP/A2A/Host-API + jailed `/api/workspace/*` + `/shell/*` (`@umwelten/agent`, `@umwelten/substrate`) |
| **Mycel Exchange (external: `habitats-mycel`)** | Port `7438` (`MYCEL_URL`) | `POST /v1/chat/completions`, `GET /v1/models`, `POST /api/audio/transcribe`, `GET /api/traces` |
| **Auth Proxy (external: `habitats-auth-proxy`)** | Port `7453` / `7454` | Zero-key MITM egress proxy + JSONL audit log (`AUTH_PROXY_AUDIT_FILE`) |
| **Project Working Data** | `.umwelten/` | `explorations/`, `reflections/`, `artifacts/` |

---

## Glossary (`TERM` — Shared Vocabulary)

| Term | Surface Meaning & Boundary | Owning Domain |
| :--- | :--- | :--- |
| **`DurableAgent` / `AgentHost`** | Host-agnostic `@earendil-works/pi-durable` agent wrapper and multiplexed `.sqlite` host (`@umwelten/agent`, zero `Habitat` aliases) | `orchestration` |
| **`serveAgent` / `agent.json`** | Self-contained HTTP/A2A/MCP/Host-API/Shell runtime (`7460` CLI default), manifest (`loadAgentManifest`), `/mcp` (`createAgentMcpHandler`), `/api/terminal` (`attachTerminalWebSocket`), `observeLiveGeneration`, `createOpenAiCompletionsHandler`, and `agent.sqlite` store | `orchestration` |
| **Jailed `/api/workspace/*`** | Workspace file listing (`1000` cap), UTF-8 read/write (`512 KiB` read cap, `realpath` + `lstat` symlink & `.git/` jail), and git diff/commit/push gated by `readOnlyWorkspace` | `orchestration` |
| **3-Rail Workbench (`workbench-layout`)** | Quiet-by-default 5-slot zero-reparenting IDE (`center`, `left`, `right`, extensible `topbar`, transient `popover`/sub-views, `data-wb-slot`, 25 built-ins including `bottom-dock-layout`, `focus-layout`, conversation/review/chart panels, `/shell/llms.txt` contract, `../substrate/ui.js`, `umwelten substrate gallery`, `design.md` theming, `umw.workbench.v2:<path>` state) | `foundation` |
| **Voice Bridge / `VoiceSessionDoc`** | Ephemeral streaming audio/SSE projection (`@umwelten/voice`, `umwelten/voice`: `29` cascaded, `30` BYO-LLM edge, `31` dual-brain Live) over a `DurableAgent` conversation + durable `umwelten.voice` doc | `interfaces` |

---

## External Standards (`docs/standards/`)

Protected, repository-agnostic rules shared across **TheFocus.AI** projects:

- [`standards/portable-agent-skills`](./standards/portable-agent-skills.md) — Kebab-case skill identity and zero-dependency self-contained skill scripts across harnesses.
- [`standards/uncapped-benchmark-generation`](./standards/uncapped-benchmark-generation.md) — No hidden default output-token caps in shared runners; explicit per-task `maxTokens` only.
- [`standards/per-speaker-agent-identity`](./standards/per-speaker-agent-identity.md) — Per-speaker authentication/isolation across A2A/MCP and mandatory `X-Mycel-End-User` attribution.

---

## Conceptual Spec Layers (`docs/specs/`)

### Foundation Layer
- [`foundation/pi-model-runtime`](./specs/foundation/pi-model-runtime.md) — Direct `@earendil-works/pi-ai` `builtinModels()` + `~/.pi/agent/models.json` resolution, uncapped `models.stream()` execution (`runPiTurn`), and constrained structured output (`@umwelten/pi`).
- [`foundation/substrate-composition`](./specs/foundation/substrate-composition.md) — Zero-dependency spatiotemporal component/service runtime, quiet-by-default 5-slot zero-reparenting workbench with 25 built-ins (including ADR 0034 `bottom-dock-layout` & `focus-layout`, interactive Substrate Gallery, and `../substrate/ui.js`), `/shell/llms.txt` authoring contract, isomorphic `design.md` theming compiler + `theme-switcher`, and `ui://` MCP-UI resource projection (`@umwelten/substrate`, `@umwelten/agent`).

### Orchestration Layer
- [`orchestration/durable-habitats`](./specs/orchestration/durable-habitats.md) — Host-agnostic `DurableAgent` and multi-agent `AgentHost` on `@earendil-works/pi-durable` (`Storage` + optional `ExecutionEnv`), Owned/Mounted repo write guards, durable cron schedules, and Turn Fan-out (`@umwelten/agent`).
- [`orchestration/agent-runtime`](./specs/orchestration/agent-runtime.md) — Self-contained `serveAgent` HTTP/A2A/MCP/Shell runtime, `loadAgentManifest` (`agent.json`), bubblewrap/allow-listed sandboxing, `/mcp` (`createAgentMcpHandler`), `/api/terminal` (`attachTerminalWebSocket`), `observeLiveGeneration`, `createOpenAiCompletionsHandler`, jailed `/api/workspace/*` + `readOnlyWorkspace`, `extraApiHandler`, `onUpgrade`, and `umwelten agent up` (`@umwelten/agent`, `@umwelten/cli`).
- [`orchestration/explorations-and-reflection`](./specs/orchestration/explorations-and-reflection.md) — Cross-harness `SourceSession` adapters (Pi JSONL v3, `pi-durable` SQLite, Claude Code, Cursor), ripgrep `searchSessions`, `Exploration` projection, deterministic beats, and knowledge promotion (`@umwelten/sessions`).
- [`orchestration/evaluation-and-ranking`](./specs/orchestration/evaluation-and-ranking.md) — `EvalSuite` (`VerifyTask`, `JudgeTask`), `PairwiseRanker` Elo tournaments, calibrated `Jev` probability judgments, caching, and multi-dimension scorecards (`@umwelten/evaluation`).

### Interfaces Layer
- [`interfaces/protocols-and-extensions`](./specs/interfaces/protocols-and-extensions.md) — A2A v1.0 (`@leocavalcante/pi-a2a`), MCP client/server on the official SDK 2.x (protocol `2026-07-28`) preserving `ui://` resources, `createA2AToMcpBridge`, the MCP Skills extension (server catalog, host approval/verification, pi-durable `skill_load`), A2A↔MCP skill mapping, `mcp-serve` OAuth 2.1 server, published `umwelten` CLI bundle, and installable `@umwelten/pi` extensions (`@umwelten/protocols`, `@umwelten/pi`, `@umwelten/cli`, `umwelten`).
- [`interfaces/labs`](./specs/interfaces/labs.md) — Prompt-first labs under `examples/NN-<slug>/` that each test one thing (README frontmatter, `PROMPT.md`, `FINDINGS.md`, offline `--smoke`), independent lab code, and the site's per-lab pages grouped by track.
- [`interfaces/voice-interaction`](./specs/interfaces/voice-interaction.md) — Streaming conversational voice (`@umwelten/voice`, `umwelten/voice`: cascaded STT→LLM→TTS, OpenAI-compatible BYO-LLM voice edge, dual-brain Gemini 3.8 Live + `DurableAgent` `NON_BLOCKING` delegation, tool-safe barge-in) over zero-dependency `@umwelten/substrate` Shell components.

---

## Ledgers & Immutable Verification Runs

- [`decisions.jsonl`](./decisions.jsonl) — Append-only JSONL record of architectural choices and simplifications (`D-1`..`D-67`).
- [`runs/`](./runs/) — Immutable timestamped verification outputs (`<YYYY-MM-DDTHH-MM-SSZ>_<short-sha[-dirty]>/`).
