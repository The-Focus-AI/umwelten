# What we learned

- **Selection needs both prices.** Ranking on prompt price alone picks the wrong model. The selector estimates $ per request from the task's prompt and completion token counts. Offline, `lab/cheap-prompt` has the lowest prompt price, but `lab/balanced` is cheaper per request.
- **Filter before ranking.** Chat-only and decisions-only models lack `tool-calling`. The `default` alias routes to another listed model, so picking it hides the real choice.
- **Live today it picks `z-ai/glm-5.3-flash`.** It resolves as `mycel:z-ai/glm-5.3-flash` through `resolvePiModel` and calls the tool correctly.
- **Caching does not change the ranking today.** Mycel meters prompt tokens itself and ignores `cached_tokens` (ADR 0017), so a cache read costs the full prompt price. The selector ranks on price only. A cache-read price in `/v1/models` would let selection account for caching. Lab 03 covers caching.
- **`@umwelten/pi` defaults `MYCEL_URL` to `localhost:7438`.** Set it explicitly for hosted Mycel.

## Smoke output (2026-11-30)

Offline (`--smoke`), exit 0:

```text
  PASS  chosen model has every required capability and is not an alias
  PASS  chosen model is the cheapest eligible one for the task profile
  PASS  selection rejects chat-only, decisions-only and alias models
  PASS  selection weighs completion price, not prompt price alone
  PASS  mycel:lab/balanced resolves through resolvePiModel
  PASS  turn called lookup_section(7)
  PASS  answer quotes hollow-thistle
  PASS  every chat request asked Mycel for the chosen model
  PASS  mock saw the bearer and X-Mycel-End-User on every request

  9/9 passed
```

Live (`MYCEL_URL=https://mycel.thefocus.ai --live --smoke`), exit 0:

```text
  PASS  chosen model has every required capability and is not an alias
  PASS  chosen model is the cheapest eligible one for the task profile
  PASS  mycel:z-ai/glm-5.3-flash resolves through resolvePiModel
  PASS  turn called lookup_section(7)
  PASS  answer quotes hollow-thistle
  PASS  every chat request asked Mycel for the chosen model

  6/6 passed
```
