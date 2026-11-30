---
title: "Crash mid-turn, resume cleanly"
track: durable-agents
status: learned
tests: After SIGKILL mid-turn, reopening habitat.sqlite keeps every committed entry and resume() finishes the turn without re-running a finished tool call.
needs: [tool-calling]
run: pnpm exec tsx examples/06-durable-crash-resume/run.ts
smoke: pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/bkgFgo2ilkg
---

# Crash mid-turn, resume cleanly

A child worker opens a `DurableHabitat`, commits one turn, then starts a second turn that runs a `write` tool and hangs while waiting for the model. The parent kills it with `SIGKILL`, reopens the same `habitat.sqlite`, and calls `resume()`. The lab checks what survived and that the `write` did not run again.

## Run it

```zsh
pnpm exec tsx examples/06-durable-crash-resume/run.ts            # narrated, offline faux model
pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/06-durable-crash-resume/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

The worker always uses the faux model so the stall point is exact. With `--live`, only the resumed generation calls the live model. Add `--keep` to keep the temp root.

## Walkthrough

1. Look at the worker's committed entries. The last one is the `write` tool result.
2. After `SIGKILL`, the parent overwrites `crash-marker.txt`. If the tool ran again, this edit would be lost.
3. `inspect()` on the reopened file lists one unfinished task: `pi.generation`. No tool task is listed.
4. After `resume()`, the old entries are marked `✓` and a new assistant answer is marked `+`.
5. `no-rerun` checks there is still exactly one tool result and the marker still holds the parent's edit.

## Files

- `run.ts` — parent drill and the `--worker` child process.
- `presentation.html` — the pi / pi-durable deck ([published copy](https://artifacts.thefocus.ai/a/bkgFgo2ilkg)).
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
