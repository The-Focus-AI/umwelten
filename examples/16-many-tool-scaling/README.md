---
title: Many MCP tools: direct, search or codemode
track: tools-ui
status: proposed
tests: With 60+ MCP tools connected, direct schemas, lazy tool-search and codemode trade prompt tokens against selection accuracy and turns.
needs: [tool-calling]
run:
smoke:
---

# Many MCP tools: direct, search or codemode

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

**Goal:** Benchmark what happens when an agent connects to many MCP servers (60+ tools across 4 domains) — comparing **direct tool schemas** vs. **BM25 lazy `tool-search`** vs. **`codemode`** across frontier and local models.

- **Modes:** Deterministic offline `fauxProvider` harness (default) and real model benchmark (`--live --models <spec1,spec2>`).
- **Repo Anchors:** [`packages/evaluation/src/coding/extensions.ts`](../../packages/evaluation/src/coding/extensions.ts), [`packages/protocols/src/mcp/client/remote.ts`](../../packages/protocols/src/mcp/client/remote.ts), [`examples/_shared/model-matrix.ts`](../_shared/model-matrix.ts).

## What it tests

- **Context-window bloat:** At ~60–80 tools with realistic JSON Schemas, how many prompt tokens get burned *on every single turn* when every tool schema stays injected upfront?
- **Selection accuracy vs. indirection tax:** Does `tool-search` save tokens without causing local models (`qwen4`, `inkling-2-mini`) to miss the right tool or waste extra round-trip turns?
- **Chaining power (`codemode`):** On multi-step tasks ("fetch user -> list open issues -> cross-check SLA -> flag overdue"), does writing one JS snippet (`codemode`) beat 5 sequential tool-call turns on latency and cost?

## Visual target

```mermaid
flowchart LR
    Tasks["4 Multi-Domain Tasks\n(Billing + Calendar + Issues + Logs)"] --> Harness["Pi Durable Benchmark Runner"]
    Tools["60 Synthetic MCP Tools\n(~18k schema tokens if direct)"] --> ModeA["Mode 1: direct\nAll 60 schemas sent every turn"]
    Tools --> ModeB["Mode 2: tool-search\nBM25 search_tools -> load on demand"]
    Tools --> ModeC["Mode 3: codemode\nSingle JS script calling tools"]
    ModeA --> Harness
    ModeB --> Harness
    ModeC --> Harness
    Harness --> Scorecard["Prompt Tokens / Turns / Pass@1 Matrix"]
```

Target terminal benchmark scorecard:

```text
══════════════════════════════════════════════════════════════════════════════
 MANY-TOOL MCP SCALING LAB · 60 tools across 4 servers · 4 chaining tasks
══════════════════════════════════════════════════════════════════════════════
 Model                        Mode         Pass@1  Avg Turns  Prompt Tok   Latency
 ──────────────────────────────────────────────────────────────────────────────
 google:gemini-4-hydrogen     direct        4/4      4.8      74,200       8.1s
 google:gemini-4-hydrogen     tool-search   4/4      5.5      18,400 (-75%)6.4s
 google:gemini-4-hydrogen     codemode      4/4      2.0      11,900 (-84%)3.2s
 ollama:qwen4:32b             direct        2/4      6.0      62,100      41.0s
 ollama:qwen4:32b             tool-search   3/4      5.2      14,800 (-76%)19.4s
 ollama:qwen4:32b             codemode      4/4      2.5      12,100 (-81%)11.8s
══════════════════════════════════════════════════════════════════════════════
```

## Before you build

Review how `tool-search` and `codemode` are wired in our evaluation package before prompting:

```zsh
pnpm exec vitest run packages/evaluation/src/coding/coding-eval.test.ts
```

## Walkthrough once built

1. **Measure baseline schema tax offline:** Run the offline scorecard and verify how `direct` compares to `tool-search` and `codemode`.
2. **Test a small local model (`--live`):** Run with `--live --models ollama:qwen4:32b --modes direct,tool-search` (or `ollama:inkling-2-mini:latest`) and watch where the model picks a lookalike distractor tool out of 60 options vs. searching first.
3. **Test `codemode` chaining:** Run `--live --models google:gemini-4-hydrogen --modes tool-search,codemode` and inspect how many turns it takes to join data across `issues` + `audit-logs`.

## Did the build work?

```zsh
pnpm exec tsx examples/lab-06-mcp-scaling/run.ts
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --strict --skipLibCheck examples/lab-06-mcp-scaling/catalog.ts examples/lab-06-mcp-scaling/run.ts
```

Pass criteria:
- Offline run exercises real Pi Durable `Harness` + `McpClient` calls, scores `4/4` on all configured mock paths, prints prompt-token differences cleanly, and exits `0`.

Tuning hints if the agent struggles:
- **`codemode` sandbox missing registered MCP tools:** Inspect how `packages/evaluation/src/coding/extensions.ts` passes tool definitions to `codemode` so bridged MCP `ExecutableTool`s are visible inside the JS execution environment.
- **Port conflict or hanging MCP client:** Call `await mcpClient.close()` and close the HTTP server in `finally` with `server.closeIdleConnections?.()`.
