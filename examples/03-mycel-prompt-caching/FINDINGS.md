# What we learned

- **pi did not cache through Mycel.** pi-ai only adds `cache_control` breakpoints for provider `openrouter` with `anthropic/` models. Mycel relays to an OpenRouter-style upstream, so Opus never cached. Fix: `@umwelten/pi` sets `compat.cacheControlFormat: "anthropic"` for the `mycel` provider (both `registerMycelProviderOn` and the ad-hoc target). Live Opus: 0 → 6,612 cached tokens on repeat requests.
- **Providers differ.** With breakpoints, live GLM-5.3-Flash read most of its ~4,600-token prompt from cache on some later agent turns, but not reliably. Its isolated three-call probe is inconsistent: some runs show 0 · 0 · 0 with breakpoints and a 4,096 hit without. DeepSeek hits with or without breakpoints. Upstream routing is not sticky, so cache reads are best-effort for non-Anthropic models.
- **Only some upstreams report cache writes.** The mock and Opus report `cache_write` on the first request. GLM reports 0 on every request, so the "first request writes" check runs offline only.
- **Caching does not lower the Mycel bill today.** Mycel meters prompt tokens itself and ignores `cached_tokens` (ADR 0017), so a cache read is charged at full prompt price. Caching is a latency win for the buyer and a margin win for the Exchange.
- **`@umwelten/pi` defaults `MYCEL_URL` to `localhost:7438`.** Set it explicitly for hosted Mycel.

- **Live default is DeepSeek V4.1 Flash.** It passed 11/11 live on two runs, with 59–79% of prompt tokens read from cache, for about $0.004 a run. It caches with or without breakpoints, so on DeepSeek the probe shows caching works but not that the breakpoints cause it; Opus (11/11, about 27× the cost) is the model that proves that.

## Smoke output (2026-11-30)

Offline (`--smoke`), exit 0:

```text
  PASS  turn 1 called lookup_section(7)
  PASS  turn 1 answer quotes hollow-thistle
  PASS  turn 2 called lookup_section(23)
  PASS  turn 2 answer quotes kindled-cinder
  PASS  turn 3 answer quotes hollow-thistle + kindled-cinder
  PASS  every request carried cache_control breakpoints
  PASS  every request used the pinned model
  PASS  later requests read the cached prefix
  PASS  without the compat no breakpoints are sent
  PASS  with the compat breakpoints are sent
  PASS  the pinned model caches with breakpoints
  PASS  first request writes the prefix, reads nothing
  PASS  the pinned model caches only with breakpoints
  PASS  mock saw the bearer and X-Mycel-End-User on every request
  PASS  wire tap saw every request the mock served

  15/15 passed
```

Live, `--model mycel:anthropic/claude-opus-5.5 --live --smoke`, exit 0. Agent hit rate 99% on requests 2–5. Probe: 0 · 0 · 0 without breakpoints, 0 · 6612 · 6612 with them.

```text
  PASS  turn 1 called lookup_section(7)
  PASS  turn 1 answer quotes hollow-thistle
  PASS  turn 2 called lookup_section(23)
  PASS  turn 2 answer quotes kindled-cinder
  PASS  turn 3 answer quotes hollow-thistle + kindled-cinder
  PASS  every request carried cache_control breakpoints
  PASS  every request used the pinned model
  PASS  later requests read the cached prefix
  PASS  without the compat no breakpoints are sent
  PASS  with the compat breakpoints are sent
  PASS  the pinned model caches with breakpoints

  11/11 passed
```

Live with the default `mycel:z-ai/glm-5.3-flash`, exit 1. The agent read from cache on requests 3–5 (98–99%). The probe read 0 · 0 · 0 with breakpoints and 0 · 4096 · 0 without them:

```text
  FAIL  the pinned model caches with breakpoints  (reads with compat 0/0/0)

  10/11 passed
```

An earlier GLM run passed the probe (0 · 0 · 19 with breakpoints). The live GLM result is best-effort, as noted above.

Live with the default `mycel:deepseek/deepseek-v4.1-flash`, two runs, both exit 0 and 11/11. Requests read 79% and 59% of prompt tokens from cache. Probe: 0 · 4224 · 0 without breakpoints, 0 · 0 · 4224 with them.
