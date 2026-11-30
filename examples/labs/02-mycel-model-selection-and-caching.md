# Lab 02 — Pi Agent on Mycel: Automatic Model Selection + Prompt Caching

- **Goal:** A pi agent that gets everything LLM-related from Mycel: it reads the catalog, picks the cheapest model that can do its task, runs multi-turn tool calls through it, and keeps its long prompt cached across turns. It is the LLM half of the agent whose web tools come from [Lab 03](./03-centralized-bearer-token-proxy.md)'s bearer proxy.
- **Modes:** Offline mock Mycel (default, no keys) and hosted Mycel (`--live`, `MYCEL_API_KEY`, `MYCEL_URL` defaults to `https://mycel.thefocus.ai`).
- **Repo Anchors:** [`packages/pi/src/models.ts`](../../packages/pi/src/models.ts) (`resolvePiModel`, `runPiTurn`, Mycel compat), [`packages/mycel/src/buyer/models.ts`](../../packages/mycel/src/buyer/models.ts) (`GET /v1/models`), [`packages/mycel/src/buyer/handler.ts`](../../packages/mycel/src/buyer/handler.ts) (metering, ADR 0017).
- **Prototype:** [`examples/lab-02-mycel-traces/`](../lab-02-mycel-traces/README.md)

---

## 1. What You're Testing

- **Model selection by asking Mycel:** Can an agent state what its task needs (`chat + streaming + tool-calling`, a token profile) and get the right model from `/v1/models` pricing and capabilities, without hard-coding a model id?
- **The LLM path through pi:** Do `resolvePiModel` + `runPiTurn` run multi-turn tool calls on whatever Mycel offers, with the bearer and `X-Mycel-End-User` on every request?
- **Prompt caching:** Does a long, stable system prompt actually get read from cache on later turns, and what does pi need to send for that to happen?

## 2. Visual Target

```mermaid
sequenceDiagram
    participant A as "Lab agent (pi)"
    participant M as "Mycel (hosted or mock)"
    participant U as "Upstream (OpenRouter-style)"
    A->>M: "GET /v1/models"
    M-->>A: "pricing · capabilities · guarantees"
    Note over A: "filter by capabilities, rank by est. $/request"
    loop "3 turns, tool steps"
        A->>M: "POST /v1/chat/completions (cache_control on system, last tool, last msg)"
        M->>U: "relay"
        U-->>M: "SSE + usage.prompt_tokens_details.cached_tokens"
        M-->>A: "SSE + usage"
    end
```

The run prints four steps: **CATALOG** (every model with its verdict), **SELECT**, **AGENT** (each turn, each tool call, then a per-request table of fresh input / cache read / cache write / output / breakpoints / hit %) and **CACHE** (the same prompt three times per eligible model, with and without pi's Mycel cache compat).

## 3. Run It

```zsh
pnpm exec tsx examples/lab-02-mycel-traces/run.ts              # offline walkthrough
pnpm exec tsx examples/lab-02-mycel-traces/run.ts --smoke      # offline, 17 checks, exit 0/1
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-02-mycel-traces/run.ts --live --smoke   # 11 checks
pnpm exec tsx examples/lab-02-mycel-traces/run.ts --live --model mycel:anthropic/claude-opus-5.5       # pin a model
```

## 4. Interactive Walkthrough

1. Run offline and read the CATALOG table: `lab/cheap-prompt` has the lowest prompt price but loses to `lab/balanced` once completion tokens are weighed in; chat-only, decisions-only and the `default` alias are rejected with a reason.
2. Run `--live`. Today it picks `z-ai/glm-5.3-flash`. Watch the hit % column climb after turn 1.
3. Pin `--model mycel:anthropic/claude-opus-5.5` and compare: Opus caches only when breakpoints are sent.
4. Remove `cacheControlFormat: "anthropic"` from the Mycel compat in `packages/pi/src/models.ts` and rerun `--smoke`: 6 checks fail, because no breakpoints go out and nothing is read from cache.

## 5. What We Learned

**Deck:** [Pi Agent on Mycel — Lab 02](https://artifacts.thefocus.ai/a/PGmP2cc-7g0) (unlisted link). The source is [`examples/lab-02-mycel-traces/presentation.html`](../lab-02-mycel-traces/presentation.html).

- **pi did not cache through Mycel.** pi-ai only adds `cache_control` breakpoints for provider `openrouter` with `anthropic/` models. Mycel relays to an OpenRouter-style upstream, so Opus never cached. Fix: `@umwelten/pi` sets `compat.cacheControlFormat: "anthropic"` for the `mycel` provider (both `registerMycelProviderOn` and the ad-hoc target). Live Opus: 0 → 6,612 cached tokens on repeat requests.
- **Providers differ.** With breakpoints, live GLM-5.3-Flash read 4,352–4,608 of ~4,600 prompt tokens on turns 2–3 of the agent run (95–100%), but its isolated three-call probe was inconsistent (0 · 0 · 0 with breakpoints, a 4,096 hit without). DeepSeek hits with or without breakpoints. Upstream routing is not sticky, so cache reads are best-effort for non-Anthropic models.
- **Caching does not lower the Mycel bill today.** Mycel meters prompt tokens itself and ignores `cached_tokens` (ADR 0017), so a cache read is charged at full prompt price. The selector therefore ranks on price only; caching is a latency win for the buyer and a margin win for the Exchange. A cache-read price in `/v1/models` would let selection account for it.
- **`@umwelten/pi` defaults `MYCEL_URL` to `localhost:7438`.** Set it explicitly for hosted Mycel.

## 6. Next: Lab 03 Tools

`agentTools()` in `run.ts` returns a plain `Record<string, ExecutableTool>`. Lab 03's `createWebTools()` returns `web_search` and `web_fetch` in the same shape. Those tools call the real Exa / Firecrawl / Parallel URLs with no key; Lab 03's per-agent HTTPS MITM proxy (`startMitmProxy`) injects that agent's keys. The agent process gets only `agentProxyEnv(...)`: `HTTPS_PROXY=http://<agentId>:<token>@127.0.0.1:7453`, `NODE_EXTRA_CA_CERTS`, and `NODE_USE_ENV_PROXY=1`. So the target agent is: model from Mycel (this lab) + web tools through the proxy (Lab 03).

Caveat for that combination: importing `@umwelten/pi` runs `loadEnv()`, which loads the nearest `.env` above the cwd, so an agent started under a directory with a `.env` (such as `~/.env`) picks up keys it was not given. Start agents where no `.env` is above them, or make `loadEnv()` opt-in in `packages/pi`.
