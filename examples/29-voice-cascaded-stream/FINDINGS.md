# What we learned

## The answer

Streaming cascaded voice (`AudioWorklet` -> STT -> `DurableAgent` `LiveDoc` -> `SpeakabilityChunker` -> Multi-Context TTS) promotes cleanly into `@umwelten/voice` (`createCascadedVoiceBridge`) on top of `@umwelten/agent`'s `observeLiveGeneration` and `hasRunningTool`. Clause streaming, fenced code-block summarization, full-duplex playback barge-in, and tool-safe barge-in all work over one shared `agent.sqlite` conversation ledger.

## Folded into `@umwelten/voice` & `@umwelten/agent`

- `observeLiveGeneration` + `extractModelMessageText` + `hasRunningTool` moved to `@umwelten/agent` (`packages/agent/src/runtime/live.ts`).
- `SpeakabilityChunker`, `extractNewTranscriptTurn`, `createSttSession`, `createTtsSession`, `createVoiceController`, `handleVoiceBargeIn`, `createWsUpgradeHandler` (`ws`), and `createCascadedVoiceBridge` moved to `@umwelten/voice`.
- Browser `AudioWorklet` capture (`16kHz` PCM16) and playback (`24kHz` PCM16) live once in `packages/voice/components/lib/audio-worklets.js`, served at `/api/voice/audio-worklets.js` and imported by `packages/voice/components/cascaded/voice-cascaded.js`.

## Gotchas

- **Split closing code fences in `SpeakabilityChunker`:** A ` ``` ` closing fence split across deltas (e.g., `"``"` followed by ``"`"``) previously got consumed inside `inCodeBlock` without closing, swallowing trailing spoken prose. Holding up to two trailing backticks in `buffer` until the next delta or `flush()` fixes split fences cleanly.
- **Tool-safe barge-in:** Interrupting while a durable `ToolTask` (`lookup_status`) is active must cancel TTS playback and steer the user's utterance (`whenBusy: "steer"`) via `handleVoiceBargeIn()` without calling `conv.abort(ctx)` or incrementing `VoiceSessionDoc.bargeIns`, recording `VoiceMetaEntry(event: "barge_in_tool_preserved")`.
- **Relative imports from Substrate `custom/` panels:** `voice-cascaded.js` mounts at `/shell/custom/voice-cascaded.js` (or `/agents/:id/shell/custom/voice-cascaded.js`), so `../../api/voice/audio-worklets.js` resolves cleanly against both single-agent and multi-agent prefixes.

## Smoke run

```text
PASS streams-clauses-before-turn-end — clause="Cascaded voice streaming is active." audioChunks=2
PASS code-blocks-summarized-not-read — clauses=3 (code summarized)
PASS barge-in-aborts-durable-generation — bargeIns=1 lastSpokenChars=42
PASS tool-safe-barge-in-preserves-running-tool — tool completed without abort; steered interrupting utterance
PASS shared-durable-ledger-with-chat — ledgerMessages=9
PASS binary-pcm-mic-triggers-stt — binary 16kHz PCM -> mock-stt -> turn_done
PASS barge-in-while-browser-playing-after-llm-done — bargeIns=2 (duplex over playback)
PASS cumulative-stt-prefix-sliced — cumulative & smart-punctuated prefixes sliced cleanly
PASS voice-selector-and-self-update-tool — ui=Sulafat -> tool=Puck (30 voices)
PASS substrate-component-served — custom:voice-cascaded + audio-worklets.js served
Lab 29 (cascaded voice): all checks passed
```
