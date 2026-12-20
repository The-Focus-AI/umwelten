---
title: Ambient agency
track: voice
status: built
tests: Can the conversation surface relevant context before submission and let slow replies recede without restarting work?
needs: [classification, streaming, tool-calling]
run: pnpm exec tsx examples/41-ambient-agency/run.ts
smoke: pnpm exec tsx examples/41-ambient-agency/run.ts --smoke
---

# Ambient agency

![A package comparison and a clock question in the same stream](./preview.png)

Run `pnpm exec tsx examples/41-ambient-agency/run.ts` and open port 7541. Lab 41 shares [Lab 40’s runtime and voice setup](../40-one-conversation/) but saves its own conversations in `output/lab41`.

1. Start a detailed comparison of the npm packages zod, yup and ajv. Ask for the time in Tokyo while the comparison runs.
2. In the main stream, unfinished work collapses after eight seconds in view or when you send another turn. **Working** and **Ready** lead back to the original submission. Focus a thread to keep it expanded. Attention state lasts for this page session.
3. Type “Which npm package had fewer dependencies?” and pause. **Understanding** immediately matches words against messages, reply excerpts and beat titles. After 600 ms it sends the draft to the configured classifier, even when Inspector is closed. This saves no turn and starts no agent. Open **Inspector** for the exact input and scores.
4. Select a related message to focus its thread before sending, or leave routing automatic. **Needs you** lists ambiguous requests. Voice uses the recorded transcript on submission, without partial draft previews.

Run `pnpm exec tsx examples/41-ambient-agency/run.ts --smoke` offline to check the attention rules and recall boundaries.
