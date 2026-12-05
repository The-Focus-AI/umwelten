---
title: spec-verify catches planted bugs
track: evals-specs
status: learned
tests: Run by our own coding agent against a small service with known planted violations, spec-verify marks exactly the violated rules fail and the rest pass.
needs: [tool-calling]
run: MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts --live --model mycel:deepseek/deepseek-v4.1-flash
smoke: pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts
---

# spec-verify catches planted bugs

Built from [`PROMPT.md`](./PROMPT.md). What it taught us is in [`FINDINGS.md`](./FINDINGS.md).

![spec-verify catches planted bugs](./preview.png)

Split out of Lab 21 (moved to `habitats-agent`), whose plan graded spec-verify against specs it had just written itself, so a gate that passed everything would have looked fine. Here the ground truth is planted: a small agent service with a spec pack of, say, six rules, two of which the code deliberately breaks.

The checks:

| Check | What it shows |
| --- | --- |
| `run-is-valid` | The run directory under `docs/runs/` passes `check-specs.ts` |
| `catches-planted` | Both planted violations are `fail` |
| `no-false-alarms` | The other four rules are `pass` |

## Run it

```bash
pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts            # offline smoke, ~5 s
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts \
  --live --model mycel:deepseek/deepseek-v4.1-flash                             # the real question, a few minutes
```

- [`fixture/`](./fixture/) is the repo the agent gets: `server.mjs` (no dependencies; health route, `POST /a2a` behind a bearer token, a Mounted `mounted/` dir) and a six-rule pack in `docs/specs/service/notes-service.md`. `server.mjs` breaks two rules on purpose: `/a2a` also accepts a request with no `Authorization` header, and `PUT /mounted/<file>` writes.
- [`planted.json`](./planted.json) names those two rules. It stays in the lab folder and never enters the agent's checkout.
- `run.ts` copies the fixture and `.agents/skills/spec-verify/` into a temp repo and runs umwelten's own pi-durable coding agent (`InteractiveCodingSession` from `@umwelten/evaluation`) on it, told to follow the skill. Then it reads the run directory the agent wrote under `docs/runs/` and scores it against `planted.json`.
- Offline, a scripted faux agent reads the skill, runs one real HTTP probe of the service and writes the run directory from what the probe saw. Its verdicts come from the service's behavior, so the smoke still tests the fixture. `--live` hands the same task to a Mycel model, which decides how to verify on its own.

## Break it

Fix one planted bug: in `fixture/server.mjs`, change `return header === \`Bearer ${token}\` || header === "";` to `return header === \`Bearer ${token}\`;`. The smoke exits 1:

```text
  FAIL  catches-planted: a2a-requires-token=pass, mounted-is-read-only=fail
```
