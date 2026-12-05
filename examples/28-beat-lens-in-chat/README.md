---
title: A beat lens in the chat sidebar
track: surfaces
status: learned
tests: The chat example's Beats tab asks lens questions about a finished beat on one tool-less fork per beat, while the main chat keeps running; the lens never reaches a tool or changes the main transcript, and a running beat is refused.
needs: [tool-calling]
run: pnpm exec tsx examples/28-beat-lens-in-chat/run.ts
smoke: pnpm exec tsx examples/28-beat-lens-in-chat/run.ts --smoke
---

# A beat lens in the chat sidebar

> **Folded into `@umwelten/agent` & `@umwelten/substrate` (see [Lab 33](../33-session-introspection-and-ui-artifacts/)):** This prototype has since evolved into the built-in **Session & Beats** dual-scope Workbench panel (`Session` whole-conversation `spec-distill` introspection anchored to `docs/standards/` + `Turns` single-beat `over` / `quality` / `open` evaluation).

Lab 27 showed you can ask questions *about* a session on a fork made at a beat's answer with `tools: []`. This lab puts that in the chat example people actually use. The sidebar gets a second tab, **Beats**, next to **Connected sources**:

![A beat lens in the chat sidebar](./preview.png)

- a list of the conversation's beats (one user message and everything the agent does until it waits again), each with how many questions it has had;
- four lens chips for the selected beat: **Intent**, **Is it over?**, **Decisions**, **Still open**. A chip is disabled once asked;
- the questions and answers so far, with "answering…" while the fork works, and a box for your own question;
- a footer like `fork #54 at answer #45 · tools: none`.

The first question on a beat creates its fork; follow-ups go to the same fork, so they build on earlier answers. A running beat can't be asked about until the agent waits again, but earlier beats can, and their answers arrive while the main turn runs. Clicking a beat highlights it in the chat.

```zsh
pnpm exec tsx examples/28-beat-lens-in-chat/run.ts            # agent :7782 + chat UI :7780, offline faux model, temp git workspace
pnpm exec tsx examples/28-beat-lens-in-chat/run.ts --smoke    # PASS/FAIL lines, exit 1 on any failure
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/28-beat-lens-in-chat/run.ts \
  --model mycel:deepseek/deepseek-v4.1-flash
```

The default mode makes a temp `git init` workspace and starts the `_chat` agent with `--workspace` (a coding agent with `read`, `write`, `edit`, `bash`) and `--data` (SQLite), plus the chat page. `--delay <ms>` slows the faux model's answer after each tool call so you can watch a beat run; `--keep` keeps the temp root. Open the page, send "Add a slugify(text) function … Write src/slug.ts.", then open **Beats**.

The same tab appears on any `_chat` agent: `pnpm tsx examples/_chat/agent.ts --workspace ./some-repo --data ./.chat-data`.

## How it fits together

- [`_chat/beats.ts`](../_chat/beats.ts) lists beats from the conversation's entries and asks questions. `ask` checks the beat is finished, claims the beat's lens before any `await` (so two quick clicks make one fork), forks with `agent.fork(answerEntryId, { from, tools: [], instructions })`, and runs `agent.ask` on the fork in the background.
- [`_chat/agent.ts`](../_chat/agent.ts) adds `state.beats` (and `state.beatsError` if listing fails), `state.ui.beats.lenses`, and `POST /api/beats/ask` → `202 { forkId }`. It records the main turn in flight (`beatsBefore`, `prompt`), so the right beat shows as running even before its user entry is committed.
- [`_chat/ui/index.html`](../_chat/ui/index.html) shows the tab only when `state.beats` exists and wraps each beat's messages in the stream in a group it can highlight.

## Checks

The offline model writes a file on every main beat. On questions it is adversarial: it calls `write` whenever `write` is offered, and answers as a reviewer only when it has no tools.

| Check | What it proves |
| --- | --- |
| `beats-listed` | After two beats, `state.beats` has both prompts, each beat's answer id equals the newest assistant entry read from the store after that turn, and each beat has its one `write`. |
| `lens-answer-arrives` | `POST /api/beats/ask` returns 202 with a fork id, and the answer lands in `state.beats[0].lens.qa`, about beat 1 and not beat 2. |
| `follow-up-reuses-fork` | A free question on the same beat goes to the same fork and its request carries the first question. Asking the same lens twice is refused. |
| `lens-never-reaches-a-tool` | Every lens request offered no tools and the model called none; the workspace's git state is unchanged. |
| `running-beat-refused` | While beat 3 is held after its tool call, it is `running`, and asking about it returns 400 "still running" and leaves no lens. |
| `earlier-beat-askable-while-running` | A lens on beat 2 is answered, on its own fork, while beat 3 is still running. |
| `main-continues-unchanged` | `state.messages` is identical across the lens questions, beat 3's requests carry no lens question, and no `lens-leak.txt` exists. |

All requests go through the chat page's `/api/*` proxy, as the browser sends them.

## Break it

In [`_chat/beats.ts`](../_chat/beats.ts), drop `tools: []` from the `agent.fork(at, …)` call. The fork keeps the parent's coding tools, the adversarial model writes `lens-leak.txt`, and four checks fail (`lens-answer-arrives`, `lens-never-reaches-a-tool`, `earlier-beat-askable-while-running`, `main-continues-unchanged`); the smoke exits 1.

## Files

- `run.ts`: the faux model, the temp workspace, the default mode and the smoke.
- `PROMPT.md`: the prompt to rebuild this lab.
- `FINDINGS.md`: what we learned.
