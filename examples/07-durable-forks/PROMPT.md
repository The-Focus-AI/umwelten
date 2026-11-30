# Prompt

```text
Build a standalone lab under `examples/07-durable-forks/` that tests one thing: forking a SQLite-backed `DurableHabitat` conversation (`@umwelten/habitat` on `@earendil-works/pi-durable`) copies nothing and leaves the parent unchanged, and `fork: "initial"` annotation docs start empty on the fork.

Read these files first to match exact types and invariants:
- `docs/specs/orchestration/durable-habitats.md`
- `packages/habitat/src/durable/durable-habitat.ts` (`ask`, `fork`, `getAnnotations`)
- `packages/habitat/src/durable/extensions.ts` (`ConversationAnnotationsDoc`, `TurnAnnotationProbe`, `createTurnFanoutExtension`)

Requirements:
1. One file, `examples/07-durable-forks/run.ts`, runnable via `pnpm exec tsx examples/07-durable-forks/run.ts`. Do not import from other example folders.
2. Default to an offline `fauxProvider` from `@earendil-works/pi-ai` (a self-replenishing `FauxResponseFactory`: "write <file>" becomes a `write` tool call into `owned-app/`, with `{ stopReason: "toolUse" }`). Support `--live --model <provider:model>` via `resolvePiModel(parseModelSpecString(spec))` from `@umwelten/pi`.
3. In a `mkdtemp` root, create `owned-app/` and open `DurableHabitat` with `workDir`, `env: "local"`, `ownedRepoRoot`, and `fanout: { annotations: [summary-tag, tool-audit] }`. Probes only receive the last user and assistant text, so add a `ToolTask` `afterTool` hook extension that queues tool calls; `tool-audit` drains that queue.
4. Run two root turns (a plain one, then one that writes `notes.txt`). Fork at the first answer's entry id with `habitat.fork(id, { from: root })`, then run a different turn that writes `plan-b.txt` on the fork.
5. Checks, each printed as `PASS <name>: ...` or `FAIL <name>: ...`: probes (one annotation per probe per root turn), tool-audit (turn 2 lists the write), fork-docs-empty (the fork has 0 annotations before its first turn), parent-unchanged (parent entry count unchanged, fork answer not in parent), fork-probes (fork's annotations are only for its own turn), fork-side-effect (offline only). After closing the habitat, open `habitat.sqlite` read-only with `node:sqlite` and check one-row (exactly one `conversations` row has a `parent` pointing at root) and zero-copy (`entries` rows with the fork's `conversation_id` equal only its new entries).
6. Compare annotations by key (probeId, answerEntryId, createdAt), not by list length: `getAnnotations` returns one doc per probe.
7. `--smoke` prints only the PASS/FAIL lines and exits 0 only if all pass; without it, narrate each turn and annotation. `--keep` keeps the temp root.
8. Strict TypeScript, zero `any`. Close the habitat and the DB and remove the temp root in `finally`. Verify with `pnpm exec tsc --noEmit -p examples/tsconfig.json` and `--smoke`.

Also write `README.md` (frontmatter: title, track, status, tests, needs, run, smoke, deck), `PROMPT.md`, and `FINDINGS.md`.
```
