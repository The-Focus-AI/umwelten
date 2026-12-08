---
title: Classifier-First Beats Explorer (Live + Historical Sessions)
track: surfaces
status: learned
tests: Replaces spec-distill prose forks in Beats with fast native Pi models.classify() signals (turn_status, topic_shift, quality, has_open_loops), inline SVG beat health strip, automatic live turn classification, error recovery, and cross-harness @umwelten/sessions discovery.
needs: [classification, streaming]
run: pnpm exec tsx examples/39-classifier-beats/run.ts
smoke: pnpm exec tsx examples/39-classifier-beats/run.ts --smoke
---

# 39 · Classifier-First Beats Explorer

![Classifier-First Beats Explorer](./preview.png)

Replaces the `spec-distill` prose-fork Beats panel with a fast, classifier-first Beats viewer powered by native `@earendil-works/pi-ai` `models.classify()` (`openrouter:cloudflare/clef-flash` via `~/.pi/agent/auth.json`).

## What It Shows

For every finished beat across both **Live Conversations** and **Historical Sessions** (`@umwelten/sessions` across Pi JSONL, Claude Code, Cursor, and Pi Durable):

- **`turn_status`**: `finished` | `waiting_on_user` | `waiting_on_agent`
- **`topic_shift`**: visual topic boundary dividers + automatic short `auto_title`
- **`quality`**: `satisfied` | `partial` | `needs_work`
- **`has_open_loops`**: flags unresolved errors, failing checks, or open follow-ups

An **inline SVG Beat Health & Topic-Shift Strip** lets you jump straight to any beat, inspect its calibrated probability bars, and optionally ask a free-form System 2 side question grounded on that beat (with zero `spec-distill` clutter).

## Usage

Offline deterministic smoke verification:

```bash
pnpm exec tsx examples/39-classifier-beats/run.ts --smoke
```

Live workbench pointing at this workspace (or any project directory):

```bash
pnpm exec tsx examples/39-classifier-beats/run.ts --workspace . --port 7439
```

Then open <http://127.0.0.1:7439/shell/>.

Override the native Pi classifier if desired:

```bash
pnpm exec tsx examples/39-classifier-beats/run.ts --decision-model github-copilot:gpt-6-luna-decisions
```
