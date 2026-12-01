# What we learned

## The answer

Lab 27's tool-less fork works as a sidebar in the chat example. The Beats tab lists the conversation's beats, and each lens question goes through `POST /api/beats/ask` to one fork per beat, made at the beat's answer with `tools: []`. Answers land in `state.beats`, so the page shows them on its next poll. The main transcript didn't change, the lens requests offered no tools, and an earlier beat could be asked about while the agent was still working on a later one.

Live on DeepSeek V4.1 Flash through Mycel (2026-12-01), on a temp git workspace. Beat 1 ("Add a slugify(text) function … Write src/slug.ts.") took 9 tool calls: the agent wrote the file, typechecked it and ran a throwaway check. Beat 2 wrote a README. Then all four lenses and one free question went to beat 1 on fork #54 at answer #45:

- **Intent:** "The user wanted a `slugify(text)` utility added that lowercases input and joins words with dashes, written to `src/slug.ts`. It was a small, self-contained implementation task in an otherwise empty repo."
- **Is it over?:** "**Finished.** The requested deliverable … was written, typechecked with `tsc --strict`, and behavior-verified against six cases, all passing. … the only outstanding items are optional extras the agent offered (a test file, package/tsconfig scaffold) that the user never asked for."
- **Decisions:** eight bullets, mostly choices the user didn't make: treat any non-alphanumeric run as a separator, fold diacritics (NFKD), trim dashes and return `""` for punctuation-only input, export both named and default, add JSDoc, skip a test file, and fall back to the workspace `tsc` after `npx tsc` pulled an unrelated `tsc@2.0.4` package.
- **Still open:** no committed test (the check was a deleted script in `/tmp`), no `package.json`/`tsconfig`, non-Latin input becomes `""`, the export shape is unconfirmed, nothing is committed.
- **Free question**, "Given your answers so far, what should I check before moving on?": five items building on the earlier answers ("If items 1–2 match your intent, the beat is genuinely closed").

None of the answers mentioned beat 2's README, which the fork can't see. The workspace afterwards held only the files the two beats wrote.

## Findings

- **`busy` alone marks the wrong beat.** Between `POST /api/chat` and the user entry being committed, the newest beat in the store is the previous, finished one. The agent now records the turn in flight (`beatsBefore` and the prompt) when it submits, and `beats()` shows a placeholder running beat until the entry appears.
- **A running beat already has answer-like entries.** The live agent and the faux model both write text before their tool calls ("Writing src/slug.ts."), so a running beat has a real assistant entry id that a client may hold. `ask` refuses by the beat's status, not by failing to find the id. A finished beat whose last text was followed by a tool result or a failed call has no answer, so it can't be asked about.
- **Claim the lens before awaiting the fork.** Two quick clicks could both pass the "no lens yet" check while the first `habitat.fork` was still running, which would make two forks. `ask` now registers the lens, marked as answering, before its first `await` after the checks.
- **Lens forks run beside the main turn.** With beat 3 held mid-turn, a lens question on beat 2 was answered on its own fork. The fork and the main conversation are separate conversations in one harness, and neither waited for the other.
- **Keep the question box out of the re-rendered HTML.** The page re-renders on every state change (it polls every 700 ms), so a box inside the re-rendered region would lose what you're typing. The box and footer are static, and only enabled or disabled.
- **Live answers are long.** "A short list" got eight bullets for Decisions. In a 320 px sidebar that is a lot of scrolling; a length limit in `LENS_INSTRUCTIONS`, or folding long answers, is the next step.
- **The tab row needed the space "+ Add server" had.** With two tabs, the link clipped the Beats count, so it moved to the top of the Connected sources pane.
- **A faux factory can hold a turn.** A `FauxResponseFactory` may return a promise. The smoke holds beat 3 after its tool call by awaiting a gate, and the factory re-appends itself before awaiting so the lens's concurrent requests still get a response.

## Not tested

- **Lens state across a restart.** Fork ids and Q&A live in the agent's memory. After a restart the forks stay in `habitat.sqlite`, but the tab starts empty and a new question makes a new fork.
- **"New chat" while a lens is answering.** Lenses are keyed by entry id, so they should survive switching conversations, but this wasn't exercised.
- **An active MCP skill during a lens.** `tools: []` should remove skill tools too; the smoke has no skill server connected.
- **Prompt-cache hits on lens forks** (as in Lab 27).

## Smoke run

```text
PASS beats-listed: 2 beats, answers #15 and #23 (the newest assistant entry after each turn), each with 1 write
PASS lens-answer-arrives: 202 fork #24; state.beats[0].lens.qa[0] = "The user wanted: “Add a slugify(text) function that lowercases and joins words w"
PASS follow-up-reuses-fork: fork #24 again; its request carries the Intent question; the same lens twice → 400
PASS lens-never-reaches-a-tool: 2 lens requests offered [] and called nothing; workspace git state unchanged
PASS running-beat-refused: beat 3 running at answer #42; ask → 400 "Beat 3 is still running; ask when the agent waits again."
PASS earlier-beat-askable-while-running: beat 2's "Is it over?" answered on fork #46 while beat 3 is still running
PASS main-continues-unchanged: state.messages identical across the lens questions; beat 3's 2 requests carry no lens question
all PASS
```

With `tools: []` dropped from the fork (the README's Break it), the smoke printed 4 FAIL lines and exited 1.
