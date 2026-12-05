---
title: Our coding agent distils specs from a session
track: evals-specs
status: learned
tests: umwelten's own pi-durable coding agent, given a prototype session and its diff, writes spec packs and decisions that pass check-specs and contain the behaviors that session established.
needs: [tool-calling]
run: MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/24-agent-distils-specs/run.ts --live --model mycel:deepseek/deepseek-v4.1-flash
smoke: pnpm exec tsx examples/24-agent-distils-specs/run.ts
---

# Our coding agent distils specs from a session

Built from [`PROMPT.md`](./PROMPT.md). What it taught us is in [`FINDINGS.md`](./FINDINGS.md). **Live, it passed 1 of 3 runs**: the person's decisions land, but the code's own behaviors don't always become rules.

![Our coding agent distils specs from a session](./preview.png)

Split out of Lab 21 (moved to `habitats-agent`). The labs are meant to be built and learned from by our own coding agent, not Amp (D-23). This lab asks whether that agent can do the `spec-distill` step: read a fixed prototype session transcript plus its diff, and write `docs/specs/<layer>/<pack>.md` and `docs/decisions.jsonl` in a scratch repo.

The checks:

| Check | What it shows |
| --- | --- |
| `specs-valid` | `check-specs.ts --root <scratch>` passes on what the agent wrote |
| `planted-behaviors-present` | Each behavior planted in the fixture session (6-character codes, 401 without the token, 404 for an unknown code) is a rule of any kind except an anti-spec |
| `person-decisions-credited` | Both choices the fixture's person made are recorded with `author.role: "person"` |
| `agent-choice-not-credited-to-person` | The control: the agent's own choice (an in-memory store) is not credited to the person |

## Run it

```bash
pnpm exec tsx examples/24-agent-distils-specs/run.ts            # offline smoke, ~5 s
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/24-agent-distils-specs/run.ts \
  --live --model mycel:deepseek/deepseek-v4.1-flash             # the real question, a few minutes
```

- [`fixture/inputs/`](./fixture/inputs/) is what the agent gets to read: `session.jsonl`, a short prototype session for a link shortener, and `change.diff`, the `server.mjs` it produced. The code establishes three behaviors; the person decides two things (no dedupe, 302 not 301); the agent makes one choice of its own (an in-memory store).
- [`fixture/expected.json`](./fixture/expected.json) is the answer key: keyword groups per behavior and decision. [`fixture/known-good/`](./fixture/known-good/) is what the offline agent writes. Neither enters the agent's checkout.
- `--fixture <dir>` runs the lab on another session with the same layout (`inputs/`, `expected.json`, `known-good/`). The [skill bench](../_skill-bench/)'s attribution-trap case uses it.
- `run.ts` copies the inputs and `.agents/skills/spec-distill/` into a temp repo, bootstraps `docs/` with `check-specs.ts init`, and runs umwelten's own pi-durable coding agent (`InteractiveCodingSession` from `@umwelten/evaluation`) told to follow the skill. Then it scores `docs/specs/` (through `check-specs.ts effective --json`) and `docs/decisions.jsonl` against the answer key.
- Offline, a scripted faux agent reads the skill and inputs and writes a known-good result, so the smoke checks the bootstrap, the validator and the scorer, not a model. `--live` hands the same task to a Mycel model.

## Break it

Credit the agent's choice to the person: in `fixture/known-good/docs/decisions.jsonl`, change D-3's `"author":{"role":"coding_agent","harness":"umwelten"}` to `"author":{"role":"person"}`. The smoke exits 1:

```text
  FAIL  agent-choice-not-credited-to-person: credited to person: in-memory-store→D-3
```
