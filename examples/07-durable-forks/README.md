---
title: "Forks copy nothing"
track: durable-agents
status: learned
tests: Forking a DurableHabitat conversation at an entry creates one conversations row with a parent, copies no entries, and leaves the parent unchanged, while per-turn annotation probes start empty on the fork.
needs: [tool-calling]
run: pnpm exec tsx examples/07-durable-forks/run.ts
smoke: pnpm exec tsx examples/07-durable-forks/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/bkgFgo2ilkg
---

# Forks copy nothing

The lab runs two turns on a `DurableHabitat` root, forks at the first answer, and runs a different turn on the fork. It then reads `habitat.sqlite` to show the fork is one row that points at its parent. Two `TurnAnnotationProbe`s record a value per turn in `ConversationAnnotationsDoc`, which starts empty on a fork.

## Run it

```zsh
pnpm exec tsx examples/07-durable-forks/run.ts            # narrated, offline faux model
pnpm exec tsx examples/07-durable-forks/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/07-durable-forks/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

Add `--keep` to keep the temp root.

## Walkthrough

1. Each root turn prints two `✎` lines: `summary-tag` and `tool-audit`.
2. Turn 2's `tool-audit` lists the `write`. It comes from an `afterTool` hook, because probes see text only.
3. The fork starts with 0 annotations, then gets 2 for its own turn.
4. The parent's entry count is the same before and after the fork turn.
5. The SQLite check: one `conversations` row has `parent: { conversationId, at }`, and the fork owns only its new `entries` rows.

## Files

- `run.ts` — the fork drill, the two probes, and the `lab.tool-audit` hook.
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
