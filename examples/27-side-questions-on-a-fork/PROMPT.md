# Prompt

```text
Build `examples/27-side-questions-on-a-fork/`: a lab that tests one thing: questions about a finished beat of a durable coding agent run on one fork per beat, made with `habitat.fork(answerEntryId, { tools: [] })`, so they never reach a tool, see only the session up to that beat, build on each other, and leave the main conversation unchanged.

Read first: `packages/habitat/src/durable/durable-habitat.ts` (`ask`, `fork` and its `tools` option, which is pi-durable's `AgentChange.tools`), `examples/07-durable-forks/run.ts` (faux model wiring and entry paging), and `SystemMessage` in `@earendil-works/pi-ai` (the offered tools are the replay of `toolsAdded`/`toolsRemoved`). Do not import from other example folders.

1. One file, `run.ts`. In a `mkdtemp` root, `git init` an `owned-app/` workspace with a baseline commit and open a SQLite `DurableHabitat` with `env: "local"` and `ownedRepoRoot`.
2. Offline faux model (default): on main beats, "write <file>" / "in <file>" becomes a `write` tool call with `{ stopReason: "toolUse" }`. On lens questions it calls `write` whenever `write` is offered (adversarial). Record every request's phase, offered tools and user messages. `--live --model <provider:model>` uses `resolvePiModel(parseModelSpecString(spec))`, for example `mycel:deepseek/deepseek-v4.1-flash`.
3. Run two beats on root, fork at beat 1's answer with `tools: []` and reviewer instructions, ask three questions on that fork (intent, finished or waiting, and one that refers to the previous answers), then run a third beat on root.
4. Checks, one `PASS <name>: …`/`FAIL <name>: …` line each, exit 1 on any failure: beat-used-tools (control), lens-never-reaches-a-tool (no tool entries on the fork, git state unchanged), lens-offered-no-tools, lens-sees-up-to-its-beat (beat 1's message, not beat 2's), follow-ups-share-the-fork, main-continues-unchanged (root entries identical, next turn carries no lens question). Live runs only the checks that don't need request recording.
5. Strict TypeScript, zero `any`; close the habitat and remove the temp root in `finally`. README with frontmatter, a check table and a Break it section, and FINDINGS.md.
```
