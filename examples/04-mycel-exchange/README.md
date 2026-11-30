---
title: Mycel Exchange end to end
track: run-models
status: learned
tests: A buyer's turn through a local Mycel Exchange is billed from the Exchange's own token count, at the catalogue's retail price, in whole micro-dollars, to the right End User or Application balance.
needs: [chat, streaming]
run: pnpm exec tsx examples/04-mycel-exchange/run.ts
smoke: pnpm exec tsx examples/04-mycel-exchange/run.ts --smoke
---

# Mycel Exchange end to end

```sh
pnpm exec tsx examples/04-mycel-exchange/run.ts --smoke
```

Starts the real Exchange on loopback with an in-memory store and a mock supplier (a stand-in for a DGX on the office network). A pi turn (`runPiTurn` with provider `mycel`, which imports nothing from `@umwelten/mycel`) goes through it as End User `user-1` of an Application that requires the `on-premise` guarantee. Then a second caller uses a static Application credential instead of a JWT. Eight checks:

| Check | What it shows |
| --- | --- |
| `dispatch` | The turn went to the on-premise supplier, attributed to the right Application and End User |
| `own-count` | The supplier claims 137 prompt tokens; the Exchange bills its own count |
| `exact-charge` | Charge equals the catalogue's retail price, computed in this script, each part rounded to the nearest micro-dollar |
| `integer-amounts` | Charge, cost and balance are whole micro-dollars |
| `balance-debited` | The End User's balance drops by exactly the charge |
| `static-credential` | A static credential plus `X-Mycel-End-User` is served and attributed |
| `pool-debited` | An End User nobody funded draws from the Application's pool |
| `no-end-user-refused` | Without `X-Mycel-End-User` the request gets 401, with no supplier call and no record |

Change how `priceRequest` in `packages/mycel/src/metering/counter.ts` rounds (round the sum instead of each part) and `exact-charge` fails, 7 against 8.

## Also here: the sealed envelope (parameter pass-through)

`pass-through.ts` tests a different thing, so it should become its own lab: the supplier, not the catalogue, decides whether a request parameter is supported.

```sh
# Automatic demo + executable regression assertions (about a second).
pnpm exec tsx examples/04-mycel-exchange/pass-through.ts

# Present it live: press Enter before each of four acts.
pnpm exec tsx examples/04-mycel-exchange/pass-through.ts --step

# Machine-readable result; failures exit nonzero.
pnpm exec tsx examples/04-mycel-exchange/pass-through.ts --json
```

No external API keys, network services, or paid calls. This starts the **real
Mycel Exchange** and a **simulated supplier** on ephemeral loopback ports with
an in-memory store, a disposable Application credential, and fake credit. All
servers close when the demo finishes. Answers are deliberately deterministic;
this tests gateway behavior, not an LLM's intelligence or schema compliance.

### The reveal

The catalog advertises only `chat`. The request contains a JSON schema for
routing a refund ticket plus an unknown provider-specific extension. A short
SHA-256 fingerprint makes the unchanged request visible; assertions compare
the full parsed payload, not just its fingerprint.

| Act | Change | HTTP | New upstream calls | What it proves |
| --- | --- | --- | --- | --- |
| 1 | Upstream accepts the schema | 200 | 1 | Missing catalog flags do not block parameters; typed answer arrives and one debit is recorded |
| 2 | Flip **only** upstream behavior | 400 | 1 | Identical request and catalog, different upstream decision; rejection status and error details survive |
| 3 | Add explicit `X-Exchange-Require-Capability` | 503 | 0 | A caller-requested routing constraint is still enforced |
| 4 | Supply an invalid Application credential | 401 | 0 | Pass-through does not bypass authentication |

Presenter prompt before act 2: **“Same model, same catalog, same envelope. Who
should decide whether this works?”** Before act 3: **“What if I explicitly ask
the router to restrict my options?”**

The demo asserts that the catalog never changes. Restoring the old
payload-derived capability gate makes act 1 fail rather than printing a false
success. Dropping fields breaks the full-payload check; hiding supplier errors,
ignoring explicit constraints, or bypassing authentication breaks later acts.
The supplier's rejection is exposed through Mycel's existing `upstream_error`
envelope, not claimed to be a byte-for-byte HTTP error passthrough.

This demo does not alter production, test live providers, or assert production
throughput/cost. Its real-provider counterpart is the three-case Mycel smoke
documented in [the Jev pilot report](../../reports/2026-09-20-jev-development-pilot.md).
