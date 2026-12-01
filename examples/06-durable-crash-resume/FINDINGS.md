# What we learned

## The answer

After `SIGKILL` mid-generation, every committed entry survived. On reopen, `inspect()` showed one unfinished task, `pi.generation`, as `pending`. `resume()` produced the answer. The `write` tool call had already committed its result, so it was not in the unfinished list and did not run again: the parent's post-crash edit to `crash-marker.txt` was still there, and there was still exactly one tool result.

## Gotchas

- **One writer per `habitat.sqlite`.** The parent opens the file only after the worker's `exit` event.
- **`inspect()` lists only unfinished tasks.** Its state type has no `terminal` kind. A finished tool shows up as absent, not as `terminal`.
- **The worker must stay alive until killed.** A `setInterval` keeps the event loop busy while the faux model hangs.
- **Live resume needs `configure({ model })`.** The worker stored the faux model on the conversation. To have the live model finish the turn, the parent sets the live model on root before `resume()`.
- **Live models copy the transcript's style.** On a live run, GLM answered "(faux) Wrote `crash-marker.txt`, then: ...", copying the faux warm-up answer. The check still passes; it only needs a new assistant entry.
- **`--live` through Mycel needs `MYCEL_URL`.** It defaults to `localhost:7438`. Use `MYCEL_URL=https://mycel.thefocus.ai`.

## Not tested

- A kill *during* a tool's execution. There the tool may run twice, so it needs its own idempotency.
- A kill during a commit itself.

## Changes from the torture box

- The crash drill now stands alone and has its own SQLite file under `habitat/`. There is no Mounted repo, REPL, or other drill.
- New `no-rerun` evidence: the parent edits the marker after the crash and checks the edit survives. The old drill only checked the marker existed.
- With `--live`, the resumed generation now uses the live model. The old drill always resumed on faux.

## Smoke run

```text
PASS sigkill: worker exited via SIGKILL
PASS inspect: unfinished tasks [pi.generation]
PASS preserved: 6 pre-crash entries still present
PASS resumed: new answer: assistant: Tool results: write:OK
PASS no-rerun: write tool results=1, marker still holds the post-crash edit=true
```

Live run (`--smoke --live --model mycel:z-ai/glm-5.3-flash`): all five PASS.
