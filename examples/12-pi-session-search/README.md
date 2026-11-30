---
title: Session search inside pi
track: durable-agents
status: learned
tests: @umwelten/pi finds a pi-durable conversation on disk as an Exploration without writing to its SQLite file, and promotes a rule from it into FACTS.md.
needs: [chat]
run: pnpm exec tsx examples/12-pi-session-search/demo.ts
smoke: pnpm exec tsx examples/12-pi-session-search/demo.ts --smoke
---

# Session search inside pi

```bash
pnpm exec tsx examples/12-pi-session-search/demo.ts --smoke
```

`@umwelten/pi` is a pi extension (`pi install ./packages/pi`). This lab runs one `DurableHabitat` turn so a pi-durable conversation exists on disk, projects the project's sessions into Explorations, and loads the extension onto a stand-in pi host to promote a rule into `FACTS.md`.

| Check | What it shows |
| --- | --- |
| `durable-projected` | The pi-durable conversation shows up as one Exploration named after its first question |
| `store-untouched` | Projection leaves every `habitat.sqlite*` file byte-for-byte unchanged |
| `tools-registered` | The extension registers `umwelten_session_search` and `umwelten_promote_knowledge` |
| `fact-promoted` | `umwelten_promote_knowledge` writes the rule into `FACTS.md` |

It also prints a **known gap**: `umwelten_session_search` cannot find the conversation. See [FINDINGS.md](./FINDINGS.md).
