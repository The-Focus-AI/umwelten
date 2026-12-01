# What we learned

## The answer

Run live on 2026-12-01 through Mycel, all seven decision models in the catalog got every answer they returned right on the twelve hard cases. **Accuracy doesn't tell them apart; calibration does.** Mean Brier spans 60× from best to worst:

```text
  rank model                       answered  accuracy  mean Brier  median ms
  1    liquid/d1.2-ultra           12/12     100%      0.0028      372
  2    typesafe/jev-1.13           12/12     100%      0.0099      322
  3    google/gemini-decision-1    12/12     100%      0.0124      428
  4    liquid/d1.2                 12/12     100%      0.0148      377
  5    typesafe/jev-1.14           12/12     100%      0.0213      322
  6    cloudflare/clef-flash       12/12     100%      0.1204      498
  7    cloudflare/clef             11/12     92%       0.1802      531
```

Mean Brier by kind of question:

| Model | Refund (binary) | Evidence (choice) | Progress (ordinal) |
| --- | --- | --- | --- |
| liquid/d1.2-ultra | 0.0009 | 0.0071 | 0.0004 |
| typesafe/jev-1.13 | 0.0087 | 0.0124 | 0.0087 |
| google/gemini-decision-1 | 0.0020 | 0.0176 | 0.0174 |
| liquid/d1.2 | 0.0254 | 0.0184 | 0.0006 |
| typesafe/jev-1.14 | 0.0075 | 0.0110 | 0.0453 |
| cloudflare/clef-flash | 0.0662 | 0.2599 | 0.0352 |
| cloudflare/clef | 0.0037 | 0.0260 | 0.5108 (one failed answer counts 2) |

Twelve cases is a small sample: the ranking among the top five could change with more. The gap to the two Clef models is large.

## What going through it found

- **The old lab tested one vendor and checked nothing.** It ran Jev only, and its mock "passed" when six calls completed whatever they answered. It now finds every model with the `decisions` capability in Mycel's public catalog and checks the ranking against hand-computed Brier values, so a scoring bug fails the smoke.
- **Easy cases tied the models.** The review found the old cases too easy to separate them. The new cases point the wrong way on the surface (a conditional refund, "18 of 20" against "all", tests that only ran locally), but every model still got them right. Calibration is what separates them, so the lab ranks by Brier and reports accuracy beside it.
- **Jev 1.14 is less sure than 1.13 on progress judgments** (0.0453 against 0.0087), though both picked the right level every time.
- **Clef can answer without a distribution.** For "a design doc, no code" it returned `{ "type": "score", "score": 0.558, "legend": … }`: an expected level and no probabilities. Mycel's Decisions API allows that (OpenRouter makes `probabilities` optional, and Mycel passed it through), but `answerSchema` in `@umwelten/evaluation` requires a full distribution, so the call counts as failed. Without probabilities there is no Brier score; the lab counts it as the worst, 2.

## Gotchas

- **`GET /v1/models` is public**, so discovery needs no key; only `/v1/decisions` does.
- **Answers are cached by model and case** under `--out`. Changing a case changes its cache key; rerunning without changes makes no calls.
- **Prices differ by 12×** in the catalog (input $/M at the time: d1.2 0.021, Jev and d1.2-ultra 0.0441, Clef-flash 0.0399, Gemini decision 0.105, Clef 0.252). The cheapest Liquid models ranked near the top. The run didn't record Mycel's charge per call.

## Not tested

- Option-order invariance (reversing choice options) and the generative-LLM baseline the old pilot had.
- More than twelve cases, or labels reviewed by a second person.
- Cost per model from the Exchange ledger.

## Smoke run

```text
  rank model                       answered  accuracy  mean Brier  median ms
  1    fake/sharp                  12/12     100%      0.0167      3
  2    fake/hedge                  12/12     100%      0.2667      3
  3    fake/wrong                  12/12     0%        1.6833      1
  4    fake/sloppy                 0/12      0%        2.0000      0

  PASS  finds-decision-models: catalog decisions models: fake/hedge, fake/sharp, fake/sloppy, fake/wrong; fake/chat left out
  PASS  valid-answers-scored: fake/sharp 12/12, fake/hedge 12/12, fake/wrong 12/12
  PASS  brier-matches-hand-computed: fake/sharp 0.0167 (expected 0.0167), fake/hedge 0.2667 (expected 0.2667), fake/wrong 1.6833 (expected 1.6833)
  PASS  brier-separates-equal-accuracy: sharp and hedge both 100% accurate; Brier 0.0167 vs 0.2667
  PASS  invalid-answers-rank-last: sloppy answered 0/12, Brier 2, ranked 4 of 4

  5/5 passed
```
