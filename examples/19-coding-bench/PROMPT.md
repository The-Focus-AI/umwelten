# Prompt

```text
Build a coding-session benchmark under `examples/19-coding-bench/` on `@umwelten/evaluation`'s coding module (`packages/evaluation/src/coding/`: `runCodingBenchmark`, `BUILTIN_CODING_EXTENSIONS`, the session and workspace helpers) and pi-durable's `Harness` + `CodingTools`.

Each task lives in `benchmarks/coding-fixtures/<id>/` with `task.json` (prompt, language, difficulty), `repo/` (starting code with visible tests) and `hidden/` (held-out tests). For every model × task: copy `repo/` into a fresh temporary git checkout, run the agent with `read`, `write`, `edit` and `bash` scoped to it and the chosen extension profile, stop at max turns or timeout, restore any protected tests the model edited, overlay `hidden/`, run the language's test runner and grade deterministically.

CLI (`run.ts`): `--mock` (scripted solutions in `mock-solutions.ts`, real grading, no keys), `--live --models <spec,...>` (any @umwelten/pi model spec, including `mycel:` and local `ollama:` / `llamaswap:` targets, with `@effort`), `--tasks`, `--difficulty`, `--extensions`, `--max-turns`, `--timeout-sec`, `--concurrency`, `--keep-workspaces`, `--fresh`, `--merge`. Record pass@1, score, turns, tool calls and error rate, thinking tokens, cost and time per run, and merge into `reports/data/coding-bench-{mock,live}.json` (`report-store.ts`). Add `interactive.ts` to watch one session live.
Strict TypeScript, no `any`. `--mock --fresh` must finish offline and exit 0.
```
