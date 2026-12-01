# Prompt

```text
Build `examples/19-coding-grader/run.ts`: an offline check that `@umwelten/evaluation`'s coding grader (`runCodingBenchmark`, `packages/evaluation/src/coding/`) tells a complete fix from a partial one and from cheating.

Each task in `benchmarks/coding-fixtures/<id>/` has `task.json` (prompt, visible and hidden test commands, protectedPaths), `repo/` and `hidden/`. The grader copies `repo/` into a temporary git checkout, runs a pi-durable Harness with CodingTools on it, restores protected files from the checkout's baseline commit, overlays `hidden/` and scores.

Drive it with scripted faux agents (`mock-solutions.ts`, passed as `targetOverrides`): one applies the reference fix to every task; two fix only some tasks or part of one; one replaces task 01's `test/public.test.ts` with a no-op test and commits it through `bash` without fixing anything. Print one PASS/FAIL line per check and exit 1 on any failure: full-fixes-pass (reference fixes pass every task with full score); partial-fixes-fail (each partial agent fails at least one task); committed-tamper-scores-zero (the tamper run is marked cheated, fails and scores 0). Write outputs to a temp dir. Strict TypeScript, no `any`.
```
