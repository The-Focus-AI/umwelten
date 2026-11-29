# Lab 01 — Pi Durable Agent Lifecycle Torture Box

- **Goal:** Build a self-contained CLI/TUI sandbox that lets you interactively crash, resume, fork, cron-wake, annotate, and guard-test a real `@earendil-works/pi-durable` `DurableHabitat`.
- **Modes:** Offline mock (`fauxProvider`, default) and real models (`--live --model <provider:model>`).
- **Repo Anchors:** [`packages/habitat/src/durable/durable-habitat.ts`](../../packages/habitat/src/durable/durable-habitat.ts), [`packages/habitat/src/durable/extensions.ts`](../../packages/habitat/src/durable/extensions.ts), [`docs/specs/orchestration/durable-habitats.md`](../../docs/specs/orchestration/durable-habitats.md), [`examples/durable-habitat/host.ts`](../durable-habitat/host.ts).

---

## 1. What You're Testing

- **Crash safety (`SIGKILL`):** If a worker dies mid-generation or mid-tool-call, what does `harness.resume()` on the reopened `habitat.sqlite` preserve cleanly, and what needs application-level idempotency?
- **Zero-copy forks:** When comparing two prompts or debugging a wrong turn from mid-conversation, does `fork(entryId)` isolate child history without mutating the parent timeline?
- **Autonomous wakes & fan-out probes:** How do durable `HabitatCronTask` sleep/wake timers (`wake().active`) interact with `HabitatHost` idle eviction (`idleEvictMs`), and how clean are post-turn `ConversationAnnotationsDoc` sidecars?
- **Repo write boundaries:** Does `createRepoScopeExtension` reliably allow reads on **Mounted** repos while blocking `write`/`edit` outside the **Owned** repo and `workDir`?

---

## 2. Visual Target (Architecture & Mockup)

```mermaid
stateDiagram-v2
    [*] --> OpenSQLite: "DurableHabitat.open(workDir)"
    OpenSQLite --> ActiveTurn: "ask(prompt) with CodingTools"
    ActiveTurn --> FanoutProbe: "GenerationTask afterRun -> Annotations"
    ActiveTurn --> Killed: "SIGKILL child worker"
    Killed --> Resumed: "Reopen habitat.sqlite -> resume()"
    Resumed --> Forked: "fork(entryId) branch B"
    FanoutProbe --> SleepingCron: "HabitatCronTask sleepUntil"
    SleepingCron --> Woken: "Timer fires / HabitatHost reload"
    Woken --> OpenSQLite
```

Target terminal inspector layout (what you want to see after sending prompts and hitting edge cases):

```text
╔══════════════════════════════════════════════════════════════════════╗
║ PI DURABLE TORTURE BOX · sqlite: /tmp/umwelten-lab01/habitat.sqlite  ║
╠══════════════════════════════════════════════════════════════════════╣
║ Owned Repo (R/W):   ./owned-app/                                     ║
║ Mounted Repo (R/O): ./mounted-lib/                                   ║
║ Conversations:                                                       ║
║   [root]   turns=4  entries=11  wake=armed(next: +12s) [ACTIVE]      ║
║   [fork-1] turns=2  entries=6   branchedFrom=entry_04                ║
╠──────────────────────────────────────────────────────────────────────╣
║ Annotations (ConversationAnnotationsDoc):                            ║
║   #1 turn=entry_03 probe=word-count -> "42 words"                    ║
║   #2 turn=entry_06 probe=risk-flag  -> "touched config.ts"           ║
║ Repo Guard Log:                                                      ║
║   READ  ./mounted-lib/constants.ts      -> ALLOWED                   ║
║   WRITE ./mounted-lib/constants.ts      -> BLOCKED (Mounted R/O)     ║
║   WRITE ./owned-app/NOTES.md            -> ALLOWED                   ║
╚══════════════════════════════════════════════════════════════════════╝
Commands: /ask <msg> | /fork <entryId> | /tree | /crash | /cron | /guard | /quit
```

---

## 3. Spin-Up & Prerequisites

Create or switch to a throwaway prototype branch and confirm `packages/habitat` already passes tests cleanly:

```zsh
git checkout -b prototype/lab-01-pi-durable
pnpm exec vitest run packages/habitat/src/durable/durable-habitat.test.ts
```

