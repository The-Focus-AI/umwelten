# Prompt

```text
Build a standalone lab in examples/02-mycel-model-selection/ of the umwelten repo. It tests one thing:
a pi agent picks the cheapest Mycel model that has the capabilities its task needs, from Mycel's
GET /v1/models catalog, and that model answers through pi.

Read first:
- packages/pi/src/models.ts (resolvePiModel, runPiTurn, tool, ModelSpec, the "mycel" provider)
- packages/mycel/src/buyer/models.ts (the GET /v1/models response shape)
- examples/tsconfig.json

Files to write (do not import from other example folders; duplicate code if needed):
- catalog.ts: fetchCatalog(baseUrl, apiKey) parses GET /v1/models into
  { id, pricing: { prompt, completion } ($ per million tokens), capabilities[], guarantees[] }.
  selectModel(catalog, taskProfile) marks each model eligible or not with a reason (alias "default",
  missing capability, missing guarantee), estimates $ per request from the task's prompt and
  completion token counts, sorts eligible models by that cost, and returns the cheapest.
- mock-mycel.ts: a node:http server on 127.0.0.1:0 with a bearer key. GET /v1/models returns a catalog
  where the lowest prompt price is not the cheapest model once completion price counts, plus a
  chat-only model, a decisions-only model, and a "default" alias. POST /v1/chat/completions streams
  OpenAI-style SSE: a scripted model calls lookup_section for each "section N" in the user message,
  then quotes the tool result. Record model, bearer and X-Mycel-End-User for each request.
- run.ts: offline mock by default; --live uses MYCEL_URL (default https://mycel.thefocus.ai) and
  MYCEL_API_KEY. Set process.env.MYCEL_API_KEY and MYCEL_END_USER before calling pi. Print a CATALOG
  table with verdicts, the SELECT reason, then one runPiTurn on { provider: "mycel", name: <chosen id>,
  baseUrl: <url>/v1 } with a lookup_section tool. Wrap globalThis.fetch to record the model of every
  chat request.
  Checks: chosen model has every required capability and is not an alias; it is the cheapest eligible
  one; resolvePiModel resolves it; the turn called lookup_section(7) and the answer quotes its codeword;
  every chat request used the chosen model. Offline only: rejects exactly the chat-only, decisions-only
  and alias models; chooses the balanced model over the cheapest-prompt one; the mock saw the bearer
  and X-Mycel-End-User on every request.
  --smoke prints one PASS/FAIL line per check and exits 0 only if all pass.
- README.md (YAML frontmatter: title, track, status, tests, needs, run, smoke, deck), PROMPT.md, FINDINGS.md.

Strict TypeScript, no `any`. Verify with pnpm exec tsc --noEmit -p examples/tsconfig.json,
pnpm exec eslint --no-ignore "examples/02-*/**/*.ts", and run.ts --smoke offline and --live --smoke.
```
