# Prompt

```text
Build a standalone lab in examples/03-mycel-prompt-caching/ of the umwelten repo. It tests one thing:
a pi agent on Mycel sends cache_control breakpoints, so later turns read its long system prompt from
the upstream cache.

Read first:
- packages/pi/src/models.ts (resolvePiModel, runPiTurn, tool, ModelSpec, and the "mycel" provider's
  compat.cacheControlFormat: "anthropic")
- packages/mycel/src/buyer/handler.ts (metering; ADR 0017: Mycel ignores cached_tokens when billing)
- examples/tsconfig.json

Files to write (do not import from other example folders; duplicate code if needed):
- mock-mycel.ts: a node:http server on 127.0.0.1:0 with a bearer key. GET /v1/models returns a small
  catalog with pricing. POST /v1/chat/completions streams OpenAI-style SSE with tool calls from a
  scripted model (calls lookup_section for each "section N", quotes tool results, combines codewords
  when asked). Emulate an OpenRouter-style upstream cache: segments are [tools, ...messages]; a prefix
  is cached only at a cache_control breakpoint (last tool, or a message carrying one) and only if it
  is at least 1024 tokens (chars/4); compare prefixes with cache_control stripped and one-part text
  arrays folded to strings; a later request reads the longest cached prefix up to each breakpoint.
  Report usage.prompt_tokens_details.cached_tokens and cache_write_tokens. Record model, bearer and
  X-Mycel-End-User for each request.
- run.ts: offline mock by default (pin the mock's "lab/balanced"); --live uses MYCEL_URL (default
  https://mycel.thefocus.ai) and MYCEL_API_KEY with default model mycel:deepseek/deepseek-v4.1-flash;
  --model mycel:<id> pins another. Read the pinned model's price from GET /v1/models. Set
  process.env.MYCEL_API_KEY and MYCEL_END_USER before calling pi. Wrap globalThis.fetch to record each
  chat request's model and number of cache_control keys.
  AGENT: a ~5.5k-token handbook system prompt with a random nonce, a lookup_section tool, and three
  runPiTurn turns (section 7, section 23, combine). Print a per-request table from the assistant
  messages' usage (breakpoints, fresh in, cache read, cache write, out, hit %) and the retail charge.
  CACHE: resolvePiModel, then 3 identical models.stream calls with compat.cacheControlFormat removed
  and 3 with it, each with a fresh system prompt.
  Checks: each turn called the expected tool and quotes the codewords; every agent request carried at
  least 2 breakpoints and used the pinned model; a later request read the cached prefix; no breakpoints
  without the compat; breakpoints with it; the probe read from cache with breakpoints. Offline only:
  the first request writes and reads nothing; the probe reads only with breakpoints; the mock saw the
  bearer and X-Mycel-End-User on every request; the fetch tap saw every request the mock served.
  --smoke prints one PASS/FAIL line per check and exits 0 only if all pass.
- README.md (YAML frontmatter: title, track, status, tests, needs, run, smoke, deck), PROMPT.md, FINDINGS.md.

Strict TypeScript, no `any`. Verify with pnpm exec tsc --noEmit -p examples/tsconfig.json,
pnpm exec eslint --no-ignore "examples/03-*/**/*.ts", and run.ts --smoke offline and --live --smoke.
Live caching is best-effort for non-Anthropic upstreams; report failures, do not weaken checks.
```
