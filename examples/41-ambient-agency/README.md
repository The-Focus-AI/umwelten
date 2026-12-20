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

## Open questions

After each completed beat, a tool-free model call reviews the exchange and the previous open questions. It keeps up to two unresolved facts or decisions per thread, drops answered questions, and stores the snapshot with the beat. Existing beats get this pass once. If the update fails, the previous questions stay visible and Inspector flags the missed update.

The sidebar shows each thread’s goal. **Understanding** shows the current thread’s dated findings, what could change and its open questions. Select a question to focus its source. **Inspector** shows what the lab understood after each turn. These are summaries of past replies, not fresh lookups. Waiting does not start a monitor.

System 1 sees the same brief during previews and submissions. A dated goal stays relevant through its final day (UTC), then moves to Past. Past threads stay in the sidebar but drop out of ordinary suggestions. Focus one or mention its subject to bring it back. Undated threads without pending changes move to Background after a week.

## Optional web search

Set `PARALLEL_API_KEY` in the server environment and restart Lab 41. In Amp, use a proxy secret for `api.parallel.ai` and the `x-api-key` header. Give the server the proxy placeholder instead of the actual key. Keep credentials out of chat, source files and browser settings.

Choose **Tools → Parallel Search** to draft a sample question. Sending a request lets interactive and background agents use [Parallel Search](https://docs.parallel.ai/search/search-quickstart). Each call sends a research objective and up to three queries and can incur charges. Draft predictions never call Parallel. Without a key, the tool is absent.
