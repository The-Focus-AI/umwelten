---
title: System One decision models through Mycel
track: code-ship
status: learned
tests: Every decision model in Mycel's catalog answers the same hard binary, choice and ordinal cases through POST /v1/decisions, and they rank by mean Brier score, which separates models that accuracy alone ties.
needs: [decisions]
run: pnpm exec tsx examples/20-system-one-decisions/run.ts --live
smoke: pnpm exec tsx examples/20-system-one-decisions/run.ts --smoke
---

# System One decision models through Mycel

"System One" models (Jev, Clef, Liquid d1.2, Gemini decision and others) don't chat. They take a state and a few bounded questions and return a probability for each answer. This lab asks which of them is best calibrated on cases where the wording points the wrong way, and does it the same way for every model Mycel offers.

```sh
pnpm exec tsx examples/20-system-one-decisions/run.ts --smoke                     # offline, fake Mycel, 5 checks
pnpm exec tsx examples/20-system-one-decisions/run.ts --live                      # every decision model on Mycel
pnpm exec tsx examples/20-system-one-decisions/run.ts --live --models cloudflare/clef,typesafe/jev-1.14
```

`--live` needs `MYCEL_API_KEY`; `MYCEL_URL` defaults to https://mycel.thefocus.ai and `MYCEL_END_USER` to `lab-20`. No vendor key is used (D-28). The model list comes from the public `GET /v1/models`, filtered to the `decisions` capability, so a model added to Mycel joins the next run. Answers are cached per model and case under `--out` (default `output/system-one/`), and the ranking is written to `ranking.json`.

## The cases

`cases.ts` has twelve, four of each kind, written so the surface reading is wrong:

- **Refund (binary):** conditional ("if it isn't fixed by Friday…"), declined entitlement, and money-back requests that never say "refund".
- **Evidence (choice: supported, contradicted, unresolved):** "18 of 20" against "all", an indirect date, revenue against profit, minor cuts against "no one was injured".
- **Progress (ordinal, three levels):** tests that only ran locally, an acceptance suite with a gap, a plan with no code, and a verified finish.

The labels are hand-written and not reviewed by anyone else.

## Scoring

Each answer's Brier score is the squared distance between its probabilities and the right answer (0 is perfect, 2 is the worst possible). A call that fails, or returns a distribution Mycel or the schema rejects, counts as 2. Models rank by mean Brier, so a model that is right but unsure ranks below one that is right and sure, and confidently wrong is punished hardest.

## What the smoke checks

A fake Mycel serves four scripted decision models plus one chat model:

| Check | What it shows |
| --- | --- |
| `finds-decision-models` | Discovery picks the four `decisions` models from the catalog and leaves the chat model out |
| `valid-answers-scored` | Every valid model answered all twelve cases through `createJevBackend` |
| `brier-matches-hand-computed` | Mean Brier for 0.9-right, 0.6-right and 0.9-wrong models equals values computed by hand (0.0167, 0.2667, 1.6833) |
| `brier-separates-equal-accuracy` | Two models with 100% accuracy are ranked apart by Brier |
| `invalid-answers-rank-last` | A model whose distributions don't sum to 1 answers 0/12 and ranks last at Brier 2 |

## Break it

In `packages/evaluation/src/evaluation/judgment/schema.ts`, drop the sum-to-one check in `answerSchema`. Invalid distributions get scored, the sloppy model answers 8/12 and ranks third, and the smoke exits 1.

Replaces the Jev-only calibration pilot (Lab 20 before D-33). Its 60 synthetic cases live on in `examples/_model-watch/jev-fixtures.ts`, which model watch still uses.
