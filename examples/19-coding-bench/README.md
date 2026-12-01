---
title: Coding bench on pinned repos
track: code-ship
status: learned
tests: A model working as a pi-durable coding agent in an isolated git checkout fixes a multi-file bug, graded by held-out tests.
needs: [tool-calling]
run: pnpm run bench:code -- --live --models mycel:z-ai/glm-5.3-flash
smoke: pnpm run bench:code -- --mock --fresh
---

# Coding bench on pinned repos

Each task is a repo at a fixed state plus a prompt. The bench copies the repo into a temporary git checkout, runs a pi-durable `Harness` with `CodingTools` (`read`, `write`, `edit`, `bash`) on it, lets the model work until it stops, then restores the protected tests, adds held-out tests and grades. This is also the seed of the agent that will build the labs from their prompts.

## Run it

```zsh
pnpm run bench:code -- --mock --fresh                                          # offline: scripted solutions, real grading
pnpm run bench:code -- --live --models mycel:z-ai/glm-5.3-flash --tasks 01-ledger-rounding
pnpm run bench:code -- --live --merge --models ollama:inkling-2-mini:latest@low --extensions pi-default,verify-on-yield
pnpm run bench:interactive                                                     # watch one session in the terminal
pnpm run bench:ui                                                              # web workbench
```

Live runs take `mycel:` models (`MYCEL_API_KEY`; `MYCEL_URL` defaults to https://mycel.thefocus.ai) and local servers only. A direct vendor provider such as `anthropic:` is refused, because nothing uses vendor keys directly (D-28). Results go to `reports/data/coding-bench-*.json`, which the site's home page reads.

## Walkthrough

1. Read one task: `benchmarks/coding-fixtures/01-ledger-rounding/` has `task.json` (the prompt and difficulty), `repo/` (the starting code) and `hidden/` (tests the model never sees).
2. Run `--mock` and look at the pass@1 table: turns, tool errors, thinking tokens, cost and time per task.
3. Run one task `--live` and use `--keep-workspaces` to inspect the checkout the model left behind.
4. Compare extension profiles (`--extensions`), such as `verify-on-yield`, which makes the agent run tests before it stops.

## Files

- `run.ts`: the CLI (models, tasks, extensions, concurrency, merge into the report).
- `tasks.ts`: loads fixtures from `benchmarks/coding-fixtures/`.
- `mock-solutions.ts`: scripted offline solutions so `--mock` exercises real grading.
- `report-store.ts`: merges runs into `reports/data/coding-bench-*.json`.
- `interactive.ts`: terminal session viewer.

The six fixtures are synthetic (4 TypeScript, 2 Python). The next step is real repos pinned at a commit, starting with this repo's own labs: rebuild a lab from its `PROMPT.md` and grade it with the lab's smoke.
