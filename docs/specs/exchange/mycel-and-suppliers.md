---
kind: spec
id: mycel-and-suppliers
title: Mycel Token Exchange and Dial-In Supplier Agent
domain: exchange
tier: 1
status: active
version: 8
uses:
  - standards/per-speaker-agent-identity@1
---

## Intent

> **Extracted:** `@umwelten/mycel`, `@umwelten/supplier`, `apps/mycel-client`, and `deploy/mycel` have been extracted into `The-Focus-AI/habitats-mycel`. This spec is retained in `umwelten` for historical architectural decisions (`D-6`, `D-32`, `D-36`, `D-43`, `D-47`) and verification run provenance; `@umwelten/pi` retains only the HTTP Mycel client.

Operate a closed-membership token Exchange (`@umwelten/mycel`) that buys inference wholesale from commercial Vendors and outbound dial-in GPU Suppliers (`@umwelten/supplier`) and resells it retail over an OpenAI-compatible HTTP surface metered in integer micro-dollars.

## Invariants

- **[hard-guarantee-and-capability-filtering]** (*NEVER*): Exchange dispatch **NEVER** routes a request to an Offer lacking a caller-required `Guarantee` or `Capability`, regardless of price or latency rank.
- **[integer-micro-dollar-boundary-metering]** (*NEVER*): Balances, prices, costs, and charges **NEVER** use floating-point dollars (`$1.00 = 1_000_000` micro-dollars), and the Exchange meters prompt admission and streamed completion chunks at its own boundary rather than trusting upstream `usage`.
- **[acyclic-exchange-boundary]** (*NEVER*): `@umwelten/pi` and `@umwelten/supplier` **NEVER** import `@umwelten/mycel` (preventing DAG cycles and keeping Postgres drivers off GPU supplier hosts).

## Acceptance Criteria

- **[supplier-dial-in-liveness]**: `@umwelten/supplier` probes local serving paths (`chat`, `streaming`, `tool-calling`, `structured-output`, multi-concurrency `headroom`) and holds an outbound `WSS /suppliers/connect` connection whose presence defines availability and whose disconnect immediately withdraws the machine's Offers.
- **[mid-stream-balance-enforcement]**: When an End User or Application exhausts its prepaid balance or postpaid credit limit mid-generation, the Exchange cancels the upstream Supplier request and records prompt plus relayed completion charges accurately.
- **[client-local-mycel-llm-proxy]**: Each Client Environment deploys a dedicated client-local Mycel Exchange instance inside its trusted `perimeter-gateway` as the LLM proxy, micro-dollar meter, and wire-level trace source for isolated `DurableAgent` runtimes.

## Implementation Notes

- **Container bundle isolation**: `@umwelten/mycel` builds into a standalone `dist/mycel.js` ESM bundle with a `createRequire` banner so `ws` runs cleanly in a minimal Node container without `node_modules`.

- **Catalogue chat probe**: sends `reasoning: { effort: "low", exclude: true }` with `max_tokens` 1024; models that cannot turn reasoning off (Gemini 4 Hydrogen) spend a small budget thinking and return no content.
- **Decisions probability sums**: an answer's probabilities may miss 1 by up to `values.length * 5e-4`, because suppliers such as Clef round each value to 4 decimals; a refused answer reports the failed check and the start of the upstream body (D-32).
- **Streamed completion counts round per chunk**: `StreamCounter` rounds each relayed fragment up to whole tokens, so a streamed reply bills more than the same text unstreamed (Lab 04: 43 characters in 9 chunks → 14 tokens, versus 11).
- **Cache reads are billed at full prompt price**: the Exchange meters prompt tokens itself and ignores upstream `cached_tokens` (ADR 0017), so caching lowers buyer latency and Exchange cost, not the buyer's bill. `GET /v1/models` has no cache-read price, so selection by price cannot account for caching.
- **Cache hits depend on the upstream**: Anthropic models cache reliably at breakpoints; GLM-5.3-Flash and DeepSeek hit only sometimes, because upstream routing is not sticky, and GLM never reports cache writes.
- **Buyer chat needs an End User**: `POST /v1/chat/completions` with only `Authorization: Bearer` returns `401 unauthorized`; send `x-mycel-end-user` too.
- **PDF file parts are parsed upstream unless pinned**: an OpenAI `file` part with `application/pdf` is parsed or OCR'd by the OpenRouter upstream before the model sees it, so a text-only model (DeepSeek V4.1 Flash) reads a scanned PDF. `plugins: [{ id: "file-parser", pdf: { engine: "native" } }]` passes through Mycel unchanged and makes the model read the PDF itself (Lab 26, D-43). The catalogue has no capability for PDF or file input.
- **Unpublished limits are unknown, not guessed**: `@umwelten/pi` registers a Mycel model's `contextWindow` and `maxTokens` from the catalogue's `context_length` and `max_completion_tokens`, and as 0 when they are missing (D-47). pi-durable skips threshold compaction at a 0 window and compacts only on a provider overflow error, but Mycel relays a failed upstream as `{ error: "upstream_error", body }`, so pi-ai reports `400 "upstream_error"` and `isContextOverflow` does not recognise an OpenRouter overflow behind it.

## Verification

1. **Exchange, Store Conformance & Supplier Suite**: Run `pnpm exec vitest run packages/mycel/ packages/supplier/` and `node packages/mycel/dist/mycel.js --help` after `pnpm -r build`.
2. **Client-Local LLM Proxy & Tracing Drill**: Run `pnpm run demo:client-env -- --smoke`.
3. **Model selection from the catalog**: `pnpm exec tsx examples/02-mycel-model-selection/run.ts --smoke` exits 0 (capability filter, per-request price ranking, bearer and `X-Mycel-End-User` on every request).
4. **Parameter pass-through**: `pnpm exec tsx examples/22-mycel-pass-through/run.ts --smoke` exits 0 (an unadvertised parameter reaches the supplier unchanged; only an explicit `X-Exchange-Require-Capability` gates).

