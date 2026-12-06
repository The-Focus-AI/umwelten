---
kind: spec
id: voice-interaction
title: Streaming Conversational Voice over DurableAgent and Umwelten Shell
domain: interfaces
tier: 1
status: active
version: 2
uses:
  - standards/per-speaker-agent-identity@1
---

## Intent

Treat streaming conversational voice (cascaded STT→LLM→TTS, managed BYO-LLM voice edges, and dual-brain S2S front-ends) as an ephemeral acoustic projection over `DurableAgent` (`agent.sqlite`), fronted by zero-dependency `@umwelten/substrate` Shell components so voice and text chat share one durable ledger.

## Invariants

- **[voice-ledger-single-source-of-truth]** (*NEVER*): An ephemeral voice transport or vendor Live session **NEVER** replaces the durable conversation store as the source of truth; spoken turns, resumption handles, and barge-in metadata persist in the conversation store, and vendor audio keys **NEVER** ship to the browser.
- **[voice-code-blocks-not-read-verbatim]** (*NEVER*): Cascaded voice TTS output **NEVER** reads raw fenced code block syntax verbatim to the user; fenced code blocks are replaced with a concise spoken summary while preserving the full code block in the chat transcript.

## Anti-Specs

- **[no-audio-wrappers-in-pi-ai]** (*NEVER*): Voice integrations **NEVER** fork `@earendil-works/pi-ai` chat types to embed raw PCM/audio blocks or bundle third-party audio/WebSocket npm packages into `@umwelten/substrate` Shell components.
- **[no-steer-only-mid-speech-barge-in]** (*NEVER*): Mid-speech voice barge-in **NEVER** relies solely on `whenBusy: "steer"` to stop an active generation stream (which queues until a post-tool boundary); interrupting active generation/TTS explicitly aborts the generation and flushes playback.

## Acceptance Criteria

- **[cascaded-clause-streaming-and-tail-flush]**: Cascaded voice bridges stream speakable clauses and audio chunks from live generation deltas before turn completion and flush any trailing tokens committed in the final `AssistantEntry` after the last `100ms` `PROGRESS_COMMIT` so final words are never clipped.
- **[tool-safe-voice-barge-in]**: Voice barge-in (explicit interrupt or BYO-LLM HTTP disconnect) aborts an active generation and flushes audio playback immediately, while letting an already-running durable `ToolTask` finish and queueing the user's interrupting utterance with `whenBusy: "steer"` (D-62).
- **[byo-llm-edge-streaming-contract]**: Managed bidirectional voice edges connect through an OpenAI-compatible streaming `POST /api/v1/chat/completions` (`text/event-stream` ending in `data: [DONE]`) that executes durable tools transparently and converts premature client disconnects into generation aborts.
- **[dual-brain-non-blocking-and-resumption]**: Dual-brain S2S front-ends delegate durable work through `NON_BLOCKING` tool calls (speaking conversational fillers before the `DurableAgent` finishes), persist `sessionResumption` handles in `VoiceSessionDoc` across `goAway` resets, and mirror pure Talker chitchat into the durable conversation store (`VoiceMetaEntry` / transcript records) so chat, Beat Lens, and Explorations see the full spoken session (D-62).

## World Assumptions

- **[vendor-realtime-session-resets]**: Cloud Live/STT/TTS WebSockets (Gemini Live ~10 min resets with 2-hr resumption handles, Deepgram Flux `/v2/listen`, ElevenLabs Multi-Context WS, Cartesia Sonic) reset periodically or deprecate legacy HTTP TTS endpoints (such as OpenAI `/v1/audio/speech` scheduled shutdown on 2027-01-06); breakage surfaces as unexpected WebSocket closes without `goAway`, HTTP `404`/`410` upgrade failures, or absent `sessionResumptionUpdate` handles.
- **[browser-audioworklet-aec-bounds]**: Zero-dependency browser capture relies on `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })` and `AudioWorkletNode` over TCP WebSockets; breakage surfaces as acoustic self-interruption on unmuted speakers or audio stalling on lossy mobile networks.

## Oracles

- **[voice-labs-offline-smoke-oracle]**: Running `examples/29-voice-cascaded-stream/run.ts --smoke`, `examples/30-voice-byo-llm-bridge/run.ts --smoke`, and `examples/31-voice-live-dual-brain/run.ts --smoke` with all `*_API_KEY` env vars unset exits `0` (`PASS` on all checks including tool-safe barge-in and chitchat `VoiceMetaEntry` Golden Pins), `vitest run packages/voice/` passes, and `node --check` passes on all shared `packages/voice/components/**/*.js` Substrate panels.
- **[barge-in-during-running-tool-pin]**: Golden Pin (D-62) — when a user interrupts or drops the BYO-LLM HTTP stream while a durable `ToolTask` (`lookup_status` or `run_project_check`) is already executing before TTS starts, the tool finishes without cancellation and the interrupting speech queues via `whenBusy: "steer"`; interrupting mid-generation/TTS aborts generation and increments `VoiceSessionDoc.bargeIns`.
- **[dual-brain-chitchat-mirror-pin]**: Golden Pin (D-62) — when the Dual-Brain Fast Talker answers pure chitchat (*"Hi there, how are you?"*) without calling `delegate_to_durable_agent`, the exchange is mirrored as passive `VoiceMetaEntry` / transcript records in `agent.sqlite` so chat, Beat Lens, and Explorations see the whole spoken session.

## Open Callouts

*Resolved (v2)* — All three voice prototypes have been folded into `@umwelten/voice` (`packages/voice/`) over `@umwelten/agent`'s `observeLiveGeneration`, `hasRunningTool`, and `createOpenAiCompletionsHandler`:
- `handleVoiceBargeIn()` checks `pi.live` (`hasRunningTool`) before calling `conv.abort(ctx)`, preserving executing durable `ToolTask`s while steering interrupting speech (`whenBusy: "steer"`) and recording `VoiceMetaEntry(event: "barge_in_tool_preserved")`.
- `createDualBrainLiveBridge()` mirrors pure Talker chitchat into both `UserEntry`/`AssistantEntry` and `VoiceMetaEntry(event: "talker_chitchat")`.
