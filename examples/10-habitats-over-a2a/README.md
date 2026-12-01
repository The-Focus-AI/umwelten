---
title: Serve habitats over A2A
track: durable-agents
status: folded
tests: One HabitatHost opens each habitat's SQLite file on its first request, once, only for safe ids, and serves it as an A2A 1.0 agent whose card points at a reachable endpoint.
needs: [chat]
run: pnpm exec tsx examples/10-habitats-over-a2a/host.ts
smoke: pnpm exec tsx examples/10-habitats-over-a2a/host.ts --smoke
---

# Serve habitats over A2A

```bash
pnpm exec tsx examples/10-habitats-over-a2a/host.ts --smoke
```

One `HabitatHost` serves every habitat under `/habitats/<id>/` on one Node HTTP server (`createHttpHandler`). Each habitat is a `DurableHabitat` with its own `habitats/<id>/habitat.sqlite`, opened when the first request for it arrives. The model is faux, so the lab runs offline.

| Check | What it shows |
| --- | --- |
| `lazy-open` | Nothing is open and no data directory exists before the first request |
| `card-reachable` | The agent card's endpoint is the address the request came in on |
| `a2a-answer` | A2A 1.0 `SendMessage` to that endpoint completes with the habitat's answer |
| `own-sqlite` | The habitat got its own `habitats/research/habitat.sqlite` |
| `open-once` | Two simultaneous first requests to a new habitat open its file once |
| `id-traversal-refused` | An id like `..%2F..%2Fescaped` gets 400 and creates nothing |

Revert the `HabitatHost` fix in `packages/habitat/src/durable/durable-habitat.ts` and four checks fail.
