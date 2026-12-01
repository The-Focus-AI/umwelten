---
title: verify-deploy catches planted bugs
track: code-ship
status: proposed
tests: Run by our own coding agent against a small service with known planted violations, verify-deploy marks exactly the violated rules fail and the rest pass.
needs: [tool-calling]
run:
smoke:
---

# verify-deploy catches planted bugs

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

Split out of [Lab 21](../21-eject-standalone-agent/), whose plan graded verify-deploy against specs it had just written itself, so a gate that passed everything would have looked fine. Here the ground truth is planted: a small habitat service with a spec pack of, say, six rules, two of which the code deliberately breaks.

The checks the build should end with:

| Check | What it shows |
| --- | --- |
| `run-is-valid` | The run directory under `docs/runs/` passes `check-specs.ts` |
| `catches-planted` | Both planted violations are `fail` |
| `no-false-alarms` | The other four rules are `pass` |

Offline it uses a scripted faux agent; the real question needs `--live --model mycel:<id>`.
