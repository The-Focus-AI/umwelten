# Umwelten

Multi-model evaluations, cross-harness session sensemaking, host-agnostic **Durable Habitats**, the self-contained **`serveHabitat`** runtime, and the **Umwelten Shell** (`@umwelten/substrate`) — built directly on [**Pi**](https://github.com/earendil-works/pi) (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-mcp`) and **Pi Durable** (`@earendil-works/pi-durable`).

Umwelten deliberately avoids re-implementing what Pi already provides (model catalogs, streaming, coding tools, interactive CLI chat, compaction, `models.json`). Instead, it focuses strictly on the capabilities **not built into Pi**:

1. **Installable Pi Extension (`@umwelten/pi`)** — Plug cross-harness session search (`umwelten_session_search`), knowledge promotion (`umwelten_promote_knowledge` → `FACTS.md` / `AGENTS.md` / `.umwelten/reflections/`), `/umwelten-explorations`, and the HTTP Mycel client (`registerMycelProviderOn`, `createMycelAI`, `listMycelModels`) straight into `pi`.
2. **Multi-Model Evaluations & Ranking (`@umwelten/evaluation`)** — Declarative `EvalSuite` (`VerifyTask` + LLM `JudgeTask` + multi-step tool benchmarks with uncapped `models.stream()`), Swiss/round-robin `PairwiseRanker` Elo tournaments, calibrated probability judgments (`Jev` / Brier / ECE), and multi-suite cost/speed scorecards.
3. **Cross-Harness Session Sensemaking (`@umwelten/sessions`)** — Read-only adapters for **Pi JSONL v3**, **Pi Durable SQLite** (`habitat.sqlite`), **Claude Code**, and **Cursor**, projecting trees and forks into queryable **Explorations** with fast `ripgrep` search and deterministic conversation beats.
4. **Host-Agnostic Durable Habitats & Self-Contained Runtime (`@umwelten/habitat` + `@umwelten/protocols` + `@umwelten/substrate`)** — Run `DurableHabitat` instances in-process (`serveHabitat()` via `umwelten habitat up` and `habitat.json`, with optional `bwrap` sandbox, Beat Lens, and the zero-build ESM Umwelten Shell at `/shell/*`) or multiplex them (`HabitatHost`) over `@earendil-works/pi-durable`, with Owned R/W vs. Mounted R/O repo guards, durable cron tasks, Turn Fan-out `Annotation` probes, `ui://` MCP-UI resources, A2A 1.0 serving (`@leocavalcante/pi-a2a/durable`), and OAuth 2.1 `mcp-serve`.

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

### 3. Host Durable Habitats Over A2A 1.0 (`@umwelten/habitat`)

`DurableHabitat` and `HabitatHost` are libraries: open a habitat, then serve it with `habitat.createA2ASurface()` or `host.createHttpHandler()` from your own Node server. Gaia, the host that runs and manages habitats, now lives in its own project ([habitats-gaia](https://ampcode.com/@combray/habitats-gaia)).

### 4. Search Sessions & Promote Knowledge (`@umwelten/sessions`)

```bash
pnpm run cli -- sessions explorations
pnpm run cli -- sessions search "micro-dollars"
pnpm run cli -- sessions promote "Always run pnpm test:run in CI." --target agent-instruction
```

---

## Labs (`examples/`)

Every numbered folder in [`examples/`](./examples/) is a lab that tests one thing about building on Pi and Pi Durable: running models locally and through Mycel, durable agents, tools and `ui://` views, and the coding bench. Each lab has a `README.md` (with frontmatter: track, status, what it tests, its run and smoke commands), the `PROMPT.md` a coding agent builds it from, the code, and a `FINDINGS.md` once we have run it. The [Labs pages on umwelten.thefocus.ai](https://umwelten.thefocus.ai/labs.html) are generated from these folders. Folders starting with `_` are support code: the chat client, the Model Watch pipeline and shared model lists.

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
