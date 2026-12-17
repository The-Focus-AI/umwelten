---
kind: spec
id: evaluation-and-ranking
title: Multi-Model Evaluation Suites, Pairwise Elo Ranking, Calibrated Judgments, and Scorecards
layer: orchestration
version: 8
uses:
  - standards/uncapped-benchmark-generation@1
---

## Intent

Evaluate and compare models directly over `@earendil-works/pi-ai` across deterministic `VerifyTask`s, structured LLM `JudgeTask`s, Swiss/round-robin `PairwiseRanker` Elo tournaments, and calibrated `Jev` probability judgments, aggregating cost, latency, and quality into reproducible scorecards.

## Invariants

- **[watchdog-abort-propagation]** (*NEVER*): Aborting an evaluation task's `AbortSignal` **NEVER** leaves the underlying `pi-ai` provider stream running in the background; cancellation propagates through `EvalSuite` and `runPiTurn` to the active HTTP request.
- **[coding-grader-catches-committed-tampering]** (*NEVER*): The coding bench grader **NEVER** scores a run with edited protected tests, whether the agent left the edit uncommitted or committed it; protected files are restored from the checkout's baseline commit before grading and the run is marked as cheating with score 0.
- **[live-runs-mycel-or-local]** (*NEVER*): A `--live` coding bench or model-watch run **NEVER** sends a request to a model vendor with a vendor key; cloud models come from the Mycel catalog, local servers are allowed, and naming a vendor provider as a model or judge exits before any request (D-28, D-35).

## Acceptance Criteria

- **[cached-deterministic-and-judged-suites]**: `EvalSuite` executes text and multimodal (`images`) `VerifyTask` and `JudgeTask` definitions across model lists with configurable concurrency, optional `beforeModel`/`afterModel` lifecycle hooks, and per-task timeouts, caching responses (stripping raw image bytes to sha256 references in caches and transcripts), `VerifyResult.metadata`, and judge scores on disk so interrupted runs resume without re-billing completed cells.
- **[elo-pairwise-tournaments]**: `PairwiseRanker` pairs model outputs via `swissPairs` or `allPairs`, caches head-to-head judge verdicts under canonical alphabetical matchup keys, and computes rating-conserving Elo standings.
- **[calibrated-probability-judgments]**: `createJevBackend` and `createLlmJudgmentBackend` validate `binary`, `choice`, and `ordinal` probability distributions and score them with proper scoring rules (`brierScore`, `rankedProbabilityScore`, `reliabilityBins`, `selectiveRisk`); the Jev backend reaches decision models only through Mycel's `POST /v1/decisions` with `MYCEL_API_KEY` and an end-user header (D-28).
- **[combined-dimension-reporting]**: `loadSuite`, `buildSuiteReport` / `buildNarrativeReport`, and `computeNumericAgreement` / `buildAgreementReport` normalize multi-suite `EvalDimension` results and quantitative inter-model agreement metrics into console, Markdown, JSON, and narrative leaderboards.

## Verification

1. **Evaluation, Ranking & Judgment Suite**: Run `pnpm exec vitest run packages/evaluation/` (note: Lab 20 `20-system-one-decisions` moved to `The-Focus-AI/habitats-mycel`; `packages/evaluation/src/evaluation/judgment/` tests `createJevBackend`, `createLlmJudgmentBackend`, `brierScore`, `rankedProbabilityScore`, `reliabilityBins`, and `selectiveRisk`).
2. **Coding grader and bench wiring**: `pnpm exec tsx examples/19-coding-grader/run.ts --smoke` exits 0 (full fixes pass, partial fail, committed tampering scores 0); `pnpm run bench:code -- --mock --fresh` exits 0. `--live` with a direct vendor model (`--models anthropic:<id>`, or `--judge` for `pnpm run site:bench`) exits 1 before any request, naming D-28.

## Implementation Notes

- **Grading baseline**: `gradeIsolatedCheckout` diffs against the baseline commit `prepareIsolatedGitCheckout` records (falling back to the root commit), not `HEAD`; callers pass the recorded baseline so an agent's orphan-branch commit cannot become the comparison point (D-29).

## Open Callouts

- D-22 retires the reasoning, knowledge, instruction-format and executed-coding "cleverness" suites, keeping multi-step tool chaining and fence-free raw JSON as fitness checks. `examples/_model-watch/run.ts` still runs all five suites, and the site's Model Explorer and committed `reports/data/model-watch-*.json` are built around their five score columns.
- The coding bench (`examples/_coding-bench`) still scores mock solutions; the live bench that runs a model as a pi-durable coding agent over repos pinned at fixed commits, including on the user's own machines through Mycel, is not built.
- The coding bench's `bash` tool is not path-scoped, so an agent can read hidden tests by absolute path; closing that needs a sandbox.
- The fixtures' visible tests pass on the unfixed code, so they give a coding agent no signal; the score rests on held-out tests alone (Lab 19).
