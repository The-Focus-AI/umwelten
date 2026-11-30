# What we learned

## The answer

The real `pi` CLI with `@leocavalcante/pi-a2a` drives two remote `DurableHabitat` A2A agents. `/a2a list`, `/a2a send` and `/a2a result` work against both, each agent accepts only its own bearer token, and live on DeepSeek V4.1 Flash through Mycel a model running in pi called `a2a_agents`, messaged both agents and summarized their answers.

## What going through it found

- **The live coordinator turn could never have worked.** It started `pi` without `--model`, so pi used its own default model, which had no key: "No API key found for the selected model". The habitats did use `--model`, so everything up to the coordinator turn passed. pi now gets the same model.
- **pi has no Mycel provider.** `@umwelten/pi` knows `mycel:`, but the `pi` CLI only knows providers from its catalog and `models.json`. The lab writes a `models.json` with a `mycel` provider (`openai-completions`, `apiKey: "$MYCEL_API_KEY"`, `X-Mycel-End-User`, `cacheControlFormat: "anthropic"`) into a temp dir and passes `--agent-dir`, so the user's `~/.pi/agent` is untouched. Anyone pointing their own pi at Mycel needs the same entry; `@umwelten/pi` could ship it as a pi extension.
- **The live turn didn't check delegation.** It only required pi to exit 0, so a model that answered without calling the agents would pass. It now counts A2A POSTs per agent during the turn and requires both to be above zero.
- **Only a missing token was tested.** The lab now also sends the researcher's token to the reviewer and requires 401.
- **The recorded live pass didn't reproduce.** A later review reran it. The coordinator prompt said "call a2a_send on both" but gave no message, so DeepSeek called `a2a_agents` and then refused ("a2a_send requires a concrete message"). The prompt now gives each agent a concrete message (Redis-cache risks for researcher, a token-leak audit for reviewer) and asks for a 3-bullet summary.
- **The delegation counter counted rejected requests.** It counted every POST to `/a2a` before auth, so a 401 counted as delegation. It now counts only responses with status 200.
- **The default `--model` was a direct vendor model** (`google:gemini-4-hydrogen`), which breaks D-28 (models only through Mycel). It is now `mycel:deepseek/deepseek-v4.1-flash`.
- **`/a2a send` had a fixed 60 s timeout.** A live habitat turn under load can take longer. `--live` now uses 120 s, the same as the coordinator turn.

## Gotchas

- **One `a2a_send` is several HTTP requests.** pi-a2a sends, then polls the task, so one delegation shows up as many A2A POSTs (12 and 18 accepted POSTs in the 2026-11-30 live run). Count deliveries, not requests.
- **Agents keep context across sends.** pi-a2a reuses each agent's `contextId`, so the coordinator turn's answers refer to the earlier `/a2a send` messages. A fresh question needs a new context.
- **Each agent needs its own origin.** `/.well-known/agent-card.json` is per origin, so two agents can't share a host and port.
- **The pi CLI must be installed globally** (`clean-machine.sh` does it). With pnpm, put `$PNPM_HOME/bin` on `PATH`.

## Not tested

- A coordinator habitat between pi and the agents, busy-agent rejection and self-delegation. That is the "coordinator mesh" prompt in the README.
- Agents on other machines, and TLS.

## Smoke run

```text
2. Verified Agent Card discovery + fail-closed 401 auth (no token, and another agent's token).
   - PASS /a2a list -> ["researcher","reviewer"]
   - PASS /a2a send researcher -> [researcher] Analyzes architecture tradeoffs and risks — handled request: …
   - PASS /a2a send reviewer   -> [reviewer] Audits auth boundaries and failure modes — handled request: …
   - PASS /a2a result researcher … -> TASK_STATE_COMPLETED
ALL MULTI-A2A PI CHECKS PASSED.
```

Live, 2026-11-30, after the fixes above (`MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/11-a2a-coordinator/e2e.ts --live`, default model `mycel:deepseek/deepseek-v4.1-flash`): all of the above with real answers, then the coordinator turn called both agents and summarized them in 3 bullets: `PASS model delegated to both agents (A2A POSTs: researcher 12, reviewer 18)`, `ALL MULTI-A2A PI CHECKS PASSED.` That was one pass. Stability across repeated runs is not yet shown. An earlier recorded pass (researcher 5, reviewer 6) did not reproduce, for the prompt reason above.
