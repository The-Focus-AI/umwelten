---
title: "Forks copy nothing"
track: durable-runtime
status: learned
tests: Forking a DurableAgent conversation at an entry creates one conversations row with a parent, copies no entries, and leaves the parent's entries unchanged.
needs: [tool-calling]
run: pnpm exec tsx examples/07-durable-forks/run.ts
smoke: pnpm exec tsx examples/07-durable-forks/run.ts --smoke
---

# Forks copy nothing

The lab runs two turns on a `DurableAgent` root, forks at the first answer, and runs a different turn on the fork. It checks what the fork sees and that the parent is untouched, then reads `agent.sqlite` to show the fork is one row that points at its parent and stores only its own entries.

![Forks copy nothing](./preview.png)

## Run it

```zsh
pnpm exec tsx examples/07-durable-forks/run.ts            # narrated, offline faux model
pnpm exec tsx examples/07-durable-forks/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/07-durable-forks/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

Add `--keep` to keep the temp root.

## Checks

| Check | What it proves |
| --- | --- |
| `inherits-to-fork-point` | The fork sees exactly the parent's entries up to the fork point, not the parent's later turn. |
| `parent-unchanged` | The parent's entry records are identical (ids and content) before and after the fork's turn. |
| `one-row` | `agent.sqlite` has exactly one `conversations` row with `parent: { conversationId, at }`, pointing at the root. |
| `zero-copy` | The `entries` rows stored under the fork are only its own new entries. |

## Break it

In `DurableAgent.fork` ([durable-agent.ts](../../packages/agent/src/durable/durable-agent.ts)), fork from the parent's latest entry instead of `atEntryId`. `inherits-to-fork-point` fails (the fork sees 7 entries instead of 3) and the smoke exits 1.

## Files

- `run.ts` — the fork drill and the SQLite checks.
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
