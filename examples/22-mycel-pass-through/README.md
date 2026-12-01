---
title: Mycel forwards parameters; the supplier decides support
track: run-models
status: learned
tests: A request parameter the catalogue doesn't advertise still reaches the supplier unchanged, and whether it works is the supplier's answer, not the Exchange's.
needs: [chat]
run: pnpm exec tsx examples/22-mycel-pass-through/run.ts --step
smoke: pnpm exec tsx examples/22-mycel-pass-through/run.ts --smoke
---

# Mycel forwards parameters; the supplier decides support

```sh
pnpm exec tsx examples/22-mycel-pass-through/run.ts --smoke   # four checks, about a second
pnpm exec tsx examples/22-mycel-pass-through/run.ts --step    # present it: press Enter before each act
pnpm exec tsx examples/22-mycel-pass-through/run.ts --json    # machine-readable; failures exit 1
```

No API keys, network services or paid calls. It starts the **real Mycel Exchange** and a **simulated supplier** on loopback ports, with an in-memory store, a disposable Application credential and fake credit. The answers are deterministic: this tests the gateway, not a model.

The catalogue advertises only `chat`. The request carries a JSON schema for routing a refund ticket plus an unknown provider extension. A short SHA-256 fingerprint makes the unchanged request visible; the checks compare the full parsed payload.

| Check | Change | HTTP | New supplier calls | What it shows |
| --- | --- | --- | --- | --- |
| `upstream-accepts` | Supplier accepts the schema | 200 | 1 | A missing catalogue flag doesn't block the parameter; the typed answer arrives and one debit is recorded |
| `upstream-rejects` | Flip **only** the supplier | 400 | 1 | Same request, same catalogue, different supplier answer; its status and error body come back |
| `explicit-constraint-enforced` | Caller sends `X-Exchange-Require-Capability` | 503 | 0 | A routing constraint the caller asks for is still enforced |
| `no-auth-bypass` | Invalid Application credential | 401 | 0 | Pass-through doesn't bypass authentication; the catalogue never changed |

The last two are controls: they show that "forward everything" didn't turn off the gates that should stay.

Presenter prompt before act 2: **"Same model, same catalogue, same envelope. Who should decide whether this works?"** Before act 3: **"What if I explicitly ask the router to restrict my options?"**

## Break it

In `packages/mycel/src/buyer/handler.ts`, add `structured-output` to the required capabilities whenever the body has `response_format` (the old payload-derived gate). `upstream-accepts` and `upstream-rejects` fail, and the smoke exits 1.

The supplier's rejection comes back in Mycel's `upstream_error` envelope; it isn't a byte-for-byte copy of the supplier's HTTP error. The real-provider counterpart is the three-case Mycel smoke in [the Jev pilot report](../../reports/2026-09-20-jev-development-pilot.md).

Split out of [Lab 04](../04-mycel-exchange/), which now tests metering only.
