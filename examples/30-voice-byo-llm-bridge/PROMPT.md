Build Lab 30 (`examples/30-voice-byo-llm-bridge/`) demonstrating **Prototype 2: Managed Voice Edge BYO-LLM Bridge** on `DurableAgent` and `@umwelten/substrate`.

Requirements:
1. Expose `POST /api/v1/chat/completions` via `serveAgent({ extraApiHandler })` supporting both OpenAI SSE streaming (`stream: true`) via `Harness.observeConversation()` and non-streaming JSON (`stream: false`).
2. Execute a durable tool (`lookup_status`) inside `DurableAgent` behind the BYO-LLM stream and commit results into `agent.sqlite`.
3. Detect premature HTTP client disconnects (`res.on("close")` before `[DONE]`) and call `conv.abort(ctx)` + update `VoiceSessionDoc.bargeIns` to model managed-edge barge-in.
4. Expose `/api/voice-edge/events` (SSE telemetry) and `/api/voice-edge/configs` (ready-to-use ElevenLabs Agents, Deepgram Voice Agent API, and Vapi custom LLM configs).
5. Build a zero-dependency Substrate Shell component (`components/voice-byo-edge.js`) that simulates streaming & HTTP drop barge-in and displays live wire telemetry and vendor configs.
6. Provide an offline `--smoke` suite passing with zero API keys.
