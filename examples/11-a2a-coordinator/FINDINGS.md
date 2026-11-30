# What we learned

## The answer

The real `pi` CLI with `@leocavalcante/pi-a2a` drives two remote `DurableHabitat` A2A agents. `/a2a list`, `/a2a send` and `/a2a result` work against both, each agent accepts only its own bearer token, and live on DeepSeek V4.1 Flash through Mycel a model running in pi called `a2a_agents`, messaged both agents and summarized their answers.

## What going through it found

- **The live coordinator turn could never have worked.** It started `pi` without `--model`, so pi used its own default model, which had no key: "No API key found for the selected model". The habitats did use `--model`, so everything up to the coordinator turn passed. pi now gets the same model.
- **pi has no Mycel provider.** `@umwelten/pi` knows `mycel:`, but the `pi` CLI only knows providers from its catalog and `models.json`. The lab writes a `models.json` with a `mycel` provider (`openai-completions`, `apiKey: "$MYCEL_API_KEY"`, `X-Mycel-End-User`, `cacheControlFormat: "anthropic"`) into a temp dir and passes `--agent-dir`, so the user's `~/.pi/agent` is untouched. Anyone pointing their own pi at Mycel needs the same entry; `@umwelten/pi` could ship it as a pi extension.
- **The live turn didn't check delegation.** It only required pi to exit 0, so a model that answered without calling the agents would pass. It now counts A2A POSTs per agent during the turn and requires both to be above zero.
- **Only a missing token was tested.** The lab now also sends the researcher's token to the reviewer and requires 401.

## Gotchas

- **One `a2a_send` is several HTTP requests.** In the live run each agent saw 5–6 A2A POSTs for one delegation, because pi-a2a sends, then polls the task. Count deliveries, not requests.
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

Live (`--live --model mycel:deepseek/deepseek-v4.1-flash`): all of the above plus `PASS model delegated to both agents (A2A POSTs: researcher 5, reviewer 6)`.