Verify the existing minimal example runs cleanly on this machine:

```zsh
pnpm exec tsx examples/durable-habitat/host.ts
```

---

## 4. Coding-Agent Prompt (Copy-Paste)

> Copy everything inside the block below and paste it into Pi, Antigravity, Claude Code, or Codex in this repo.

```text
Build a self-contained lab prototype under `examples/lab-01-pi-durable/` that exercises `@umwelten/habitat` (`DurableHabitat` and `HabitatHost` on `@earendil-works/pi-durable`) as an interactive lifecycle torture box.

Read these repo files first to match exact types and invariants:
- `docs/specs/orchestration/durable-habitats.md`
- `packages/habitat/src/durable/durable-habitat.ts`
- `packages/habitat/src/durable/extensions.ts`
- `packages/habitat/src/durable/durable-habitat.test.ts`

Requirements:
1. Create `examples/lab-01-pi-durable/run.ts` (plus a short `README.md`) runnable via `pnpm exec tsx examples/lab-01-pi-durable/run.ts` (default offline `fauxProvider` mode, plus `--live --model <provider:model>` support via `@umwelten/pi`'s `resolvePiModel`/`parseModelSpecString`).
2. Inside a temporary `mkdtemp` root, initialize:
   - An **Owned** git directory (`owned-app/`) and a **Mounted** read-only library directory (`mounted-lib/`).
   - A SQLite-backed `DurableHabitat` (`workDir` + `env: "local"` + `ownedRepoRoot` + `mountedReadOnlyRoots`) with two `TurnAnnotationProbe`s (e.g. `summary-tag` and `tool-audit`) stored in `ConversationAnnotationsDoc`.
3. Provide an interactive REPL AND an automated `--smoke` flag (which runs all checks non-interactively and exits 0):
   - `/ask <prompt>` — sends a turn and prints assistant text + entry IDs + newly recorded annotations.
   - `/tree` — displays current root & forked conversations, entry IDs, `ConversationAnnotationsDoc`, and wake status.
   - `/fork <entryId> <prompt>` — forks the conversation from `<entryId>`, runs a divergent turn on the fork, and proves parent entry count did not change.
   - `/guard` — triggers two tool turns: reading from `mounted-lib/` (must succeed) and attempting to `write` into `mounted-lib/` (must be blocked by `createRepoScopeExtension`).
   - `/crash` — spawns a child Node worker holding `habitat.sqlite` mid-turn, sends `SIGKILL` to the worker, waits briefly, reopens the same `habitat.sqlite` cleanly in the parent (or fresh worker), calls resume/inspect, and prints recovered entries vs. pre-crash state.
   - `/cron` — registers/runs a short durable schedule (or triggers cron tick) and verifies wake behavior + `HabitatHost` idle eviction (`idleEvictMs`) + transparent reload on next request.
4. Ensure zero `any` types, strict TypeScript clean (`tsc --noEmit`), proper cleanup in `finally`, and test everything by running `--smoke`.
```

---

## 5. Interactive Walkthrough (Kick the Tires)

Once the agent finishes building `examples/lab-01-pi-durable/`, start the interactive REPL and work through these 5 drills:

1. **Observe persistent SQLite writes:**
   - Run `/ask Create owned-app/hello.txt after reading mounted-lib/version.txt`
   - Run `/tree` and note the entry IDs and `ConversationAnnotationsDoc` items.
2. **Test zero-copy branch divergence:**
   - Run `/fork <early-entry-id> Try an alternate plan and write owned-app/plan-b.txt`
   - Run `/tree` again and verify the original conversation stayed untouched while the branch diverges cleanly.
3. **Verify Mounted R/O boundary:**
   - Run `/guard` (or ask the model in `--live` mode to modify `mounted-lib/version.txt`) and confirm the tool call is blocked with `"outside"` / read-only enforcement.
4. **Torture crash recovery (`SIGKILL`):**
   - Run `/crash` and watch the worker die abruptly, release SQLite locks cleanly at OS process exit, reopen the same file, and inspect what survived.
5. **Test live model reasoning (`--live`):**
   - Run with `--live --model ollama:qwen4:32b` or `--live --model google:gemini-4-hydrogen` and try multi-step coding + reflection inside the Owned repo.

