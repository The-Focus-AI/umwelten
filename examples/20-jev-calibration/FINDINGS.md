# What we learned

## The answer

Jev through Mycel works: `--backend mycel --live --limit 3` completed 3 of 3 judgments (one binary, one choice, one ordinal). The binary and choice answers were right with near-zero Brier scores, and the ordinal one was wrong. Three cases say nothing about calibration; the 60-case pilot is the real test.

The offline side was broken, and fixing it turned up a bug in the shared mock runtime that every mock example uses.

## What going through it found

- **The smoke tested nothing.** The default run is a dry run that only validates the 60 fixtures. The smoke is now `--mock`, which runs six judgments end to end and exits 1 unless all complete.
- **`--mock` completed 0 of 6 and still exited 0.** It now fails when any judgment doesn't complete.
- **`--mock` called the real Google API.** Its default model, `google:gemini-3.8-flash`, isn't in the shared roster, so the faux provider didn't list it, and `resolvePiModel` treated it as an unlisted "day-0" model on the real provider. It only failed because the orb's Google key was invalid; with a valid key it would have spent money. Fixed twice over:
  - The lab registers its mock model with the faux catalog.
  - `examples/_shared/mock-runtime.ts` now rejects every `fetch` to a non-loopback host in mock mode, with "Mock mode blocked a network call to …". Any example that asks for an unknown model now fails loudly.
- **The shared mock runtime had stopped recognizing structured output.** pi-ai 1.6 sends the system prompt and the tool list as `system` messages (`toolsAdded`) instead of `context.systemPrompt` / `context.tools`. The mock still read the old fields, so its judge and structured-output branches never fired and every judgment got the fallback answer "READY". It now reads the system messages. Its judgment answers also used an old wire shape (`answers.<id>`, `kind`); they now match `answerSchema` (`{ <id>: { type: "noul" | "choice" | "score", … } }`).
- **model-watch was not affected.** Its judge prompts are recognized from the user message, and a fresh mock `site:bench` run gives the same scores as before.

## Gotchas

- **Mycel needs `MYCEL_END_USER`** (or `HABITAT_ID`) as well as `MYCEL_URL` and `MYCEL_API_KEY`.
- **Jev cost comes from OpenRouter, not Mycel.** The adapter stores `upstreamCostUsd` separately; reconcile with the Exchange ledger by `requestId`.

## Not tested

- The 60-case pilot, `--reverse-options`, and the generative LLM baseline live.
- Direct TypeSafe and OpenRouter backends (no keys in the orb).

## Runs

Mock (`--mock`): 6 cases, 6 completed, exit 0.

Live (`MYCEL_URL=https://mycel.thefocus.ai MYCEL_END_USER=lab-20 … --backend mycel --live --limit 3`):

```text
calls 3 completed 3 failed 0
support/binary      accuracy 1  Brier 0.0008
evidence/choice     accuracy 1  Brier 0
completion/ordinal  accuracy 0  Brier 0.64
```
