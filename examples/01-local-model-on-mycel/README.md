---
title: Serve a local model through Mycel
track: run-models
status: proposed
tests: A model running on your own machine dials into Mycel as a supplier and answers a pi tool-calling turn through the same endpoint as hosted models.
needs: [chat, streaming, tool-calling]
run:
smoke:
---

# Serve a local model through Mycel

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

The point of this lab is that local and hosted models look the same to an agent. A machine such as the M4 Max or the Jetson Thor serves an open-weight model with Ollama, llama-swap or MLX, `umwelten supplier` probes what it can really do and dials out to a Mycel Exchange, and the agent asks for `mycel:<model>` like any other. Every other lab, and the coding bench, can then run on that machine without changes.

## What it tests

- **Probe vs. claim:** do the capabilities the supplier advertises (chat, streaming, tool-calling) match what a real pi turn needs?
- **One endpoint:** does `resolvePiModel(parseModelSpecString("mycel:<local model>"))` answer a tool-calling turn routed to the local box?
- **Headroom:** what does the supplier report for concurrency, and does a second request queue or run in parallel? (Ollama serializes at c=1; llama-swap batches. See `reports/2026-07-26-headroom-ollama-does-not-batch.md`.)

## Before you build

- `packages/supplier/` (`dial.ts`, `probe.ts`, `headroom.ts`, `offers.ts`) and `umwelten supplier --help`.
- `packages/pi/src/models.ts` for the `ollama`, `llamaswap` and `mlx` endpoints and the `mycel` provider.
- The hardware recipes on the site's Local page, synced from `The-Focus-AI/local-model-labs-m4-max` and `-thor`.
