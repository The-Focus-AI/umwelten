# `@umwelten/voice`

Streaming conversational voice over `DurableAgent` (`@umwelten/agent`) and zero-dependency `@umwelten/substrate` Shell components (published under `umwelten/voice`).

- **Durable Voice Ledger (`src/doc.ts`)**: `VoiceSessionDoc` (`umwelten.voice`), `VoiceMetaEntry` (`umwelten.voice-meta`), `createVoiceExtension()`, `appendMirroredUserTurn()`, `appendMirroredAssistantTurn()`, `loadRecentLiveTurns()`, and `createVoiceController()` (`set_voice` tool + runtime voice catalog across 30 Gemini voices).
- **Streaming Chunking & PCM Helpers (`src/chunker.ts`)**: `SpeakabilityChunker` (splits speakable clauses from Markdown deltas while replacing fenced code blocks with a spoken summary), `makePcmTone()`, and `extractNewTranscriptTurn()`.
- **Tool-Safe Barge-In (`src/barge-in.ts`)**: `handleVoiceBargeIn()` preserves already-running durable `ToolTask`s (steering interrupting speech via `whenBusy: "steer"`) while aborting mid-generation speech and incrementing `VoiceSessionDoc.bargeIns`.
- **Three Voice Bridges**:
  - `createCascadedVoiceBridge()` (`src/cascaded.ts`) — `AudioWorklet` PCM capture + streaming STT (`deepgram`, `gemini`, `mock`) → `observeLiveGeneration` → `SpeakabilityChunker` → streaming TTS (`elevenlabs`, `cartesia`, `gemini`, `mock`).
  - `createByoLlmVoiceBridge()` (`src/byo-llm.ts`) — OpenAI-compatible streaming `POST /api/v1/chat/completions` (`createOpenAiCompletionsHandler`) for ElevenLabs Agents, Deepgram Voice Agent API, or Vapi.
  - `createDualBrainLiveBridge()` (`src/dual-brain.ts`) — `gemini-3.8-live` Fast Talker + `NON_BLOCKING` `DurableAgent` delegation with `sessionResumption` handles persisted across `goAway` resets and chitchat mirrored to `agent.sqlite` + `VoiceMetaEntry`.
- **Shared Browser Panels (`src/shell.ts`, `components/`)**: `voicePanelDir("cascaded" | "byo-edge" | "dual-brain")` and `serveVoiceAudioWorklets()` (`/api/voice/audio-worklets.js`) serving deduplicated `AudioWorklet` capture/playback pipelines (`components/lib/audio-worklets.js`).

```ts
import { serveAgent } from "umwelten";
import { createCascadedVoiceBridge } from "umwelten/voice";

let server: Awaited<ReturnType<typeof serveAgent>>;
const voice = createCascadedVoiceBridge({
  getAgent: () => server.agent,
  sttKind: "mock",
  ttsKind: "mock",
});

server = await serveAgent({
  workspaceDir: process.cwd(),
  tools: voice.tools,
  extensions: [voice.extension],
  extraApiHandler: voice.extraApiHandler,
  onUpgrade: voice.onUpgrade,
  shell: { customDir: voice.shellCustomDir },
});
```
