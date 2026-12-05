Build Lab 31 (`examples/31-voice-live-dual-brain/`) demonstrating **Prototype 3: Dual-Brain Native S2S + DurableAgent** on `DurableAgent` and `@umwelten/substrate`.

Requirements:
1. Expose `/api/voice-live` via `serveAgent({ onUpgrade })` bridging a `gemini-3.8-live` `BidiGenerateContent` Talker (with an offline `MockGeminiLiveTalker` default and `--live` real WebSocket mode) to `DurableAgent`.
2. Declare `NON_BLOCKING` tools (`delegate_to_durable_agent`, `abort_durable_agent`) so the Talker speaks fillers immediately while `DurableAgent` executes durable tools (`run_project_check`) in the background and returns grounded results via `toolResponse`.
3. Persist `sessionResumptionUpdate.newHandle` inside `VoiceSessionDoc` (`agent.sqlite`) and reconnect using that handle on `goAway`.
4. Implement `barge_in` to interrupt both the Talker playback and any active `DurableAgent` run (`conv.abort(ctx)`).
5. Build a two-lane zero-dependency Substrate Shell component (`components/voice-dual-brain.js`) showing Fast Talker vs. Durable Thinker activity side-by-side with `AudioWorklet` mic/speaker support.
6. Provide an offline `--smoke` suite passing with zero API keys.
