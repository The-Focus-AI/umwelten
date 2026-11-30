# Prompt

```text
Build a lab under `examples/01-local-model-on-mycel/` showing that a model served on this machine reaches an agent through Mycel exactly like a hosted model.

Read first: `packages/supplier/src/` (`dial.ts`, `probe.ts`, `headroom.ts`, `offers.ts`, `command.ts`), `packages/mycel/` (how the Exchange registers supplier offers and dispatches by capability and guarantee), `packages/pi/src/models.ts` (`ollama`, `llamaswap`, `mlx` endpoints; the `mycel` provider; `resolvePiModel`, `runPiTurn`), and `examples/04-mycel-exchange/run.ts` for booting a local Exchange.

Requirements:
1. `run.ts` boots a local Mycel Exchange on loopback with an in-memory store and a funded end user, starts the supplier against a local runtime (`--runtime ollama|llamaswap|mlx`, default ollama at its usual port), lets it probe and dial in, and prints the offers it published with their probed capabilities and headroom.
2. It then runs a two-step tool-calling turn with `runPiTurn` on `mycel:<offered model>` (a small `lookup` tool) and prints the answer, the tool call, tokens, tok/s and the micro-dollar charge.
3. It sends two concurrent requests and reports whether they ran in parallel or queued.
4. Offline (`--smoke` with no local runtime reachable): use a scripted OpenAI-compatible fake runtime on loopback so every check still runs. With a runtime reachable, `--smoke` uses it. `--exchange <url>` dials into an existing Exchange such as https://mycel.thefocus.ai instead of booting one.
5. `--smoke` checks: the supplier's offers list tool-calling only if the probe saw a tool call; the pi turn routed through Mycel reached the local runtime; the tool was called and the answer used its result; the charge was recorded; concurrency was measured. PASS/FAIL lines, exit 0 only if all pass.
Strict TypeScript, no `any`, everything closed in `finally`. Write what you learn about each runtime into FINDINGS.md.
```
