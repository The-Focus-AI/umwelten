---
kind: spec
id: pi-model-runtime
title: Direct Pi-AI Model Resolution and Uncapped Turn Execution
layer: foundation
version: 5
uses:
  - standards/uncapped-benchmark-generation@1
  - standards/per-speaker-agent-identity@1
---

## Intent

Execute model turns, tool loops, and constrained structured outputs directly through `@earendil-works/pi-ai` (`builtinModels()` + `~/.pi/agent/models.json`) inside `@umwelten/pi`—with zero custom `cognition/`, `Stimulus`, `Interaction`, `BaseModelRunner`, or `providers/` abstractions.

## Invariants

- **[zero-vercel-ai-sdk]** (*NEVER*): Workspace `package.json` manifests and TypeScript sources **NEVER** depend on or import `ai`, `@ai-sdk/*`, `@openrouter/ai-sdk-provider`, or `ollama-ai-provider-v2`.
- **[no-bespoke-provider-or-cognition-layer]** (*NEVER*): Umwelten **NEVER** maintains a `packages/core` package, `cognition/` runner hierarchy, `Stimulus` / `Interaction` wrapper classes, or static vendor pricing tables; cloud models resolve directly via `@earendil-works/pi-ai`'s `builtinModels()` and custom endpoints configure via `~/.pi/agent/models.json`.
- **[stream-error-fidelity]** (*NEVER*): Upstream provider stream errors **NEVER** collapse into generic `"No output generated"` placeholders; `runPiTurn` surfaces the provider's error message directly.

## Acceptance Criteria

- **[multi-step-tool-and-structured-execution]**: `runPiTurn` and `runPiStructuredObject` validate tool arguments, execute multi-step tool calls over raw `models.stream()` without injecting default `maxTokens`, and enforce Zod schemas via `__structured_output` constrained sampling.
- **[local-runtime-dialect-controls]**: Local endpoints (`llamaswap-nothink`, `llamabarn-nothink`, `ollama`) forward `chat_template_kwargs` / `think` controls, and `@umwelten/supplier` distinguishes rejected `vLLM` API keys (`VllmAuthError`) from unreachable local ports.

- **[mycel-requests-carry-cache-breakpoints]**: Requests to the `mycel` provider, whether registered on a shared `Models` object or built as an ad-hoc target, carry Anthropic-style `cache_control` breakpoints, so an upstream that caches at breakpoints reads a repeated prompt prefix from cache on later requests.

## Implementation Notes

- **pi-ai adds breakpoints only for `openrouter` with `anthropic/` models.** Mycel relays to OpenRouter-style upstreams under its own provider id, so `The-Focus-AI/habitats-mycel` (and the example-only helper `examples/_shared/mycel.ts`) set `compat.cacheControlFormat: "anthropic"` for `mycel`, keeping `@umwelten/pi` provider-agnostic; without it Opus through Mycel cached nothing (0 → 6,612 cached tokens once added).
- **`MYCEL_URL` defaults to `http://localhost:7438`**; hosted Mycel needs it set explicitly.
- **Importing `@umwelten/pi` runs `loadEnv()`**, which loads the nearest `.env` walking up from `process.cwd()` (see D-15).

## Verification

1. **Direct Pi-AI Suite**: Run `pnpm exec vitest run packages/pi/src/models.test.ts` (note: `@umwelten/supplier` and Mycel provider registration moved to `The-Focus-AI/habitats-mycel`).
2. **Mycel prompt caching**: `compat.cacheControlFormat: "anthropic"` is wired in `examples/_shared/mycel.ts` and `The-Focus-AI/habitats-mycel` (the end-to-end caching lab `03-mycel-prompt-caching` moved to `The-Focus-AI/habitats-mycel`).
