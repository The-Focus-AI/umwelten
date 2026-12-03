# Prompt

```text
Build examples/10-agents-over-a2a/host.ts: one @umwelten/agent AgentHost serving many SQLite-backed DurableAgents as A2A 1.0 agents on one Node HTTP server via createHttpHandler, with a faux model so it runs offline. Check, printing PASS/FAIL per check and exiting 1 on any failure: nothing opens before the first request; each agent gets its own <dataDir>/<id>/agent.sqlite; the agent card's endpoint is reachable and SendMessage to it completes; two simultaneous first requests open the agent once; an id that decodes to a path outside dataDir is refused and creates nothing. Strict TypeScript, no any, clean up the temp dir in finally.
```
