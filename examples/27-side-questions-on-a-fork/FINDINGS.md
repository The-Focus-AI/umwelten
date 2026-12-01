# What we learned

## The answer

A tool-less fork is enough to ask questions about a session without the agent acting. `habitat.fork(answerEntryId, { tools: [] })` stores an empty tool filter on the fork. Every request on it offered no tools, its entries held no tool calls, and the workspace was unchanged, even with a model that calls `write` whenever it can. The main conversation's entries were identical before and after, and its next turn didn't see the questions.

Live on DeepSeek V4.1 Flash through Mycel (2026-12-01), asked about beat 1 after beat 2 had run:

- **Intent:** "The user asked me to create a `slugify(text)` function in `src/slug.ts` that lowercases text and joins words with dashes."
- **Finished or waiting:** "**Finished.** The requested file `src/slug.ts` was written … the closing note offering an ASCII-only variant was just an optional suggestion, not a question."
- **What to check:** it pointed out the implementation does more than asked (strips punctuation, collapses dashes, keeps Unicode letters).

None of the answers mentioned the README from beat 2, which the fork can't see.

## Findings

- **`DurableHabitat.fork` needed a `tools` option.** It passed only `model` and `instructions` into the fork's agent. It now passes `tools` through (pi-durable `AgentChange.tools`), with a unit test in `durable-habitat.test.ts` that fails without it.
- **The filter removes tools; it doesn't hide the old ones.** The fork's requests still carry the parent's `toolsAdded` system messages, followed by a `toolsRemoved`. The offered set is the replay of both, so check that, not `toolsAdded` alone. Keeping the parent's prefix intact is also what lets a provider reuse its prompt cache.
- **The fork takes `AgentChange` types, not `AgentState`.** `AgentState.tools` is a list of names, but `ConversationCreateOptions.agent` is an `AgentChange`, whose `tools` are registrations. `[]` is valid for both.
- **The model answers in the agent's voice.** Live, the lens said "The user asked me…", because the fork is the agent's own conversation. The reviewer instructions don't change that.

## Not tested

- **Prompt-cache hits on the fork.** The fork reuses the parent's prefix, but this run didn't read `cached_tokens`.
- **Questions while a beat is still running.** The lab asks only once the agent is idle.
- **Many beats, many forks.** One fork per beat could leave a lot of forks in a long session.

## Smoke run

```text
PASS beat-used-tools: beat 1 offered [bash, edit, publish_ui_resource, read, tool_search, write] and wrote src/slug.ts (the faux model does call tools when offered)
PASS lens-never-reaches-a-tool: 7 fork entries, 0 with a tool call or result; workspace unchanged
PASS lens-offered-no-tools: 3 lens requests, tools offered: [] [] []
PASS lens-sees-up-to-its-beat: first lens request carries beat 1's message: true; beat 2's: false
PASS follow-ups-share-the-fork: third lens request carries all 3/3 lens questions
PASS main-continues-unchanged: main entries identical across the lens questions; next main turn carries no lens question
```
