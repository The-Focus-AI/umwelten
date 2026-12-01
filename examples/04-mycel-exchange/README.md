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

Starts the real Exchange on loopback with an in-memory store and a mock supplier (a stand-in for a DGX on the office network). A pi turn (`runPiTurn` with provider `mycel`, which imports nothing from `@umwelten/mycel`) goes through it as End User `user-1` of an Application that requires the `on-premise` guarantee. Then a second caller uses a static Application credential instead of a JWT. Nine checks:

| Check | What it shows |
| --- | --- |
| `dispatch` | The turn went to the on-premise supplier, attributed to the right Application and End User |
| `own-count` | The supplier claims 137 prompt tokens; the Exchange bills its own count |
| `own-completion-count` | The supplier claims 9 completion tokens; the Exchange bills its own count of the text it relayed (at least characters ÷ 4) |
| `exact-charge` | Charge equals the catalogue's retail price, computed in this script, each part rounded to the nearest micro-dollar |
| `integer-amounts` | Charge, cost and balance are whole micro-dollars |
| `balance-debited` | The End User's balance drops by exactly the charge |
| `static-credential` | A static credential plus `X-Mycel-End-User` is served and attributed |
| `pool-debited` | An End User nobody funded draws from the Application's pool |
| `no-end-user-refused` | Without `X-Mycel-End-User` the request gets 401, with no supplier call and no record |

Change how `priceRequest` in `packages/mycel/src/metering/counter.ts` rounds (round the sum instead of each part) and `exact-charge` fails. Make the handler record the supplier's completion count instead of its own and `own-completion-count` fails; before that check existed, every check passed with it.

Parameter pass-through (the supplier, not the catalogue, decides what a request may carry) is its own lab now: [Lab 22](../22-mycel-pass-through/).
