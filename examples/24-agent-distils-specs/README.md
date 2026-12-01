---
title: Our coding agent distils specs from a session
track: code-ship
status: proposed
tests: umwelten's own pi-durable coding agent, given a prototype session and its diff, writes spec packs and decisions that pass check-specs and contain the behaviors that session established.
needs: [tool-calling]
run:
smoke:
---

# Our coding agent distils specs from a session

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

Split out of [Lab 21](../21-eject-standalone-agent/). The labs are meant to be built and learned from by our own coding agent, not Amp (D-23). This lab asks whether that agent can do the `spec-extract` step: read a fixed prototype session transcript plus its diff, and write `docs/specs/<layer>/<pack>.md` and `docs/decisions.jsonl` in a scratch repo.

The checks the build should end with:

| Check | What it shows |
| --- | --- |
| `specs-valid` | `check-specs.ts --root <scratch>` passes on what the agent wrote |
| `planted-behaviors-present` | Each behavior planted in the fixture session (for example \"Mounted dirs are read-only\", \"A2A needs a bearer token\") has a matching criterion or invariant |
| `person-decisions-credited` | A choice the fixture's person made is recorded with `author.role: \"person\"` |

Offline it uses a scripted faux agent; the real question needs `--live --model mycel:<id>`.
