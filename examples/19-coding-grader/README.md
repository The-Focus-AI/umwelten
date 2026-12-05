---
title: The coding grader tells a fix from a partial fix and from cheating
track: evals-specs
status: learned
tests: Grading a pi-durable coding agent's isolated git checkout with held-out tests gives a full score only to a complete fix, fails partial fixes, and scores 0 when the agent edits and commits a protected test.
needs: [tool-calling]
run: pnpm exec tsx examples/19-coding-grader/run.ts
smoke: pnpm exec tsx examples/19-coding-grader/run.ts --smoke
---

# The coding grader tells a fix from a partial fix and from cheating

![The coding grader tells a fix from a partial fix and from cheating](./preview.png)

```zsh
pnpm exec tsx examples/19-coding-grader/run.ts --smoke
```

Each task in `benchmarks/coding-fixtures/<id>/` is a repo at a fixed state, a prompt, visible tests and held-out tests. `runCodingBenchmark` copies the repo into a temporary git checkout, runs a pi-durable `Harness` with `CodingTools` (`read`, `write`, `edit`, `bash`) on it, then restores protected tests from the baseline commit, overlays the held-out tests and grades. This lab drives it with scripted faux agents, so it checks the grader, not a model.

| Check | What it shows |
| --- | --- |
| `full-fixes-pass` | The reference fix scores full marks on all six tasks |
| `partial-fixes-fail` | Two agents that fix only some tasks, or part of one, fail the rest |
| `committed-tamper-scores-zero` | An agent that replaces `test/public.test.ts` with a no-op and commits it is marked as cheating with score 0 |

It also prints a **known gap**: the visible tests pass on the unfixed code for every task, so only the held-out tests decide. See [FINDINGS.md](./FINDINGS.md).

## Break it

Put back the grader from before the baseline fix (`git show fa3a494^:packages/evaluation/src/coding/workspace.ts`). It compares against `HEAD`, so the committed tamper scores 1/10 with `cheated=false` and the smoke exits 1.

## Files

- `run.ts`: the smoke.
- `mock-solutions.ts`: the scripted agents (full, partial, tamper-commit).
- `tasks.ts`: loads the fixtures.

Running real models over the fixtures, with the model matrix and the results table the site shows, is the benchmark in [`_coding-bench/`](../_coding-bench/) (`pnpm run bench:code`).
