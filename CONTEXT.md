# CONTEXT.md — Domain Language

Shared domain vocabulary for Umwelten on Pi and Pi Durable.

## Sessions & Sensemaking (`@umwelten/sessions`, `@umwelten/pi`)

- **Source Session**: An immutable persisted conversation produced by an external or durable harness (`pi` JSONL v3 tree, `pi-durable` SQLite conversation, `claude-code`, or `cursor`). Read non-destructively via a `SessionAdapter`.
- **Exploration**: A queryable grouping of one or more `SourceSession` references (`default` per discovered session/fork, `virtual` from a search query, or `saved` under `.umwelten/explorations/`).
- **Conversation Beat**: A deterministic turn boundary (`user` prompt → tool calls → `assistant` answer) extracted without an LLM call.
- **Promotion (`PromotionRouter`)**: Routing distilled session insights into durable repository files: declarative truths → `FACTS.md`, imperative guidance → `AGENTS.md` (`<!-- umwelten:reflections:start/end -->`), and dated notes → `.umwelten/reflections/`.

## Durable Agents & Self-Contained Runtime (`@umwelten/agent`, `@umwelten/substrate`, `@umwelten/protocols`)

- **DurableAgent**: A stateful agent backed by `@earendil-works/pi-durable`'s transactional `Harness` over generic `Storage` (`openNodeSqliteStorage`, `MemoryStorage`, or Postgres) and optional `ExecutionEnv` (`undefined` for zero-container API agents, `NodeExecutionEnv` or `pi-env` for coding agents).
- **Self-Contained Agent Runtime (`serveAgent`)**: Loads a repository's `agent.json` (`loadAgentManifest`), attaches the git workspace and SQLite stores (`data/agent.sqlite`), optionally wraps shell execution in `bwrap`, and serves one canonical HTTP surface (`/health`, `/readyz`, `/a2a`, `/mcp` via `createAgentMcpHandler`, `/ask`, `/api/*`, `/api/terminal` WebSocket via `attachTerminalWebSocket`, `/shell/*` via `@umwelten/substrate/serve`). Also provides `observeLiveGeneration` / `hasRunningTool` and `createOpenAiCompletionsHandler` for OpenAI-compatible SSE endpoints.
- **Umwelten Shell (`@umwelten/substrate`)**: Zero-build plain-ESM component/service runtime and 17 standard reusable panels (`workbench-layout`, `bottom-dock-layout`, `focus-layout`, `chat`, `beats`, `connections`, `workspace`, `terminal`, `traces`, `fleet-connections`, `kpi-strip`, `data-table`, `markdown-doc`, `detail-inspector`, `activity-log`, `form-panel`, `theme-switcher`) plus `design.md` theming shared across self-contained agents, `habitats-gaia`, and `habitats-mycel`.
- **AgentHost**: A single Node process multiplexing many `DurableAgent` SQLite stores on demand (`/agents/:id/a2a`), evicting idle Harnesses from RAM while keeping scheduled wake timers armed.
- **A2A → MCP Bridge (`createA2AToMcpBridge`)**: Wraps a remote A2A 1.0 agent as one MCP tool on `@modelcontextprotocol/server`, keeping A2A bearer tokens inside the bridge and fetching same-origin `ui://` HTML artifacts as embedded MCP resources.
- **Owned vs. Mounted Repository**: Each coding agent has at most one **Owned** read/write repository and zero or more **Mounted** read-only repositories, enforced by `createRepoScopeExtension` (`ToolTask` `beforeTool` hook).
- **MCP Skill**: A `SKILL.md` instruction package served by an MCP server through the Skills extension (`io.modelcontextprotocol/skills`), with a complete file manifest of `{uri, digest, size}`. Identified by `(serverLabel, uri)`; `name` is only a label. Content is untrusted third-party text, loaded lazily and only after **Skill Approval**.
- **Server Label**: The host-assigned name for a connected MCP server (e.g. `localhost-7701`, `standards`). Skill identity, origin tags (`mcp:<label>`), and qualified names (`<label>/<name>`) use it — never the server's self-reported `serverInfo.name`.
- **Skill Approval**: A user's consent to load one MCP Skill, bound to its `manifestHash` (SHA-256 over the sorted `{uri, digest}` set). Any manifest change revokes it.
- **Active Skill**: An MCP Skill loaded into one conversation (`ActiveMcpSkillsDoc`, kept across forks). While any is active, code-execution tools need per-call approval.
- **A2A Agent Skill**: An entry in an A2A agent card's `skills` — an advertised capability of an agent, with no content. An agent may advertise MCP Skills it *serves* as A2A agent skills (`id: mcp-skill:<uri>`), never ones it has *loaded*.
- **Turn Fan-out (`Annotation`)**: Post-turn `GenerationTask` `afterRun` child tasks that compute structured sidecar annotations stored in `ConversationAnnotationsDoc`.

## Conversational Voice (`@umwelten/voice`, `umwelten/voice`)

- **Voice Projection (`VoiceSessionDoc`, `VoiceMetaEntry`)**: Streaming audio/SSE layers (`createCascadedVoiceBridge`, `createByoLlmVoiceBridge`, `createDualBrainLiveBridge`) over a `DurableAgent` conversation so voice and text chat share one `agent.sqlite` ledger.
- **`SpeakabilityChunker`**: Turns incremental Markdown LLM deltas into speakable clauses while summarizing fenced code blocks (`"I included a code block; check the chat panel."`) instead of reading raw syntax aloud.
- **Tool-Safe Barge-In (`handleVoiceBargeIn`)**: Aborts active text generation and increments `VoiceSessionDoc.bargeIns` when idle/generating, while preserving already-running durable `ToolTask`s and steering interrupting utterances via `whenBusy: "steer"`.

## Evaluation & Judgment (`@umwelten/evaluation`)

- **EvalSuite**: Declarative multi-model runner executing deterministic `VerifyTask`s and LLM-scored `JudgeTask`s over uncapped `@earendil-works/pi-ai` `models.stream()` calls with disk caching and watchdog `AbortSignal` propagation.
- **PairwiseRanker**: Head-to-head Swiss or round-robin LLM judge comparisons producing rating-conserving Elo standings.
- **Judgment (`Jev`)**: Bounded probability estimation (`binary`, `choice`, `ordinal`) evaluated on calibration and proper scoring rules (Brier score, Ranked Probability Score, reliability bins, selective risk).

## Extracted Operational Services (Outside `umwelten`)

- **Mycel & GPU Suppliers (`habitats-mycel`)**: The Mycel Token Exchange (`mycel`), wire-level LLM trace ledger, and outbound WebSocket GPU **Suppliers** (`supplier`) moved to `The-Focus-AI/habitats-mycel`. Custom OpenAI-compatible endpoints configure via `~/.pi/agent/models.json` (`loadPiModelsJsonInto`) or [`examples/_shared/mycel.ts`](./examples/_shared/mycel.ts) (`X-Mycel-End-User`, integer **Micro-dollar** `$1.00 = 1_000_000` billing on the Exchange side).
- **Zero-Key Auth Proxy (`habitats-auth-proxy`)**: MITM HTTPS egress credential injection and audit logging moved to `The-Focus-AI/habitats-auth-proxy`.
- **Gaia Fleet Manager (`habitats-gaia`)**: Multi-host Habitat fleet hub and node connectors moved to `The-Focus-AI/habitats-gaia`.
