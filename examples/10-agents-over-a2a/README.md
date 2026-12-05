---
title: Serve agents over A2A
track: protocols
status: folded
tests: One AgentHost opens each agent's SQLite file on its first request, once, only for safe ids, and serves it as an A2A 1.0 agent whose card points at a reachable endpoint.
needs: [chat]
run: pnpm exec tsx examples/10-agents-over-a2a/host.ts
smoke: pnpm exec tsx examples/10-agents-over-a2a/host.ts --smoke
---

# Serve agents over A2A

![Serve agents over A2A](./preview.png)

```bash
pnpm exec tsx examples/10-agents-over-a2a/host.ts --smoke
```

One `AgentHost` serves every agent under `/agents/<id>/` on one Node HTTP server (`createHttpHandler`). Each agent is a `DurableAgent` with its own `agents/<id>/agent.sqlite`, opened when the first request for it arrives. The model is faux, so the lab runs offline.

| Check | What it shows |
| --- | --- |
| `lazy-open` | Nothing is open and no data directory exists before the first request |
| `card-reachable` | The agent card's endpoint is the address the request came in on |
| `a2a-answer` | A2A 1.0 `SendMessage` to that endpoint completes with the agent's answer |
| `own-sqlite` | The agent got its own `agents/research/agent.sqlite` |
| `open-once` | Two simultaneous first requests to a new agent open its file once |
| `id-traversal-refused` | An id like `..%2F..%2Fescaped` gets 400 and creates nothing |

Revert the `AgentHost` fix in `packages/agent/src/durable/durable-agent.ts` and four checks fail.
