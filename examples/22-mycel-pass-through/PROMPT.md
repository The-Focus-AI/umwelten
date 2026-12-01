# Prompt

```text
Build a self-contained script that boots @umwelten/mycel's Exchange on localhost with an in-memory store and one simulated supplier whose Offer advertises only `chat`. Send a chat completion with a strict `response_format` JSON schema and an unknown provider extension field. Check four things, one PASS/FAIL line each, exit 1 on any failure: (1) with the supplier accepting, the request reaches it byte-for-byte unchanged, returns 200 and records one debit; (2) flipping only the supplier to reject `response_format` returns its 400 in Mycel's `upstream_error` envelope, with the same request forwarded; (3) `X-Exchange-Require-Capability: structured-output` returns 503 `no_eligible_offer` without calling the supplier; (4) an invalid credential returns 401 without calling the supplier, and the catalogue is unchanged throughout. Add `--step` to present it act by act and `--json` for machine-readable output.
```
