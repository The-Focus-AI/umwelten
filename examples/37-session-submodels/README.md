---
title: Fast Session Submodels (is_over, topic_shift, auto_title)
track: evals-specs
status: learned
tests: Benchmarks native Pi models.classify() decision models (openrouter:cloudflare/clef-flash, github-copilot:gpt-6-luna-decisions, ollama:clef-flash:latest, mycel:cloudflare/clef-flash, or structured Ollama fallback) on is_over and topic_shift accuracy and Brier score alongside fast chat auto_title generation.
needs: [classification, streaming]
run: pnpm exec tsx examples/37-session-submodels/run.ts
smoke: pnpm exec tsx examples/37-session-submodels/run.ts --smoke
---

# 37 · Fast Session Submodels (`is_over`, `topic_shift`, `auto_title`)

![Fast Session Submodels Benchmark](./preview.png)

Benchmarks fast native `@earendil-works/pi-ai` `models.classify()` decision models (`openrouter:cloudflare/clef-flash`, `github-copilot:gpt-6-luna-decisions`, `ollama:clef-flash:latest`, `local:<model>`, `mycel:cloudflare/clef-flash`, or structured Ollama chat fallback) alongside a lightweight chat submodel for three session-level signals:

1. **`is_over`**: `finished` | `waiting_on_user` | `waiting_on_agent`
2. **`topic_shift`**: binary probability that the latest user message starts a new topic/thread
3. **`auto_title`**: 3–6 word title reflecting the current topic

## Usage

Offline deterministic smoke verification (exercises native Pi `Provider.classifiers`):

```bash
pnpm exec tsx examples/37-session-submodels/run.ts --smoke
```

Live (auto-discovers your best configured native Pi classifier from `~/.pi/agent/auth.json` or env, such as `openrouter:cloudflare/clef-flash`, and auto-discovers the local runtime title model via `resolveDefaultRuntimeModel`):

```bash
pnpm exec tsx examples/37-session-submodels/run.ts
```

Override decision or title submodels (supports `@off` / `@low` thinking suffixes, `ollama:clef-flash:latest`, `github-copilot:gpt-6-luna-decisions`, or `mycel:cloudflare/clef-flash`):

```bash
pnpm exec tsx examples/37-session-submodels/run.ts --decision-model mycel:cloudflare/clef-flash --title-model ollama:inkling-2-mini:latest@off
```
