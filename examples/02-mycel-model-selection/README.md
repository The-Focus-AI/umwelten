---
title: Mycel model selection
track: run-models
status: learned
tests: An agent can pick the cheapest Mycel model that has the capabilities its task needs from `GET /v1/models`, and that model answers through pi.
needs: [chat, streaming, tool-calling]
run: pnpm exec tsx examples/02-mycel-model-selection/run.ts
smoke: pnpm exec tsx examples/02-mycel-model-selection/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/PGmP2cc-7g0
---

# Mycel model selection

A pi agent asks Mycel which model to use instead of hard-coding a model id. It reads the catalog, drops models that lack a required capability, and ranks the rest by the estimated dollar cost of one request. Then it runs one tool-calling turn on the chosen `mycel:<id>` to prove the choice works.

## Run it

```zsh
pnpm exec tsx examples/02-mycel-model-selection/run.ts              # offline, mock Mycel
pnpm exec tsx examples/02-mycel-model-selection/run.ts --smoke      # offline, PASS/FAIL lines, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai MYCEL_API_KEY=... \
  pnpm exec tsx examples/02-mycel-model-selection/run.ts --live --smoke
```

## Walkthrough

1. CATALOG: the run reads `GET /v1/models` and prints each model's price, capabilities, estimated cost per request, and verdict.
2. SELECT: offline, `lab/cheap-prompt` has the lowest prompt price, but `lab/balanced` wins once completion tokens count. The chat-only, decisions-only and `default` alias entries are rejected with a reason.
3. TURN: `runPiTurn` runs on `mycel:<chosen id>`. The model calls `lookup_section(7)` and quotes the codeword.
4. Run `--live`. Today it picks `z-ai/glm-5.3-flash`.

## Files

- `run.ts`: the three steps and the checks.
- `catalog.ts`: reads `GET /v1/models` and selects a model for a task profile.
- `mock-mycel.ts`: offline Mycel with a catalog and SSE chat completions with tool calls.
- `presentation.html`: the deck ([published copy](https://artifacts.thefocus.ai/a/PGmP2cc-7g0)). It also covers caching, which is now Lab 03.
- `PROMPT.md`: a prompt to rebuild this folder.
- `FINDINGS.md`: what we learned and the latest smoke output.
