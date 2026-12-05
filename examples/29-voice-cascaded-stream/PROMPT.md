Build Lab 29 (`examples/29-voice-cascaded-stream/`) demonstrating **Prototype 1: Cascaded Streaming Voice** on `DurableAgent` and `@umwelten/substrate`.

Requirements:
1. Expose `/api/voice` via `serveAgent({ onUpgrade })` using the shared zero-dependency WebSocket helper (`examples/_voice/ws.ts`).
2. Support pluggable STT (`mock`, `deepgram` Flux `wss://api.deepgram.com/v2/listen`, `gemini` `gemini-3.5-transcribe-live`) and TTS (`mock`, `elevenlabs` Multi-Context WS, `cartesia` Sonic WS, `gemini` `gemini-3.8-flash-tts`).
3. Observe `pi.live` deltas via `Harness.observeConversation()` (`observeLiveGeneration`), filter fenced code blocks via `SpeakabilityChunker`, and stream spoken clauses + 24 kHz PCM16 audio frames before the turn completes.
4. Implement mid-stream barge-in that flushes browser playback, cancels the active TTS `context_id`, calls `conv.abort(ctx)`, and persists `bargeIns` + `lastSpokenChars` in `VoiceSessionDoc`.
5. Build the UI as a zero-dependency plain-ESM `@umwelten/substrate` component (`components/voice-cascaded.js`) using inline `AudioWorklet` processors and mounted via `shell.customDir`.
6. Provide an offline `--smoke` suite testing clause streaming, code summarization, barge-in abort, shared `/api/state` ledger, and `/shell/` serving with zero API keys.
