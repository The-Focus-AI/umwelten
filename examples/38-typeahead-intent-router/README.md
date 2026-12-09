---
title: Live Type-Ahead Intent Router & Visual Widget Surfaces
track: surfaces
status: learned
tests: Blank centered box classifies user intent live while typing via native Pi models.classify(), dynamically morphing between 7 visual widgets (live Open-Meteo weather card, interactive SVG chart studio, 7-day cron grid, code diff pipeline, worker monitor, research matrix, instant pill) with a right-pane Route Inventory inspector.
needs: [classification, streaming]
run: pnpm exec tsx examples/38-typeahead-intent-router/run.ts
smoke: pnpm exec tsx examples/38-typeahead-intent-router/run.ts --smoke
---

# 38 · Live Type-Ahead Intent Router

![Live Type-Ahead Intent Router — Weather Card & Route Inventory](./preview.png)

| Metrics & Charts Studio | 7-Day Cron Schedule Grid | Code Blueprint & Diff Pipeline |
|---|---|---|
| ![SVG Chart Studio widget](./chart-studio.png) | ![Cron Schedule Grid widget](./cron-grid.png) | ![Code Blueprint widget](./code-blueprint.png) |

Starts with a blank centered text box on `@umwelten/substrate` Shell. As you type, a fast native Pi `models.classify()` router (auto-discovered via `resolveDefaultClassifierModel`, e.g. `openrouter:cloudflare/clef-flash` from `~/.pi/agent/auth.json`, or `github-copilot:gpt-6-luna-decisions` / `ollama:clef-flash:latest`, with automatic local chat fallback) scores your intent live, displays the routed submodel and probabilities, surfaces a tailored clarifying question with clickable chips, and streams the final answer from the routed submodel.

## Usage

```bash
pnpm exec tsx examples/38-typeahead-intent-router/run.ts
```

Then open <http://127.0.0.1:7438/shell/>.

> Tip: Override the classifier with `--decision-model openrouter:cloudflare/clef-flash`, `--decision-model ollama:clef-flash:latest`, or `--decision-model mycel:cloudflare/clef-flash`. If a native classifier errors out at runtime, the router surfaces the error detail in the UI notice and automatically falls back to your auto-discovered local chat model with `@off` reasoning.

## Visual Intent Surfaces & Route Inventory

Lab 38 mounts inside `@umwelten/substrate` `workbench-layout` with two custom components:

- **`custom:typeahead-router`** (`center` zone): blank centered box that classifies live as you type and morphs into one of 7 visually distinct interactive widgets:
  1. **`weather-card`** (`weather`): live Open-Meteo temperature, wind/humidity stats, city switcher pills, and an SVG hourly temperature curve (`GET /api/widget/weather?q=...`).
  2. **`svg-chart`** (`data_chart`): dark telemetry studio with live Line / Bar / Area SVG switching, `24h` / `7d` / `30d` windows, and KPI tiles.
  3. **`cron-grid`** (`automation_schedule`): interactive 7-day grid, 24-hour timeline track, cron expression badge, and next-runs preview.
  4. **`code-blueprint`** (`deep_engineering`): 3-stage AST/diff/test pipeline with visual diff lines and strategy toggles.
  5. **`worker-monitor`** (`background_subtask`): async worker waveform, isolated thread milestones, and dispatch toggle.
  6. **`research-matrix`** (`research`): 2-column comparison bar wireframe, source badges, and depth selector.
  7. **`instant-pill`** (`quick_answer`): minimal single-row instant answer pill.
- **`custom:route-inventory`** (`right` sidebar pane, populated from `GET /api/inventory`): shows every route, widget badge, submodel, classifier criterion, **`Try: "<prompt>"`**, and **`Preview widget`** buttons to step through all 7 visual surfaces immediately.

> Note: If you already had an older Lab 38 server running, restart it (`Ctrl+C` and re-run `pnpm exec tsx examples/38-typeahead-intent-router/run.ts`) so `/api/inventory` and the `workbench-layout` manifest are active.

## Smoke Check

```bash
pnpm exec tsx examples/38-typeahead-intent-router/run.ts --smoke
```
