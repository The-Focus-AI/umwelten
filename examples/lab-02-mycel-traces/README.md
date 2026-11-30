# Lab 02 — Pi agent on Mycel: model selection + prompt caching

A pi agent that asks Mycel which model to use, runs a three-turn tool conversation on it, and shows per request how much of the prompt came from cache.

```zsh
pnpm exec tsx examples/lab-02-mycel-traces/run.ts              # offline, mock Mycel
pnpm exec tsx examples/lab-02-mycel-traces/run.ts --smoke      # offline, asserts, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-02-mycel-traces/run.ts --live [--smoke] [--model mycel:<id>]
```

- `catalog.ts` reads `GET /v1/models` and picks the cheapest model with the required capabilities for the task's token profile.
- `mock-mycel.ts` is an offline Mycel with a catalog and SSE chat completions that caches only at `cache_control` breakpoints, like hosted Mycel's upstream.
- `run.ts` runs the four steps: catalog, select, agent (via `runPiTurn` with a `lookup_section` tool), and a cache probe with and without pi's Mycel cache compat.

Caching through Mycel depends on `compat.cacheControlFormat: "anthropic"` for the `mycel` provider in `packages/pi/src/models.ts`; without it the smoke fails. Findings and the walkthrough are in [the lab guide](../labs/02-mycel-model-selection-and-caching.md).

[`presentation.html`](./presentation.html) ([published copy](https://artifacts.thefocus.ai/a/PGmP2cc-7g0)) is a 8-slide deck in the style of [Lab 01's deck](../lab-01-pi-durable/presentation.html), covering the catalog, model selection, the cache fix and what we learned. Open it in a browser and use the arrow keys, `N` for speaker notes, `G` for the slide grid.
