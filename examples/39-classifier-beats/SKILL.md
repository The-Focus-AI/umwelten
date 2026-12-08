---
name: lab-39-classifier-beats
description: Classifier-first Beats explorer (Lab 39) — how the native Pi classifier works, how to run it, and how to extend it. Use when working in examples/39-classifier-beats/ or touching the classifier-beats pipeline.
---

# Lab 39 — Classifier-First Beats Explorer

Replaces the `spec-distill` prose-fork Beats panel with a fast, classifier-first viewer powered by native `@earendil-works/pi-ai` `models.classify()`. Do **not** reintroduce `spec-distill` forks here — the lab's whole point is zero prose forks.

## Quick start

```bash
# Offline, deterministic smoke verification (no network)
pnpm exec tsx examples/39-classifier-beats/run.ts --smoke

# Live workbench (default decision model from pi models)
pnpm exec tsx examples/39-classifier-beats/run.ts --workspace . --port 7439
# → open http://127.0.0.1:7439/shell/
```

## How it works

`run.ts` extracts beats from live + historical sessions (`@umwelten/sessions` → `messagesToBeats`) and classifies each finished beat via `runPiClassify()` (`@umwelten/pi`). The 4 signals:

| Question | Type | Answers |
|---|---|---|
| `turn_status` | choice | `finished` / `waiting_on_user` / `waiting_on_agent` |
| `topic_shift` | bool | probability (pivot vs. continuation) |
| `quality` | choice | `satisfied` / `partial` / `needs_work` |
| `has_open_loops` | bool | probability (unresolved follow-ups/errors) |

Classification modes (auto-detected):

- **pi-classify** — registered classifier model (`openrouter:cloudflare/clef-flash` by default; also `openrouter:typesafe/jev-1.14`, `github-copilot:gpt-6-luna-decisions`, …). Uses `models.classify()` via the `typesafe-system-one` API.
- **mycel** — `mycel:<model>` specs go through `createJevBackend` (`@umwelten/evaluation`).
- **llm** — fallback: `createLlmJudgmentBackend` (free-form judge), also used when pi-classify fails.

## CLI flags

```text
--smoke              deterministic fixture run (faux provider, no network)
--workspace <dir>    project dir to scan for historical sessions
--port <n>           default 7439
--decision-model <spec>   override classifier (e.g. github-copilot:gpt-6-luna-decisions)
--title-model <spec>      override auto-title model
--model <spec>            override runtime/chat model
```

## Ollama path

`--decision-model ollama:<model>` registers a local Ollama classifier via `resolvePiClassifierModel` (local `typesafe-system-one` endpoint, `OLLAMA_HOST` or `http://127.0.0.1:11434`). The local decision model is `clef-flash` (`ollama:clef-flash:latest`).

- If classification fails with `missing embedding weight: model.embed_tokens.weight`, the local model is stale — re-pull it (`ollama pull clef-flash`) and retry.
- Equivalent manual check outside the lab (CLI-only, no HTTP endpoint):

```bash
ollama run clef-flash --ask "Is this poem any good?" \
  --choice good="good" --choice mediocre="mediocre" --choice bad="bad" < poem.txt
```

## Extending the classifier

Adding a signal: add the question to `BEAT_CLASSIFIER_QUESTIONS` (type `choice` | `bool` | `score`, with `criteria`), add the mirror entry to `FALLBACK_JUDGMENT_QUESTIONS`, then handle the new answer shape in `classifyBeat()` (pi-classify path) and the `llm`/`mycel` fallback paths, plus the UI in `components/classifier-beats.js`.

## Gotchas

- Smoke mode swaps in a faux classify provider (`faux-beats-classify:clef-smoke`) and faux chat model — never assert real network behavior in smoke.
- Classification is cached per `${source}::${sessionId}::${beatKey}`; `force: true` bypasses the cache.
- The auto-title is generated from the topic-shift beat only, and is cached separately.
