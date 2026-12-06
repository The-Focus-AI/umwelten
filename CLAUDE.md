# CLAUDE.md

Guidance for coding agents working in `The-Focus-AI/umwelten`.

## Architectural Principle

Umwelten builds **strictly what is not built into Pi (`@earendil-works/pi-*`) and Pi Durable (`@earendil-works/pi-durable`)**:
- **Never** re-introduce custom provider wrappers, model catalogs, custom agent loops (`cognition/`, `Stimulus`, `Interaction`, `BaseModelRunner`), custom MCP JSON-RPC clients or servers (use the official `@modelcontextprotocol/client` / `server` SDK 2.x), or custom terminal chat CLIs.
- Cloud providers come directly from `@earendil-works/pi-ai/providers/all` (`builtinModels()`); custom and local OpenAI-compatible endpoints configure through `~/.pi/agent/models.json` (`loadPiModelsJsonInto`).
- Interactive terminal coding sessions use `pi` (`@earendil-works/pi-coding-agent`) with `@umwelten/pi` installed (`pi install ./packages/pi`).

## Hard Rules

1. **No default output-token caps (`standards/uncapped-benchmark-generation`)**: `runPiTurn` in `packages/pi/src/models.ts` MUST call raw `models.stream()` (never `streamSimple()` or `completeSimple()`, which inject `clampMaxTokensToContext`) and MUST leave `maxTokens` `undefined` unless the caller explicitly sets `maxTokens` on that task.
2. **Package manager**: Always use `pnpm` (never `npm`).
3. **Tests**: Always run `pnpm test:run` (never watch-mode `pnpm test`). Prefer end-to-end verification in `docs/specs/` + `docs/runs/` (`session-spec-verify`) and concise contract tests over granular mock-heavy unit tests.
4. **Gemini models**: Never use `gemini-2` models; always use `gemini-3` (e.g. `gemini-3-flash-preview`).
5. **Environment variables**: Prefix live CLI/eval commands with `dotenvx run --` when reading keys from `.env`. `loadEnv()` automatically bridges `GOOGLE_GENERATIVE_AI_API_KEY` → `GEMINI_API_KEY`.
6. **Host-agnostic Durable Agents**: Keep `DurableAgent` and `AgentHost` generic over `pi-durable` `Storage` and `ExecutionEnv` — never couple to Cloudflare Workers / `workerd`.

## Workspace DAG (9 Packages)

```text
@umwelten/substrate   (0 internal deps — isomorphic component/service runtime + Umwelten Shell, 17 built-ins)
@umwelten/protocols   (0 internal deps — OAuth 2.1 mcp-serve + RemoteMcpClient on MCP SDK 2.x, McpSkillHost, @leocavalcante/pi-a2a, createA2AToMcpBridge)
@umwelten/sessions    (0 internal deps — Pi JSONL, Pi Durable SQLite, Claude Code, Cursor → Explorations, search, promotion)
  └── @umwelten/pi    (Installable pi-package extension + thin @earendil-works/pi-ai turn/structured helpers)
        ├── @umwelten/evaluation (EvalSuite, PairwiseRanker Elo, calibrated Jev judgments, scorecards)
        └── @umwelten/agent      (DurableAgent, AgentHost, & self-contained serveAgent() runtime + /mcp + /api/terminal + observeLiveGeneration + OpenAI SSE + A2A 1.0 + repo guards + ui://)
              ↑ (also depends on @umwelten/protocols & @umwelten/substrate)
              └── @umwelten/voice (Streaming voice: cascaded STT/TTS, BYO-LLM edge, dual-brain Gemini Live, tool-safe barge-in, AudioWorklet Substrate panels)

@umwelten/cli + umwelten (CLI entry `sessions | agent up` & published tsup bundle with `.`, `./mcp-serve`, `./substrate`, `./substrate/serve`, `./voice`)
```

Note: Operational services were extracted to separate repositories:
- **Mycel Exchange & Supplier** (`@umwelten/mycel`, `@umwelten/supplier`) → `The-Focus-AI/habitats-mycel`
- **Zero-key MITM Egress Proxy** → `The-Focus-AI/habitats-auth-proxy`
- **Fleet Manager** → `The-Focus-AI/habitats-gaia`

## Key Commands

```bash
pnpm run specs:check                                  # Validate docs/specs, standards, decisions, and runs
pnpm typecheck                                        # Typecheck all 9 packages + examples/**/*.ts + apps/focus-skills
pnpm test:run                                         # Offline contract test suite (~20s)
pnpm lint                                             # ESLint across packages and examples
pnpm -r build                                         # Build packages/umwelten/dist
pnpm run cli -- agent up --dir <path> --port 7460     # Boot a self-contained Agent + Umwelten Shell from agent.json

# Labs (examples/NN-slug/; each README's frontmatter has its smoke command)
pnpm tsx examples/12-durable-store-as-explorations/run.ts      # pi-durable store -> Explorations, read-only
pnpm tsx examples/10-agents-over-a2a/host.ts                   # AgentHost + A2A 1.0 JSON-RPC over SQLite
pnpm run demo:mcp-skills                              # MCP skills chat host ↔ skill server E2E (examples/_chat)
pnpm run demo:focus-skills                            # Focus skills server (apps/focus-skills): GitHub sign-in, skills, usage rows E2E
```

## Specifications (`session-spec-verify`)

Active specs live in [`docs/INDEX.md`](./docs/INDEX.md), [`docs/standards/`](./docs/standards/), [`docs/specs/`](./docs/specs/), [`docs/decisions.jsonl`](./docs/decisions.jsonl), and [`docs/runs/`](./docs/runs/) using the skills in `.agents/skills/{spec-distill,spec-verify}/` (installed from The-Focus-AI/session-spec-verify with the skills CLI and pinned in `skills-lock.json`). Whenever behavior or architecture changes, update the matching spec pack and `docs/decisions.jsonl`, then run `pnpm run specs:check`.

## Publishing Artifacts

To share generated HTML reports or walkthroughs with a human, publish via TheFocus.AI Artifacts (`npx @the-focus-ai/artifacts publish <file|dir>` with `THEFOCUS_ARTIFACTS_TOKEN`) rather than self-hosting.
