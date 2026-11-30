# What we learned

## The answer

`HabitatCronTask` stores its `until` deadline in the task row. Because of that, `wake().at` survives `HabitatHost.evictIdle()`: a reopen before the warp reported the exact same deadline. After the warp, the reopened Habitat fired the schedule, answered the tick, and re-armed for the next minute.

## Gotchas

- **Cron works to the minute.** The lab warps `Date.now` forward instead of waiting up to 60 s.
- **The Harness reads its clock at open.** Only a Habitat reopened after the warp sees it. That is why the lab evicts again before warping.
- **The warp is process-wide.** It only goes forward and is restored in `finally`. It is a test trick, not how a real host wakes.
- **The alarm is simulated.** `evictIdle()` arms a real `setTimeout` for `wake.at`, but the lab calls `host.get()` + `resume()` itself instead of waiting for it.
- **`evictIdle()` skips active Habitats.** The lab polls until `wake().active` is false before evicting.

## Not tested

- The real eviction timer firing after a real minute.
- A host process restart (a new `HabitatHost` on the same `dataDir`).
- Schedules missed while the process was down for several minutes.
- A live model run (only the offline faux run was done).

## Changes from the torture box

- New `wake-at-survives` check: reopen before the warp and compare deadlines. The old drill only showed the reload fired.

## Smoke run

```text
PASS asleep: HabitatCronTask sleeping, wake at +33s
PASS evicted: evictIdle() (idleEvictMs=150) -> [cron-agent]; open []
PASS wake-at-survives: reopened wake at +33s (same deadline: true)
PASS fired: schedule fired a turn on the reloaded Habitat; reply="Cron tick acknowledged: [cron] tick from the durable schedu…"
PASS rearmed: next wake at +59s (later than the one that fired)
```
