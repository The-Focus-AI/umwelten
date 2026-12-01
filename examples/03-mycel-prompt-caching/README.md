---
title: Mycel prompt caching
track: run-models
status: folded
tests: A pi agent on Mycel sends `cache_control` breakpoints, so later turns read its long system prompt from the upstream cache.
needs: [chat, streaming, tool-calling, prompt-caching]
run: pnpm exec tsx examples/03-mycel-prompt-caching/run.ts
smoke: pnpm exec tsx examples/03-mycel-prompt-caching/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/PGmP2cc-7g0
---

# Mycel prompt caching

A pi agent with a long, stable system prompt runs three tool-calling turns through Mycel. Each request shows how many prompt tokens came from cache. A probe then sends the same prompt with and without pi's Mycel `compat.cacheControlFormat: "anthropic"` to show that the breakpoints are what make caching happen.

## Run it

```zsh
pnpm exec tsx examples/03-mycel-prompt-caching/run.ts              # offline, mock Mycel
pnpm exec tsx examples/03-mycel-prompt-caching/run.ts --smoke      # offline, PASS/FAIL lines, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai MYCEL_API_KEY=... \
  pnpm exec tsx examples/03-mycel-prompt-caching/run.ts --live --smoke [--model mycel:<id>]
```

Offline it pins `lab/balanced`, the model Lab 02 selects from the mock catalog. Live it defaults to `mycel:deepseek/deepseek-v4.1-flash`, the cheapest model that passed every live check.

## Walkthrough

1. AGENT: three turns through `runPiTurn` with a ~5.5k-token handbook prompt and a `lookup_section` tool. The table shows the breakpoints sent, fresh input, cache read, cache write and hit % per request.
2. Offline, request 1 writes the prefix and every later request reads it (99%).
3. CACHE: three identical requests without the compat, then three with it. Offline, only the requests with breakpoints read from cache.
4. Live, pin `--model mycel:anthropic/claude-opus-5.5`: it caches only with breakpoints. GLM caches some of the time.
5. Remove `cacheControlFormat: "anthropic"` from the Mycel compat in `packages/pi/src/models.ts` and rerun `--smoke`: the breakpoint and cache-read checks fail.

## Files

- `run.ts`: the agent run, the cache probe and the checks.
- `mock-mycel.ts`: offline Mycel that caches only at `cache_control` breakpoints, like hosted Mycel's upstream.
- `PROMPT.md`: a prompt to rebuild this folder.
- `FINDINGS.md`: what we learned and the latest smoke output.
