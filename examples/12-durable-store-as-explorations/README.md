---
title: A pi-durable store as Explorations
track: durable-runtime
status: learned
tests: Projecting a directory with @umwelten/sessions turns a pi-durable agent.sqlite into one Exploration per conversation, forks included, without writing to the store.
needs: [chat]
run: pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --keep
smoke: pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --smoke
---

# A pi-durable store as Explorations

![A pi-durable store as Explorations](./preview.png)

```bash
pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --smoke
```

The script runs one `DurableAgent` turn, forks the conversation at the answer and runs a different turn on the fork, and closes the agent. Then it makes `agent.sqlite` and its directory read-only and projects the directory with `@umwelten/sessions` (`projectSessions`, then the pi-durable adapter's `getMessages`). It uses an offline faux model.

| Check | What it shows |
| --- | --- |
| `one-per-conversation` | The root and the fork are two source sessions and two Explorations |
| `root-unchanged` | The root's messages are its own two; nothing from the fork leaks in |
| `fork-inherits-and-diverges` | The fork starts with the root's question and ends with its own answer |
| `store-untouched` | The read-only store projects, and its files hash the same with no new `-wal`/`-shm` files |

## Break it

Put back the adapter from before the read-only fix (`git show 51cfcdd:packages/sessions/src/adapters/pi-durable-adapter.ts`). It opens the store read-write to run migrations, so it can't read a store it can't write. The first three checks fail and the smoke exits 1.

Session search and knowledge promotion used to be part of this lab. They're out until each can be its own lab; see [FINDINGS.md](./FINDINGS.md).
