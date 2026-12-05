---
title: "Crash mid-turn, resume cleanly"
track: durable-runtime
status: learned
tests: After SIGKILL mid-turn, reopening agent.sqlite keeps every committed entry and resume() finishes the turn without re-running a finished tool call.
needs: [tool-calling]
run: pnpm exec tsx examples/06-durable-crash-resume/run.ts
smoke: pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke
---

# Crash mid-turn, resume cleanly

A child worker opens a `DurableAgent`, commits one turn, then starts a second turn that runs a `write` tool and hangs while waiting for the model. The parent kills it with `SIGKILL`, reopens the same `agent.sqlite`, and calls `resume()`. The lab checks what survived and that the `write` did not run again.

![Crash mid-turn, resume cleanly](./preview.png)

## Run it

```zsh
pnpm exec tsx examples/06-durable-crash-resume/run.ts            # narrated, offline faux model
pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/06-durable-crash-resume/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

The worker always uses the faux model so the stall point is exact. With `--live`, only the resumed generation calls the live model. Add `--keep` to keep the temp root. The parent waits up to 120 s for the worker to reach mid-turn; on a loaded machine, raise it with `LAB06_MIDTURN_TIMEOUT_MS`.

## Walkthrough

1. Look at the worker's committed entries. The last one is the `write` tool result.
2. After `SIGKILL`, the parent overwrites `crash-marker.txt`. If the tool ran again, this edit would be lost.
3. `inspect()` on the reopened file lists one unfinished task: `pi.generation`. No tool task is listed.
4. After `resume()`, the old entries are marked `✓` and a new assistant answer is marked `+`.
5. `no-rerun` checks there is still exactly one tool result and the marker still holds the parent's edit.

## Files

- `run.ts` — parent drill and the `--worker` child process.
- `presentation.html` — the Lab 06 deck: the building blocks, how the smoke proves no re-run, the real run output, and what we learned.
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
