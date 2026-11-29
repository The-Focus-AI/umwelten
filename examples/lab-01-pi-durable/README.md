# Lab 01 — Pi Durable Lifecycle Torture Box

Interactive sandbox that crashes, resumes, forks, cron-wakes, annotates, and guard-tests a SQLite-backed `DurableHabitat` and `HabitatHost` (`@umwelten/habitat` on `@earendil-works/pi-durable`). This directory implements [`../labs/01-pi-durable-torture-box.md`](../labs/01-pi-durable-torture-box.md).

```zsh
pnpm exec tsx examples/lab-01-pi-durable/run.ts            # REPL with the offline faux model
pnpm exec tsx examples/lab-01-pi-durable/run.ts --smoke    # run every drill, exit 0 when all PASS
pnpm exec tsx examples/lab-01-pi-durable/run.ts --live --model google:gemini-4-hydrogen

# Through the hosted Mycel exchange (uses MYCEL_API_KEY; MYCEL_URL defaults to localhost)
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-01-pi-durable/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

Without `--live`, every turn comes from a scripted `fauxProvider`, so no LLM is called.

[`presentation.html`](./presentation.html) ([published copy](https://artifacts.thefocus.ai/a/bkgFgo2ilkg)) is a 17-slide deck, in the style of [`presentations/durable-agents-architecture`](../../presentations/durable-agents-architecture/index.html), on the building blocks of pi and pi-durable and how `@umwelten/habitat` and this lab build on them. Findings from building and running the lab are in [What We've Learned](../labs/01-pi-durable-torture-box.md#7-what-weve-learned). Open the deck in a browser and use the arrow keys, `N` for speaker notes, `G` for the slide grid, and `Cmd+P` to save a PDF.

Add `--keep` to keep the temporary root (`$TMPDIR/umwelten-lab01-*`) after exit.

## Layout inside the temporary root

| Path | Role |
| --- | --- |
| `owned-app/` | Owned git repository (read/write) |
| `mounted-lib/` | Mounted library (read-only through `createRepoScopeExtension`) |
| `habitat/habitat.sqlite` | Main `DurableHabitat` (`env: "local"`), with the `summary-tag` and `tool-audit` probes stored in `ConversationAnnotationsDoc` |
| `crash-lab/habitat.sqlite` | Store the `/crash` worker holds when it is killed |
| `fleet/cron-agent/habitat.sqlite` | `HabitatHost`-managed Habitat with a `* * * * *` durable schedule |

## Commands

- `/ask <prompt>` sends a turn on root and prints the assistant text, the new entry IDs, and the new annotations.
- `/tree` shows root and fork conversations, their entries, the annotations, wake status, open host Habitats, and the repo guard log.
- `/fork <entryId> <prompt>` forks at that entry, runs a turn on the fork, and checks that the parent's entry count did not change.
- `/guard` runs two tool turns: a `read` of `mounted-lib/version.txt`, which must succeed, and a `write` to the same file, which `createRepoScopeExtension` must block. The `mounted-lib/` checksum must stay the same.
- `/crash` forks a Node worker that commits one turn, then stalls the next turn after its `write` tool result, mid-generation. The worker is sent `SIGKILL`. The parent then reopens the same `crash-lab/habitat.sqlite`, prints `inspect()`, calls `resume()`, and compares the recovered entries with the pre-crash ones.
- `/cron` waits for the `HabitatCronTask` to sleep and evicts it with `evictIdle()` (`idleEvictMs` = 150 ms). It then warps the process clock past the cron boundary and simulates the alarm with `host.get()` + `resume()`. It checks that the Habitat reloaded, the schedule fired a turn, and the next wake was re-armed.

## Notes

- Offline mode uses one self-replenishing `fauxProvider` response factory. It reads the transcript and decides what to do: it scripts the `[guard:*]`, `[crash:*]`, and `[cron]` turns, reads any `mounted-lib/<file>` named in a prompt, and writes any `owned-app/<file>` named with "create" or "write".
- The cron schedule has minute granularity, so `/cron` moves `Date.now` forward instead of waiting up to 60 s. The move only goes forward and lasts for the rest of the process. The Harness reads its clock when it opens, so only Habitats reopened after the warp use the warped clock.
- `/crash` and the crash worker always use the faux model, even with `--live`, so the stall point is deterministic.
- `tool-audit` reads tool calls from a `ToolTask` `afterTool` hook (`lab.guard-log`), because `TurnAnnotationProbe.evaluate` only receives the last user and assistant text.

Type-check: `pnpm exec tsc --noEmit -p examples/tsconfig.json`.
