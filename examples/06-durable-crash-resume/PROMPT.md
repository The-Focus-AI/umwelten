# Prompt

```text
Build a standalone lab under `examples/06-durable-crash-resume/` that tests one thing: after SIGKILL mid-turn, a SQLite-backed `DurableHabitat` (`@umwelten/habitat` on `@earendil-works/pi-durable`) reopens with every committed entry intact, and `harness.resume()` finishes the turn without re-running a tool call that already committed its result.

Read these files first to match exact types and invariants:
- `docs/specs/orchestration/durable-habitats.md`
- `packages/habitat/src/durable/durable-habitat.ts`
- `packages/habitat/src/durable/durable-habitat.test.ts`

Requirements:
1. One file, `examples/06-durable-crash-resume/run.ts`, runnable via `pnpm exec tsx examples/06-durable-crash-resume/run.ts`. Do not import from other example folders.
2. Default to an offline `fauxProvider` from `@earendil-works/pi-ai` (a self-replenishing `FauxResponseFactory`). Support `--live --model <provider:model>` via `resolvePiModel(parseModelSpecString(spec))` from `@umwelten/pi`. Tool-call turns must pass `{ stopReason: "toolUse" }` to `fauxAssistantMessage`.
3. In a `mkdtemp` root, create `owned-app/`. The script forks itself (`child_process.fork` with `--worker <root>`). The worker opens `DurableHabitat` (`workDir`, `env: "local"`, `ownedRepoRoot`), commits a warm-up turn with `ask()`, then `submit()`s a turn where the faux model calls `write` on `owned-app/crash-marker.txt`. After the tool result, the faux model never answers (return a never-resolving promise) and the worker sends its committed entries to the parent over IPC.
4. The parent sends SIGKILL, waits for the `exit` event (one writer per `habitat.sqlite`), then overwrites `crash-marker.txt` so a re-run of the tool would be visible.
5. The parent reopens the same `workDir`, prints `harness.inspect()` tasks, calls `harness.resume()`, waits for idle, and prints entries marking pre-crash vs new. In `--live` mode, `configure({ model })` the root conversation so the resumed generation uses the live model; the worker always uses faux.
6. Checks, each printed as `PASS <name>: ...` or `FAIL <name>: ...`: sigkill (exit signal is SIGKILL), inspect (only a generation task is unfinished), preserved (every pre-crash entry id and kind still present), resumed (a new assistant entry exists), no-rerun (exactly one tool result, marker still holds the parent's edit).
7. `--smoke` prints only the PASS/FAIL lines and exits 0 only if all pass; without it, narrate each step. `--keep` keeps the temp root.
8. Strict TypeScript, zero `any`. Clean up the temp root and kill a still-running worker in `finally`. Verify with `pnpm exec tsc --noEmit -p examples/tsconfig.json` and `--smoke`.

Also write `README.md` (frontmatter: title, track, status, tests, needs, run, smoke, deck), `PROMPT.md`, and `FINDINGS.md`.
```
