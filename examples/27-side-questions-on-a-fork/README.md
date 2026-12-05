---
title: Side questions on a tool-less fork
track: durable-runtime
status: learned
tests: Questions about a finished beat run on one fork per beat, taken at that beat's answer with tools [], so they never reach a tool, see only the session up to that beat, build on each other, and leave the main conversation unchanged.
needs: [tool-calling]
run: pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts
smoke: pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts --smoke
---

# Side questions on a tool-less fork

A durable coding agent with its own git workspace finishes a beat: one user message and everything the agent does until it waits for you again. While it waits, you want to ask *about* the session ("what was the intent?", "is this finished?", "what should I check?") without the agent doing anything.

![Side questions on a tool-less fork](./preview.png)

This lab asks those questions on a fork of the session, made at the beat's answer with `agent.fork(entryId, { tools: [] })`. The fork shares everything up to the beat (Lab 07: it copies nothing), its model is offered no tools, and follow-up questions go to the same fork. It's the mechanism under the planned chat-sidebar lab (28).

```zsh
pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts            # narrated, offline faux model
pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts --smoke    # PASS/FAIL lines, exit 1 on any failure
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts \
  --live --model mycel:deepseek/deepseek-v4.1-flash
```

Add `--keep` to keep the temp root. The run does two beats (write `src/slug.ts`, then a `README.md`), forks at beat 1, asks three questions on that fork, then runs a third beat on the main conversation.

## Checks

The offline model is adversarial: on a lens question it calls `write` whenever `write` is offered.

| Check | What it proves |
| --- | --- |
| `beat-used-tools` | The control: on a main beat the model is offered `write` and uses it. |
| `lens-never-reaches-a-tool` | The fork's own entries have no tool call or result, and the workspace's git state is identical. Also checked live. |
| `lens-offered-no-tools` | Every lens request offers an empty tool set, replaying the request's `toolsAdded`/`toolsRemoved`. |
| `lens-sees-up-to-its-beat` | Asked after beat 2, the lens on beat 1 carries beat 1's message and not beat 2's. |
| `follow-ups-share-the-fork` | The third question's request carries all three questions: one fork per beat. |
| `main-continues-unchanged` | The main conversation's entries are identical across the questions, and its next turn carries no lens question. Also checked live. |

Live mode can't see the requests, so it runs only the two checks marked live.

## Break it

In `DurableAgent.fork` ([durable-agent.ts](../../packages/agent/src/durable/durable-agent.ts)), drop the line that passes `tools` into the fork's agent. The fork keeps the parent's six tools, the lens writes `lens-leak.txt` into the workspace, `lens-never-reaches-a-tool` and `lens-offered-no-tools` fail, and the smoke exits 1.

## Files

- `run.ts`: the beats, the lens fork and the checks.
- `PROMPT.md`: the prompt to rebuild this lab.
- `FINDINGS.md`: what we learned.