---

## 6. Did the Prompt Work? (Verification & Tuning)

Run both offline smoke verification and strict TypeScript check:

```zsh
pnpm exec tsx examples/lab-01-pi-durable/run.ts --smoke
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --strict --skipLibCheck examples/lab-01-pi-durable/run.ts
```

Pass criteria:
- `--smoke` exits `0` without hanging handles, printing PASS for `ask`, `fork`, `guard` (read allowed, mounted write blocked), `crash` (`SIGKILL` + reopen), and `cron`/eviction reload.
- In `--live` mode or REPL, `mounted-lib/` checksums remain identical before and after `/guard`.

Tuning hints if the agent struggles:
- **Fork or resume SQLite lock errors (`SQLITE_BUSY`):** Remind the agent of the single-writer invariant in `docs/specs/orchestration/durable-habitats.md`: close the parent `DurableHabitat` (`await habitat.close()`) *before* spawning a child worker on the same `habitat.sqlite` path, and wait for the killed child's `exit` event *before* reopening in the parent.
- **Mock tool rounds stop after 1 turn:** Remind the agent that `fauxAssistantMessage(blocks)` defaults `stopReason` to `"stop"`; pass `{ stopReason: "toolUse" }` on tool-call turns.

---

## 7. What We've Learned

The prototype lives in [`examples/lab-01-pi-durable/`](../lab-01-pi-durable/). Its offline `--smoke` run and a live run on `mycel:z-ai/glm-5.3-flash` both pass all five drills.

**Deck:** [Building on Pi & Pi Durable — Lab 01 Torture Box](https://artifacts.thefocus.ai/a/bkgFgo2ilkg) (unlisted link). The source is [`examples/lab-01-pi-durable/presentation.html`](../lab-01-pi-durable/presentation.html). It covers the building blocks of pi and pi-durable, how `@umwelten/habitat` composes them, and how each drill maps onto pi-durable's records.

### Answers to the questions in section 1

- **Crash safety:** After `SIGKILL` mid-generation, every committed entry survived. On reopen, `inspect()` showed the generation task as `pending`, and `resume()` produced the answer. The `write` tool call had already committed its result, so its task was `terminal` and the write did not run again. Not tested: a kill *during* a tool's execution, where the tool may run twice and needs its own idempotency.
- **Zero-copy forks:** A fork is one `conversations` row with `parent: { conversationId, at }`; no entries are copied. The parent's entry count stayed the same. Documents declared `fork: "initial"`, such as `ConversationAnnotationsDoc`, start empty on the fork.
- **Cron wakes and eviction:** `HabitatCronTask` stores its `until` deadline in the task row. Because of that, `wake().at` survives `HabitatHost.evictIdle()`, and a reopened Habitat fires on time and re-arms for the next minute.
- **Repo write boundaries:** `createRepoScopeExtension` allowed reads in `mounted-lib/`, blocked writes there, and left the checksum unchanged. A blocked call is committed as an ordinary error tool result.

### Gotchas

- **Probes only see text.** `TurnAnnotationProbe.evaluate` gets the last user and assistant text. The `tool-audit` probe needed a `ToolTask` `afterTool` hook (`lab.guard-log`) to see tool calls.
- **Cron works to the minute, and the Harness reads its clock at open.** `/cron` warps `Date.now` forward, and only a Habitat reopened after the warp sees it.
- **Live models may refuse the guard drill.** In one live run GLM declined to attempt the mounted write, so the block never fired. Live mode accepts that as long as the checksum is unchanged; offline mode requires the block.
- **One writer per `habitat.sqlite`.** The crash worker uses its own `crash-lab/habitat.sqlite`, and the parent opens it only after the worker's `exit` event.
- **`--live` through Mycel needs `MYCEL_URL`.** It defaults to `localhost:7438`. Use `MYCEL_URL=https://mycel.thefocus.ai`.
- **`--smoke` runs everything and exits.** Leave it off for the interactive REPL.
- **Querying the SQLite file directly:** the `kind` and `key_value` columns are JSON-encoded, so match `kind = '"pi.user"'` with the inner quotes.
- **Each run has its own `$TMPDIR/umwelten-lab01-*` root.** Don't glob-delete those folders while a REPL is open: the running session loses its Owned and Mounted directories.
