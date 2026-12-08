# Umwelten

Multi-model evaluations, cross-harness session sensemaking, host-agnostic **Durable Agents**, the self-contained **`serveAgent`** runtime, **Umwelten Shell** (`@umwelten/substrate`), and **Conversational Voice** (`@umwelten/voice`) — built directly on [**Pi**](https://github.com/earendil-works/pi) (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-mcp`) and **Pi Durable** (`@earendil-works/pi-durable`).

Umwelten deliberately avoids re-implementing what Pi already provides (model catalogs, streaming, coding tools, interactive CLI chat, compaction, `models.json`). Instead, it focuses strictly on the capabilities **not built into Pi**:

1. **Installable Pi Extension (`@umwelten/pi`)** — Plug cross-harness session search (`umwelten_session_search`), knowledge promotion (`umwelten_promote_knowledge` → `FACTS.md` / `AGENTS.md` / `.umwelten/reflections/`), `/umwelten-explorations`, and uncapped `runPiTurn` / `runPiStructuredObject` helpers straight into `pi` (Mycel Exchange HTTP helpers moved to `The-Focus-AI/habitats-mycel`, with a local example helper in [`examples/_shared/mycel.ts`](./examples/_shared/mycel.ts)).
2. **Multi-Model Evaluations & Ranking (`@umwelten/evaluation`)** — Declarative `EvalSuite` (`VerifyTask` + LLM `JudgeTask` + multi-step tool benchmarks with uncapped `models.stream()`), Swiss/round-robin `PairwiseRanker` Elo tournaments, calibrated probability judgments (`Jev` / Brier / ECE), and multi-suite cost/speed scorecards.
3. **Cross-Harness Session Sensemaking (`@umwelten/sessions`)** — Read-only adapters for **Pi JSONL v3**, **Pi Durable SQLite** (`agent.sqlite`), **Claude Code**, and **Cursor**, projecting trees and forks into queryable **Explorations** with fast `ripgrep` search and deterministic conversation beats.
4. **Host-Agnostic Durable Agents, Self-Contained Runtime & Protocols (`@umwelten/agent` + `@umwelten/protocols` + `@umwelten/substrate`)** — Run `DurableAgent` instances in-process (`serveAgent()` via `umwelten agent up` and `agent.json`, with optional `bwrap` sandbox, Streamable HTTP `/mcp` via `createAgentMcpHandler`, interactive `/api/terminal` WebSocket via `attachTerminalWebSocket`, `observeLiveGeneration` / `hasRunningTool`, OpenAI-compatible SSE `createOpenAiCompletionsHandler`, dual-scope Session & Beats introspection via `createBeatLens`, `ui://` artifact viewing/promotion, and the zero-build ESM Umwelten Shell at `/shell/*` with 25 built-in components including swappable ADR 0034 layouts `workbench-layout`, `bottom-dock-layout`, and `focus-layout`, `../substrate/ui.js` helpers, and the interactive `umwelten substrate gallery` browser) or multiplex them (`AgentHost`) over `@earendil-works/pi-durable`, alongside Owned R/W vs. Mounted R/O repo guards, durable cron tasks, Turn Fan-out `Annotation` probes, A2A 1.0 serving (`@leocavalcante/pi-a2a/durable`), A2A → MCP bridging (`createA2AToMcpBridge`, `fetchA2AViewArtifacts`), and OAuth 2.1 `mcp-serve`.
5. **Conversational Voice (`@umwelten/voice`, published as `umwelten/voice`)** — Ephemeral streaming acoustic projection over `DurableAgent` (`VoiceSessionDoc`, `VoiceMetaEntry`, `createVoiceController`), cascaded STT→LLM→TTS (`createCascadedVoiceBridge`, `SpeakabilityChunker`), OpenAI SSE BYO-LLM edge (`createByoLlmVoiceBridge`), dual-brain Gemini Live + `DurableAgent` (`createDualBrainLiveBridge`), tool-safe `handleVoiceBargeIn`, and shared zero-dependency `AudioWorklet` Substrate panels (`voicePanelDir()`, `serveVoiceAudioWorklets()`).

> **Operational services live in sibling repositories:** Mycel Exchange & GPU Suppliers (`The-Focus-AI/habitats-mycel`), the zero-key MITM egress proxy (`The-Focus-AI/habitats-auth-proxy`), and the Gaia Fleet Manager (`The-Focus-AI/habitats-gaia`).

---

## Quick Start

### 1. Install the Pi Extension (`@umwelten/pi`)

```bash
pi install ./packages/pi
```

Inside `pi`, you gain:
- `umwelten_session_search` — ripgrep across Pi, Pi Durable SQLite, Claude Code, and Cursor sessions
- `umwelten_promote_knowledge` — route distilled facts and instructions to `FACTS.md`, `AGENTS.md`, or `.umwelten/reflections/`
- `/umwelten-explorations` — inspect projected Explorations for the current workspace

For custom or local OpenAI-compatible endpoints (Mycel, Ollama, vLLM, llama-swap), configure Pi's native `~/.pi/agent/models.json`.

### 2. Run Multi-Model Evaluations (`@umwelten/evaluation`)

```ts
import "@umwelten/pi";
import { z } from "zod";
import { EvalSuite } from "@umwelten/evaluation";

const suite = new EvalSuite({
  name: "car-wash",
  systemPrompt: "Think carefully and give a clear recommendation.",
  temperature: 0.2,
  // Leave maxTokens undefined on benchmarks so models.stream() stays uncapped
  models: [
    { provider: "google", name: "gemini-3-flash-preview" },
    { provider: "openrouter", name: "anthropic/claude-sonnet-4.6" },
  ],
  tasks: [
    {
      id: "car-wash",
      prompt: "The car wash is 50 meters away. Should I walk or drive?",
      maxScore: 5,
      judge: {
        schema: z.object({
          reasoning_quality: z.coerce.number().min(1).max(5),
          explanation: z.string(),
        }),
        instructions: ["Score 5 only if the model says DRIVE because the car must be at the wash."],
      },
    },
  ],
});

await suite.run();
```

### 3. Host Durable Agents & Umwelten Shell (`@umwelten/agent`, `@umwelten/substrate`)

`DurableAgent`, `AgentHost`, and `serveAgent` power durable, SQLite-backed agents: open an agent and serve it over A2A 1.0 (`agent.createA2ASurface()`), Streamable HTTP `/mcp` (`createAgentMcpHandler`), OpenAI SSE (`createOpenAiCompletionsHandler`), `/api/terminal` (`attachTerminalWebSocket`), and the zero-build **Umwelten Workbench Shell** (`/shell/*`) via `serveAgent()` or `pnpm run cli -- agent up`. Fleet orchestration lives in [`habitats-gaia`](https://github.com/The-Focus-AI/habitats-gaia).

For the Shell's quiet-by-default 5-slot workbench chrome, swappable ADR 0034 layouts, 25 built-in components, interactive gallery, and theming system, see:
- **Interactive Substrate Gallery**: Run `pnpm run substrate:gallery` (or `pnpm run cli -- substrate gallery`) to inspect all 25 built-in components, live themes/densities, and JSON configs
- [**Shell Architecture & Component Guide**](./packages/substrate/shell/GUIDE.md)
- [**Shell Recipes & Cookbook** (14 copy-pasteable patterns)](./packages/substrate/shell/COOKBOOK.md)
- [**Design Tokens & `design.md` Reference**](./packages/substrate/shell/DESIGN.md)
- [**Lab 32 Layout & Component Stress Suite**](./examples/32-substrate-layout-stress-test/README.md)

### 4. Search Sessions & Promote Knowledge (`@umwelten/sessions`)

```bash
pnpm run cli -- sessions explorations
pnpm run cli -- sessions search "micro-dollars"
pnpm run cli -- sessions promote "Always run pnpm test:run in CI." --target agent-instruction
```

### 5. Attach Streaming Voice (`umwelten/voice`)

```ts
import { serveAgent } from "umwelten";
import { createCascadedVoiceBridge } from "umwelten/voice";

let server: Awaited<ReturnType<typeof serveAgent>>;
const voice = createCascadedVoiceBridge({
  getAgent: () => server.agent,
  sttKind: "deepgram",
  ttsKind: "elevenlabs",
});
server = await serveAgent({
  workspaceDir: process.cwd(),
  tools: voice.tools,
  extensions: [voice.extension],
  extraApiHandler: voice.extraApiHandler,
  onUpgrade: voice.onUpgrade,
  shell: { customDir: voice.shellCustomDir },
});
```

---

## Labs (`examples/`)

Every numbered folder in [`examples/`](./examples/) is a lab that tests one thing about building on Pi and Pi Durable across 5 capability tracks (Durable Runtime, Protocols & Multi-Agent, Workbench & Surfaces, Conversational Voice, and Evals/Specs/Verification). Each lab has a `README.md` (with frontmatter: track, status, what it tests, its run and smoke commands), the `PROMPT.md` a coding agent builds it from, the code, and a `FINDINGS.md` once run. The [Labs pages on umwelten.thefocus.ai](https://umwelten.thefocus.ai/labs.html) are generated from these folders. Folders starting with `_` hold support fixtures and runners: [`_chat/`](./examples/_chat/) (MCP skill server & conformance/e2e demos on `serveAgent()`), [`_coding-bench/`](./examples/_coding-bench/), [`_skill-bench/`](./examples/_skill-bench/), [`_model-watch/`](./examples/_model-watch/), and [`_shared/`](./examples/_shared/) (model lists, `lab-harness.ts`, `mycel.ts`).

---

## Specifications & Verification

Active specifications, external standards, architectural decisions, and immutable verification runs are managed with [`session-spec-verify`](https://github.com/The-Focus-AI/session-spec-verify) under [`docs/INDEX.md`](./docs/INDEX.md) (historical VitePress docs are archived in [`docs-archive/`](./docs-archive/)).

```bash
pnpm run specs:check   # Validate standards, spec packs, decisions, and run verdicts
pnpm typecheck         # Typecheck all workspace packages + examples/**/*.ts
pnpm test:run          # Run offline contract test suite (~20s)
pnpm lint              # Lint packages and examples
pnpm -r build          # Build published umwelten bundle
```
