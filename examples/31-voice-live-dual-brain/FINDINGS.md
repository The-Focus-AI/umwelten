# What we learned

## The answer

Pairing a low-latency S2S **Fast Talker** (`gemini-3.8-live` `BidiGenerateContent`) with a background **Durable Thinker** (`DurableAgent` invoked via `NON_BLOCKING` function declarations) preserves sub-second acoustic presence and conversational fillers without giving up SQLite durability, tool execution, or cross-restart memory hydration.

## Folded into `@umwelten/voice` & `@umwelten/agent`

- `createDualBrainLiveBridge`, `createGeminiLiveTalker`, `createMockLiveTalker`, `appendMirroredUserTurn`, `appendMirroredAssistantTurn`, `loadRecentLiveTurns`, and `createVoiceController` moved to `@umwelten/voice`.
- `voice-dual-brain.js` moved to `packages/voice/components/dual-brain/voice-dual-brain.js` and shares `packages/voice/components/lib/audio-worklets.js` with Lab 29's panel via `/api/voice/audio-worklets.js`.

## Gotchas

- **Pure Talker chitchat must be audited in `VoiceMetaEntry`:** Alongside passively mirroring `UserEntry` and `AssistantEntry` (`appendMirroredUserTurn` / `appendMirroredAssistantTurn`), `createDualBrainLiveBridge` emits `VoiceMetaEntry(event: "talker_chitchat")` so Beat Lens, Explorations, and audit queries see non-delegated voice exchanges as first-class records.
- **Tool-safe barge-in across dual brains:** On `barge_in`, `talker.interrupt()` immediately silences the Fast Talker, while `handleVoiceBargeIn()` checks `pi.live`: active Thinker generation aborts (`conv.abort(ctx)` + `bargeIns += 1`), whereas an already-running durable `ToolTask` (`run_project_check`) finishes undisturbed (`barge_in_tool_preserved`).
- **Process restart resumption:** `bridge.initialize()` hydrates the stored voice from `VoiceSessionDoc` and clears stale `resumptionHandle` values on boot so a restarted server opens a fresh Live WebSocket and replays `loadRecentLiveTurns()` via `clientContent`.

## Smoke run

```text
PASS talker-streams-audio-and-transcripts — audioChunks=1 text="Heard you loud and clear. That was quick"
PASS talker-turns-mirrored-to-chat — messages=2 (chitchat mirrored + VoiceMetaEntry)
PASS non-blocking-delegation-with-filler — fillerIdx=12 thinkerDoneIdx=22
PASS session-resumption-persists-across-goaway — resumedFrom=gemini-live-handle-3
PASS barge-in-interrupts-both-brains — bargeIns=1 (Talker + Thinker aborted)
PASS barge-in-preserves-running-durable-tool — Talker interrupted; running run_project_check preserved
PASS chat-turns-sync-into-live-talker — Chat user & assistant turns pushed via clientContent
PASS voice-selector-and-self-update-tool — ui=Sulafat -> tool=Puck (30 voices)
PASS sqlite-persists-memory-and-voice-across-restart — restarted voice=Sulafat hydratedTurns=2
PASS substrate-component-served — custom:voice-dual-brain + audio-worklets.js served
Lab 31 (Live dual-brain): all checks passed
```
