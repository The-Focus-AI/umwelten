# Prompt

```text
Build `examples/20-system-one-decisions/`: a lab that ranks every System One decision model on Mycel by mean Brier score on the same hard cases.

Read first: `packages/evaluation/src/evaluation/judgment/` (`createJevBackend`, which posts to Mycel's `/v1/decisions`; `runPilot`; `answerSchema` in schema.ts for the wire answer shapes `noul` / `choice` / `score`; `JudgmentCase`) and `packages/mycel/src/buyer/models.ts` (the public `GET /v1/models` catalog and its `decisions` capability).

1. `cases.ts`: twelve JudgmentCases, four binary (does the customer request money back now, with conditional, declined and indirect wording), four choice (supported / contradicted / unresolved, where the passage is close to the claim but not the same), four ordinal (three progress levels, where the agent's report sounds finished).
2. `run.ts --live`: list decision models from `${MYCEL_URL}/v1/models` (or `--models a,b`), run every case through `createJevBackend({ model, baseUrl, apiKey: MYCEL_API_KEY, endUser })` with `runPilot`, compute each answer's Brier score yourself (failed calls count as 2), and print and save a ranking by mean Brier with answered count, accuracy and median latency. Models go through Mycel only (D-28).
3. `--smoke` (and the default): start a fake Mycel on loopback serving a catalog with four decision models and one chat model, and `/v1/decisions` answers scripted per model: 0.9 on the right answer, 0.6 on the right answer, 0.9 on a wrong answer, and distributions that don't sum to 1. Print one PASS/FAIL line per check and exit 1 on any failure: finds-decision-models; valid-answers-scored; brier-matches-hand-computed (against values derived by hand, not by the code); brier-separates-equal-accuracy; invalid-answers-rank-last.
4. Strict TypeScript, no `any`; close the server and remove temp dirs in `finally`. README frontmatter and FINDINGS.md.
```
