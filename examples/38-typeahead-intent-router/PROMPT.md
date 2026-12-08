# Prompt — Live Type-Ahead Intent Router

Build `examples/38-typeahead-intent-router/run.ts` + Substrate components (`components/typeahead-router.js`, `components/route-inventory.js`):

1. Start with a blank centered text box on `@umwelten/substrate` inside `workbench-layout` (plus update `#host-name` on mount so the header never stays stuck on `"assembling…"`).
2. As the user types (debounced + `AbortController`), run native Pi `models.classify()` (`resolveDefaultClassifierModel` / `runPiClassify`) across 7 intent routes (`weather`, `data_chart`, `deep_engineering`, `background_subtask`, `automation_schedule`, `research`, `quick_answer`).
3. Instead of generic text questions, morph the stage below the composer into a domain-specific interactive widget per route: live Open-Meteo `weather-card` with SVG temperature curve (`/api/widget/weather`), dark `svg-chart` (`Line` / `Bar` / `Area` + timeframes), `cron-grid` 7-day/24h scheduler, `code-blueprint` diff pipeline, `worker-monitor`, `research-matrix`, and minimal `instant-pill`.
4. Add a right-pane `custom:route-inventory` component (`GET /api/inventory`) showing all routes, widget badges, criteria, sample `Try:` buttons, and instant `Preview widget` triggers, plus offline `--smoke` checks.
