# Prompt

```text
Build a standalone lab under `examples/08-durable-cron-eviction/` that tests one thing: a sleeping durable `HabitatCronTask` keeps its `wake().at` deadline across `HabitatHost` idle eviction, and a transparent reload fires it on time and re-arms it (`@umwelten/habitat` on `@earendil-works/pi-durable`).

Read these files first to match exact types and invariants:
- `docs/specs/orchestration/durable-habitats.md`
- `packages/habitat/src/durable/durable-habitat.ts` (`HabitatHost.get`, `evictIdle`, `closeAll`)
- `packages/habitat/src/durable/extensions.ts` (`HabitatCronTask`, `HabitatSchedulesDoc`)

Requirements:
1. One file, `examples/08-durable-cron-eviction/run.ts`, runnable via `pnpm exec tsx examples/08-durable-cron-eviction/run.ts`. Do not import from other example folders.
2. Default to an offline `fauxProvider` from `@earendil-works/pi-ai` (a self-replenishing `FauxResponseFactory` that acknowledges the tick). Support `--live --model <provider:model>` via `resolvePiModel(parseModelSpecString(spec))` from `@umwelten/pi`.
3. In a `mkdtemp` root, create `HabitatHost({ dataDir, idleEvictMs: 150, defaultModel, modelsFactory })` and `register` one Habitat with schedule `{ id: "tick", cron: "* * * * *", prompt: "[cron] ..." }`.
4. Steps: `host.get()`, poll until `harness.wake()` is not active and has `at`; read `lastFiredAt` from `HabitatSchedulesDoc`. Sleep past `idleEvictMs`, call `evictIdle()`. Reopen without changing the clock and check `wake().at` is the same deadline; evict again. Then warp `Date.now` forward past the deadline (cron is minute-granular; do not wait 60 s), call `host.get()` + `harness.resume()`, poll `lastFiredAt` until it changes, wait for idle, read the last assistant text, and check the next `wake().at` is later.
5. Checks, each printed as `PASS <name>: ...` or `FAIL <name>: ...`: asleep, evicted, wake-at-survives, fired, rearmed.
6. The warp only goes forward. The Harness reads its clock when it opens, so only Habitats opened after the warp see it. Restore `Date.now` in `finally`.
7. `--smoke` prints only the PASS/FAIL lines and exits 0 only if all pass; without it, narrate. `--keep` keeps the temp root.
8. Strict TypeScript, zero `any`. `closeAll()`, restore the clock, and remove the temp root in `finally`. Verify with `pnpm exec tsc --noEmit -p examples/tsconfig.json` and `--smoke`.

Also write `README.md` (frontmatter: title, track, status, tests, needs, run, smoke, deck), `PROMPT.md`, and `FINDINGS.md`.
```
