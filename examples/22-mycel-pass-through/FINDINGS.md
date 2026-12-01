# What we learned

## The answer

The Exchange forwards what it doesn't understand. A strict JSON schema and an unknown provider extension reach the supplier unchanged for an Offer that advertises only `chat`. Flipping the supplier, and nothing else, turns a 200 into the supplier's own 400. The catalogue is not a prediction of what works; the supplier is the authority. The gates that should stay still hold: an explicit `X-Exchange-Require-Capability` gets 503 before any supplier call, and a bad credential gets 401.

## What going through it found

- **It was hiding inside Lab 04.** It lived in `04-mycel-exchange/pass-through.ts` and, for a while, was that lab's smoke, so Lab 04's metering claim went unchecked. It's now its own lab, and Lab 04 checks metering only.
- **One assert stopped the whole run.** The script used `node:assert` and printed a single PASS at the end, so the first failure hid every later act. Each act is now its own check with a PASS/FAIL line, and the run exits 1 when any fails.
- **The break test is real.** Putting back the payload-derived gate (`response_format` ⇒ `structured-output`) fails `upstream-accepts` (503 instead of 200) and `upstream-rejects` (503 instead of the supplier's 400), and the smoke exits 1.

## Gotchas

- **A supplier rejection isn't a byte-for-byte pass-through.** The buyer gets Mycel's `upstream_error` envelope with `upstreamStatus` and the supplier's body as a string inside it.
- **`GET /v1/models` capabilities are routing hints only.** A buyer who wants a hard gate has to ask for it with `X-Exchange-Require-Capability`; selecting by catalogue flags (Lab 02) is a choice, not a guarantee the request will be refused elsewhere.

## Not tested

- Real suppliers. Which upstreams accept `response_format`, tools or provider extensions is their answer, and this lab only simulates one.
- Streaming requests.

## Smoke run

```text
  PASS  upstream-accepts: HTTP 200 {"team":"billing","ticket":"DEMO-42"}; supplier got envelope 89d792af42ab unchanged; one debit
  PASS  upstream-rejects: HTTP 400 upstream_error/unsupported_parameter; supplier got the same envelope 89d792af42ab
  PASS  explicit-constraint-enforced: HTTP 503 no_eligible_offer; 0 new supplier calls
  PASS  no-auth-bypass: HTTP 401; 0 new supplier calls; catalog unchanged across all four acts

  4/4 passed
```
