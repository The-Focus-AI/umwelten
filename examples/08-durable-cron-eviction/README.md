---
title: "Cron survives eviction"
track: durable-runtime
status: learned
tests: A sleeping durable AgentCronTask keeps its wake().at deadline across AgentHost idle eviction, and a transparent reload fires it on time and re-arms it.
needs: [text-generation]
run: pnpm exec tsx examples/08-durable-cron-eviction/run.ts
smoke: pnpm exec tsx examples/08-durable-cron-eviction/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/bkgFgo2ilkg
---

# Cron survives eviction

An `AgentHost` opens an Agent with a `* * * * *` durable schedule and waits for its `AgentCronTask` to sleep. The host evicts it from RAM, reopens it to show the deadline came back from SQLite, then warps the clock past the minute. A transparent reload fires the schedule and re-arms it.

![Cron survives eviction](./preview.png)

## Run it

```zsh
pnpm exec tsx examples/08-durable-cron-eviction/run.ts            # narrated, offline faux model
pnpm exec tsx examples/08-durable-cron-eviction/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/08-durable-cron-eviction/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

Add `--keep` to keep the temp root.

## Walkthrough

1. `asleep`: the cron task is `sleeping` with a wake time at the next minute.
2. `evicted`: after `idleEvictMs` (150 ms), `evictIdle()` closes it.
3. `wake-at-survives`: a reopen (before the warp) has the same `wake().at`.
4. The clock is warped past that time, and `host.get()` + `resume()` stands in for the host's alarm.
5. `fired` and `rearmed`: a cron turn was answered and the next wake is a minute later.

## Files

- `run.ts` — the cron drill and the `ClockWarp` helper.
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
