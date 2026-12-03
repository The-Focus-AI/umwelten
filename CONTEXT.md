# CONTEXT.md — Domain Language

Shared domain vocabulary for Umwelten on Pi and Pi Durable.

## Sessions & Sensemaking (`@umwelten/sessions`, `@umwelten/pi`)

- **Source Session**: An immutable persisted conversation produced by an external or durable harness (`pi` JSONL v3 tree, `pi-durable` SQLite conversation, `claude-code`, or `cursor`). Read non-destructively via a `SessionAdapter`.
- **Exploration**: A queryable grouping of one or more `SourceSession` references (`default` per discovered session/fork, `virtual` from a search query, or `saved` under `.umwelten/explorations/`).
- **Conversation Beat**: A deterministic turn boundary (`user` prompt → tool calls → `assistant` answer) extracted without an LLM call.
- **Promotion (`PromotionRouter`)**: Routing distilled session insights into durable repository files: declarative truths → `FACTS.md`, imperative guidance → `AGENTS.md` (`<!-- umwelten:reflections:start/end -->`), and dated notes → `.umwelten/reflections/`.

## Durable Habitats & Self-Contained Runtime (`@umwelten/habitat`, `@umwelten/substrate`)

- **DurableHabitat**: A stateful agent backed by `@earendil-works/pi-durable`'s transactional `Harness` over generic `Storage` (`openNodeSqliteStorage`, `MemoryStorage`, or Postgres) and optional `ExecutionEnv` (`undefined` for zero-container API Habitats, `NodeExecutionEnv` or `pi-env` for coding Habitats).
- **Self-Contained Habitat Runtime (`serveHabitat`)**: Loads a repository's `habitat.json`, attaches the git workspace and SQLite stores (`store/habitat.sqlite` + `data/agent.sqlite`), optionally wraps shell execution in `bwrap` with zero-key proxy env vars (`habitats-auth-proxy`), and serves one canonical HTTP surface (`/health`, `/readyz`, `/a2a`, `/ask`, `/api/*`, `/shell/*` via `@umwelten/substrate/serve`).
- **Umwelten Shell (`@umwelten/substrate`)**: Zero-build plain-ESM component/service runtime and standard reusable panels (`chat`, `beats`, `connections`, `workspace`, `traces`, `fleet-connections`) shared across self-contained Habitats, `habitats-gaia`, and `habitats-mycel`.
- **HabitatHost**: A single Node process multiplexing many `DurableHabitat` SQLite stores on demand (`/habitats/:id/a2a`), evicting idle Harnesses from RAM while keeping scheduled wake timers armed.
- **Owned vs. Mounted Repository**: Each coding Habitat has at most one **Owned** read/write repository and zero or more **Mounted** read-only repositories, enforced by `createRepoScopeExtension` (`ToolTask` `beforeTool` hook).
- **MCP Skill**: A `SKILL.md` instruction package served by an MCP server through the Skills extension (`io.modelcontextprotocol/skills`), with a complete file manifest of `{uri, digest, size}`. Identified by `(serverLabel, uri)`; `name` is only a label. Content is untrusted third-party text, loaded lazily and only after **Skill Approval**.
- **Server Label**: The host-assigned name for a connected MCP server (e.g. `localhost-7701`, `standards`). Skill identity, origin tags (`mcp:<label>`), and qualified names (`<label>/<name>`) use it — never the server's self-reported `serverInfo.name`.
- **Skill Approval**: A user's consent to load one MCP Skill, bound to its `manifestHash` (SHA-256 over the sorted `{uri, digest}` set). Any manifest change revokes it.
- **Active Skill**: An MCP Skill loaded into one conversation (`ActiveMcpSkillsDoc`, kept across forks). While any is active, code-execution tools need per-call approval.
- **A2A Agent Skill**: An entry in an A2A agent card's `skills` — an advertised capability of an agent, with no content. A Habitat may advertise MCP Skills it *serves* as A2A agent skills (`id: mcp-skill:<uri>`), never ones it has *loaded*.
- **Turn Fan-out (`Annotation`)**: Post-turn `GenerationTask` `afterRun` child tasks that compute structured sidecar annotations stored in `ConversationAnnotationsDoc`.

## Evaluation & Judgment (`@umwelten/evaluation`)

- **EvalSuite**: Declarative multi-model runner executing deterministic `VerifyTask`s and LLM-scored `JudgeTask`s over uncapped `@earendil-works/pi-ai` `models.stream()` calls with disk caching and watchdog `AbortSignal` propagation.
- **PairwiseRanker**: Head-to-head Swiss or round-robin LLM judge comparisons producing rating-conserving Elo standings.
- **Judgment (`Jev`)**: Bounded probability estimation (`binary`, `choice`, `ordinal`) evaluated on calibration and proper scoring rules (Brier score, Ranked Probability Score, reliability bins, selective risk).

## Extracted Operational Services (Outside `umwelten`)

- **Mycel & GPU Suppliers (`habitats-mycel`)**: The Mycel Token Exchange (`mycel`), wire-level LLM trace ledger, and outbound WebSocket GPU **Suppliers** (`supplier`) moved to `The-Focus-AI/habitats-mycel`. `@umwelten/pi` connects to Mycel exclusively over OpenAI-compatible HTTP (`X-Mycel-End-User`, integer **Micro-dollar** `$1.00 = 1_000_000` billing on the Exchange side).
- **Zero-Key Auth Proxy (`habitats-auth-proxy`)**: MITM HTTPS egress credential injection and audit logging moved to `The-Focus-AI/habitats-auth-proxy`.
- **Gaia Fleet Manager (`habitats-gaia`)**: Multi-host Habitat fleet hub and node connectors moved to `The-Focus-AI/habitats-gaia`.
