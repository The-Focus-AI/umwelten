# Streaming Voice Interaction & Conversational Input for Durable Agents

**Date:** 2026-12-03  
**Scope:** `@umwelten/agent` (`DurableAgent`, `serveAgent`), `@umwelten/substrate` (Umwelten Workbench Shell), `@earendil-works/pi-ai` (`1.7.0`), and `@earendil-works/pi-durable` (`1.7.0`)

---

## Executive Summary

Adding real-time, streaming conversational voice to `umwelten` splits cleanly into four answers:

1. **Can we use Pi (`@earendil-works/pi-ai` and `@earendil-works/pi-durable`)?**
   - **Not for audio I/O, STT/TTS, or Realtime WebSockets.** Auditing the installed `@earendil-works/pi-ai@1.7.0` package confirms it has **zero** audio modalities, audio content blocks, TTS/STT endpoints, or Realtime/Live API support (`MODEL_INPUT_MODALITIES` is strictly `["text", "image"]`).
   - **Yes for the durable agent brain, ledger, and streaming orchestration.** `@earendil-works/pi-durable@1.7.0` already provides `100ms` in-memory streaming delta updates via `LiveDoc` (`PROGRESS_COMMIT`), `Harness.observeConversation()` / `Session.observeDoc()`, true `AbortSignal`-backed turn interruption via `Conversation.abort()`, zero-copy forks, and parked tool approvals (`McpSkillApprovalSignal`).
2. **What options exist for streaming voice input and conversational output?**
   - **Client/Browser Audio Input:** `AudioWorklet` + 16 kHz PCM16 over WebSocket (`wss://.../api/voice`) with browser `getUserMedia` AEC/NS/AGC + optional client/server VAD; vs. **WebRTC** (UDP/Opus + hardware-grade AEC + packet loss concealment); vs. **Web Speech API** (fallback only).
   - **Cascaded Streaming Pipelines (STT → Durable LLM → TTS):** Deepgram Flux (`wss://api.deepgram.com/v2/listen`, native turn-taking events) or Nova-3, Gemini 3.5 Transcribe Live (`gemini-3.5-transcribe-live`), or local STT (Moonshine, Nemotron Streaming, `faster-whisper`) feeding `DurableAgent`, streamed out via Cartesia Sonic (`wss://api.cartesia.ai/tts/websocket`, sub-90 ms TTFA, `context_id` continuations), ElevenLabs Turbo/Conversational WS, or local Kokoro / Kyutai Pocket TTS.
   - **Native Speech-to-Speech (S2S) Realtime APIs:** Gemini Live API (`gemini-3.8-live` / `gemini-3.8-live-extended-thinking`), OpenAI Realtime API (`gpt-realtime-2.1` / `gpt-realtime-2.1-mini`), xAI Grok Voice Agent API, Amazon Nova 2 Sonic, and open-weight Moshi / Sesame CSM.
   - **Voice Orchestration Frameworks:** **LiveKit Agents** (`@livekit/agents` in TypeScript/Node.js or Python, WebRTC SFU + semantic `TurnDetector` + SIP) vs. **Pipecat** (Python-first transport-agnostic frame pipeline).
3. **Recommended Architecture for Umwelten:**
   - **Start with Pattern 1 (Cascaded Streaming Voice Bridge):** Use `serveAgent`'s existing `onUpgrade` WebSocket hook (`/api/voice`) + a zero-dependency plain-ESM `voice.js` Shell panel (`AudioWorklet` PCM16 capture + playback ring buffer). Stream `pi-durable`'s `LiveDoc` deltas through a speakability chunker into Cartesia Sonic (or ElevenLabs), and handle barge-in via `Conversation.abort()`. Voice turns commit as normal `UserEntry` / `AssistantEntry` records in `agent.sqlite`, keeping Beat Lens, forks, A2A, MCP skills, and Mycel tracing intact.
   - **Upgrade to Pattern 2 (Dual-Brain: Live S2S Front-End + `DurableAgent` Back-End)** when sub-300 ms prosodic backchanneling is required: run `gemini-3.8-live` (or `gpt-realtime-2.1-mini`) as the acoustic front-end with `NON_BLOCKING` tool calls delegating durable work to `DurableAgent`.
   - **Adopt LiveKit Agents (`@livekit/agents`)** only if multi-user WebRTC rooms (`The-Focus-AI/habitats`) or SIP phone trunks become a core requirement.

---

## Part 1 — Primary-Source Audit of Pi & Umwelten

### 1.1 `@earendil-works/pi-ai` (`1.7.0`) Audit

Direct inspection of `node_modules/@earendil-works/pi-ai/dist/` shows no voice or audio streaming primitives:

- **Model Types (`node_modules/@earendil-works/pi-ai/dist/types.d.ts:20-25,716-724`):** `ModelTypeMap` defines only `chat`, `image`, and `classifier`.
  - `KnownApi` (`:20`): `"openai-completions" | "mistral-conversations" | "openai-responses" | "azure-openai-responses" | "openai-codex-responses" | "anthropic-messages" | "bedrock-converse-stream" | "google-generative-ai" | "google-vertex" | "pi-messages"`.
  - `Models` (`dist/models.d.ts:144-207`) exposes only `stream`, `complete`, `streamSimple`, `completeSimple`, `streamDeferred`, `fetchDeferred`, `cancelDeferred`, `generateImages`, and `classify`.
- **Modalities (`dist/providers/model-schema.d.ts:4,9,83`):** `MODEL_INPUT_MODALITIES = readonly ["text", "image"]` (`ModelInputModality = "image" | "text"`). There is no `"audio"` modality.
- **Message & Content Blocks (`dist/types.d.ts:266-298,390-463`):**
  - `UserMessage.content`: `string | (TextContent | ImageContent)[]` (`:390-394`).
  - `AssistantMessage.content`: `(TextContent | ThinkingContent | ToolCall)[]` (`:395-426`).
  - `ToolResultMessage.content`: `(TextContent | ImageContent)[]` (`:447-462`).
  - `AssistantMessageEvent` (`:610-663`) emits only `start`, `text_{start,delta,end}`, `thinking_{start,delta,end}`, `toolcall_{start,delta,end}`, `done`, and `error`.
- **WebSocket Transport (`dist/types.d.ts:38`, `dist/api/openai-codex-responses.d.ts:12-30`, `dist/api/openai-codex-responses.js:194-259`):** `Transport = "sse" | "websocket" | "websocket-cached" | "auto"` is used exclusively for OpenAI's JSON Responses API continuations (with SSE fallback)—it is **not** OpenAI Realtime or Gemini Live.
- **Upstream SDKs (`node_modules/@earendil-works/pi-ai/package.json:81-93`):** Although `pi-ai` depends on `@google/genai@3.6.1` and `openai@7.59.0` (which upstream include Gemini Live and OpenAI Realtime/Audio), `pi-ai` neither exposes nor wraps any of their audio/Live/Realtime endpoints.

**Conclusion on `pi-ai`:** Per `CLAUDE.md` ("Umwelten builds strictly what is not built into Pi"), we should **not** fork or re-implement chat LLM wrappers, and instead build voice I/O (STT, TTS, or S2S front-end adapters) outside `pi-ai`'s text/image turn loop.

### 1.2 `@earendil-works/pi-durable` (`1.7.0`) Audit

While `pi-durable` has no audio types, its runtime architecture provides the exact primitives needed for streaming conversational voice:

| Primitive | Source Location | Voice Relevance |
| :--- | :--- | :--- |
| **`LiveDoc` & `PROGRESS_COMMIT`** | `dist/harness/generation.js:544-612`, `dist/harness/agent.js:17-21`, `dist/harness/live.d.ts:189`, `dist/types.d.ts:1076-1090` | `GenerationTask.streamResponse()` commits incremental `PartialChanges` to `pi.live.generation.message` every `100ms` (`partialIntervalMs`). `PROGRESS_COMMIT` (`{ kind: "deferred" }`) is **adopted immediately in RAM** for live observers while coalescing SQLite writes every `1000ms` (`persistWithinMs`). |
| **Live Subscriptions** | `dist/harness/types.d.ts:910-916,969-974`, `dist/types.d.ts:1035-1067,1118-1123` | `Harness.observeConversation(id, observer, ctx)` and `Session.observeDoc(LiveDoc, convId, ...)` fire synchronously when commits (including `PROGRESS_COMMIT`) are adopted in memory—ideal for pushing text deltas to TTS without polling. |
| **Tool Execution Visibility** | `dist/harness/live.d.ts:9-48,162-168` | `LiveDoc` also tracks `pi.live.tools[]` and `pi.live.nestedTools[]` (`outputIntervalMs = 100ms`), enabling spoken status cues or UI earcons during long tool runs. |
| **True Mid-Turn Interruption (`abort`)** | `dist/harness/types.d.ts:900-903`, `dist/harness/generation.d.ts:100-103`, `dist/harness/inbox.d.ts:51-57` | **Critical subtlety:** Submitting `{ whenBusy: "steer" }` queues in `pi.inbox` until a `postTools` or `afterRun` boundary—it does **not** interrupt an active `streamSimple()` generation. True mid-utterance barge-in requires `Conversation.abort(ctx)`, which aborts the invocation's `AbortSignal` and runs `convertPartial()` to durably commit partial text as an aborted `AssistantEntry`. |
| **Durable Docs, Entries & Signals** | `dist/index.d.ts:2-26`, `dist/types.d.ts:446-461`, `dist/harness/tool.d.ts:9-83` | `defineDoc` / `defineEntry` (`data?: JsonValue` with optional `model?: Message[]`) store voice session state, resumption handles, and audio metadata without altering `pi-ai` `Message` types. `ToolTask.beforeTool` can park on `SignalKey` (`McpSkillApprovalSignal` pattern) for spoken confirmation. |

### 1.3 `@umwelten/agent` & `@umwelten/substrate` Readiness and Gaps

- **Ready today:**
  - `serveAgent` (`packages/agent/src/runtime/server.ts:170-181,1561-1607`) exposes `extraApiHandler` (checked before `/api/*` 404) and `onUpgrade` (HTTP `upgrade` dispatcher for WebSockets, destroying unhandled sockets per `docs/specs/orchestration/agent-runtime.md`).
  - `ws` (`^8.23.0`) is already in `packages/umwelten/package.json:64`.
  - `workbench-layout.js` (`packages/substrate/shell/components/workbench-layout.js:214-217,367-369,440-442`) intentionally parks inactive panels in a hidden `.umw-wb-parking` container instead of unmounting them, preserving active WebSocket connections across tab switches (`D-58`).
  - `terminal.js` (`packages/substrate/shell/components/terminal.js:73-75,182-264`) establishes the exact zero-dependency plain-ESM pattern for Shell panels connecting to `ws(s)://.../api/*` relative to `shell:base`.
- **Current gaps:**
  - `serveAgent` has **no** SSE (`text/event-stream`) or WebSocket live-delta stream yet (`packages/substrate/shell/components/chat.js:473-498` polls `GET /api/state` every `1200ms`).
  - `transcript()` (`packages/agent/src/runtime/server.ts:1107-1140`) reads only committed `conv.entries()`, ignoring `pi.live` partial text/tools.
  - `POST /api/chat` (`server.ts:1301`) hardcodes `whenBusy: "followUp"`, and there is no `/api/chat/abort` endpoint.

---

## Part 2 — Landscape of Streaming Voice Input & Conversational Options

### 2.1 Client / Browser Audio Input Options

| Transport / Capture | How It Works | Latency & Audio Quality | Fit for Umwelten (`@umwelten/substrate` + `serveAgent`) |
| :--- | :--- | :--- | :--- |
| **`AudioWorklet` + Raw PCM16 over WebSocket** | `getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, sampleRate: 16000, channelCount: 1 } })` → `AudioWorkletProcessor` converts `Float32Array` quanta to `Int16Array` (16 kHz mono PCM) → binary/JSON frames over `wss://.../api/voice`. Optional client-side VAD (`@ricky0123/vad-web` / Silero ONNX in Web Worker) or server-side VAD. | Low overhead; TCP (`wss://`) is ordered and reliable, but vulnerable to head-of-line stalling on lossy cellular networks. Browser AEC works well on laptops/headphones; speakerphone echo requires careful client/server gating. | **Best initial fit.** Zero external media servers (no TURN/SFU), zero npm runtime deps in Shell (`voice.js`), reuses `serveAgent`'s `onUpgrade` on the existing single `7460` port and works behind Caddy/Gaia WS tunnels. |
| **WebRTC (`RTCPeerConnection`)** | Browser establishes UDP media tracks (Opus, jitter buffer, packet loss concealment) + SCTP DataChannel for JSON transcripts/events. Connects either directly to a vendor WebRTC endpoint (e.g., OpenAI Realtime GA) or via an SFU (LiveKit). | Best-in-class network resilience and hardware-grade Acoustic Echo Cancellation (AEC) even on unmuted speakers. | **Best for scale / multi-party / mobile.** Adds ICE/STUN/TURN/SFU complexity if terminated on your own backend; ideal later for `The-Focus-AI/habitats` multi-user rooms. |
| **Browser Web Speech API (`SpeechRecognition` / `speechSynthesis`)** | Built-in browser speech recognition and synthesis. | Variable latency; inconsistent browser support (Chrome sends audio to Google servers; Safari/Firefox differ); weak turn-taking/barge-in control. | **Fallback / prototype only.** Not reliable enough as a primary conversational interface. |

### 2.2 Streaming Speech-to-Text (STT) Options (Input Layer)

| Provider / Model | Endpoint / Mode | Turn-Taking / VAD | Streaming Latency | Pricing / Cost | Notes for Umwelten |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Deepgram Flux** | `wss://api.deepgram.com/v2/listen` (Conversational Speech Recognition) | Native turn-taking state machine emitting `StartOfTurn`, `Update`, `EagerEndOfTurn`, `TurnResumed`, `EndOfTurn`; supports `eot_threshold`, `eager_eot_threshold`, and manual `{"type":"ForceEndTurn"}`. | Sub-200 ms updates; `EagerEndOfTurn` enables speculative LLM start | ~$0.0065/min (EN), ~$0.0078/min (multilingual), billed per second | **Top cascaded STT pick** because `EagerEndOfTurn` + `TurnResumed` solves the hardest problem in conversational voice (pauses vs. finished turns). |
| **Deepgram Nova-3** | `wss://api.deepgram.com/v1/listen` | Endpointing / utterance-end timers or external VAD | Sub-200 ms time-to-first-transcript | ~$0.0048/min (mono), ~$0.0058/min (multi) | Best if using custom/client Silero VAD and needing keyterm/vocabulary boosting. |
| **Gemini 3.5 Transcribe Live** (`gemini-3.5-transcribe-live`) | Live API WebSocket via `@google/genai` (`responseModalities: ['text']`) | Interim + final hypotheses (`interimInputTranscription` / `inputTranscription`), `smart` (cleans fillers/self-corrections) & `verbatim` modes, Hybrid VAD (`audioStreamEnd: true`) | Low-latency streaming | ~$0.009/min blended ($3.50/1M audio tokens in + $21/1M text tokens out) | **Zero new vendor key** if `GEMINI_API_KEY` is already configured; `smart` mode is especially clean for feeding a text `DurableAgent`. |
| **Local / Open-Weight STT** (Moonshine, NVIDIA Nemotron Streaming, `faster-whisper`) | Local WebSocket/gRPC worker (Python or ONNX) | External Silero VAD + chunking (vanilla Whisper uses 30s blocks so needs `faster-whisper` or Nemotron cache-aware streaming; Moonshine runs on CPU under MIT) | ~100–300 ms depending on hardware | Hardware-only (GPU/CPU) | Fits local-first / air-gapped `habitats-mycel` supplier posture when cloud STT keys cannot be used. |

### 2.3 Streaming Text-to-Speech (TTS) Options (Output Layer)

| Provider / Model | Streaming Protocol | Time-to-First-Audio (TTFA) | Prosody & Interruption | Pricing / Limits |
| :--- | :--- | :--- | :--- | :--- |
| **Cartesia Sonic** (`sonic-3.6` / `sonic-latest`) | `wss://api.cartesia.ai/tts/websocket` (PCM/Opus) | **Sub-90 ms** | `context_id` + `continue: true/false` continuations preserve prosody across incremental LLM token chunks; `max_buffer_delay_ms` manages token buffering; cancel by `context_id` on barge-in. | Tiered plans (Free, Pro, Startup, Scale) governed by concurrent WS limits |
| **ElevenLabs** (`Eleven v4 Turbo` / `Eleven v3 Conversational`) | WebSocket streaming (up to 44.1 kHz PCM) | ~75–100 ms optimal (~280 ms p90 production) | Industry-leading expressiveness and voice cloning; supports incremental text input streaming and WS close/flush on interrupt. | Character-tiered API ($6–$990/mo; down to ~$0.05/min at volume); ElevenAgents ~$0.08–$0.16/min |
| **Local / Open-Weight TTS** (**Kokoro TTS**, **Kyutai TTS 1.6B & Pocket TTS**) | Local Python/ONNX server | Fast local streaming (Kokoro is ~82M params; Kyutai Pocket TTS runs on CPU via delayed stream modeling) | Kyutai TTS streams audio before the full text response finishes. | Hardware-only |

### 2.4 Native Speech-to-Speech (S2S) Realtime Models

| Platform / Model | Transports | Audio Format | Tool Calling & Long Tasks | Session Lifecycle & Pricing |
| :--- | :--- | :--- | :--- | :--- |
| **Gemini Live API** (`gemini-3.8-live`, `gemini-3.8-live-extended-thinking`) | WebSocket (`@google/genai` >= `2.3.0`, or raw `BidiGenerateContent`); WebRTC via partners (LiveKit, Pipecat) | Input: 16 kHz PCM16 mono (`audio/pcm;rate=16000`); Output: 24 kHz PCM16 mono; optional `input_audio_transcription` & `output_audio_transcription` | `behavior: "NON_BLOCKING"` async function calling; `gemini-3.8-live-extended-thinking` speaks natural conversational fillers while tracking `interaction_status` (`IN_PROGRESS` \| `IDLE`); `sendClientContent` injects turns mid-stream | ~10 min WS lifetime bridged via `sessionResumption` handles (valid 2 hr); 15 min audio-only without compression; 128k in / 64k out; ephemeral tokens for clients. Paid: ~$0.005/min audio in + ~$0.018/min audio out (~$0.023/min). |
| **OpenAI Realtime API** (`gpt-realtime-2.1`, `gpt-realtime-2.1-mini`, GA) | **WebRTC** (unified POST SDP + config + SCTP DataChannel, ephemeral client secret), **WebSocket** (`wss://api.openai.com/v1/live/sessions`), and **SIP** (TLS + SRTP) | PCM16 (24 kHz) over WS; Opus/PCMU/PCMA over WebRTC/SIP | Built-in server VAD, turn detection, function calling, and MCP integration | `gpt-realtime-2.1-mini`: $10/1M audio in ($0.30 cached), $20/1M audio out (~$0.02–$0.05/min). `gpt-realtime-2.1`: $32/1M audio in, $64/1M audio out (~$0.07–$0.11+/min). |
| **xAI Grok Voice Agent API** (`grok-voice-latest` / `grok-voice-think-fast-2.0`) | WebSocket & WebRTC | Native S2S audio | Custom tool calling + MCP support + built-in web/X search | ~$0.08/min unified voice stream pricing |
| **Amazon Nova 2 Sonic** | Bidirectional HTTP/2 / Bedrock stream + Amazon Connect | Native S2S audio | Asynchronous tool calling, adjustable pause/turn sensitivity | AWS Bedrock / Connect enterprise billing |
| **Open-Weight S2S** (**Kyutai Moshi**, **Sesame CSM**, vs. **Kyutai Unmute**) | Local WebSocket / WebRTC | Full-duplex native waveforms (Moshi/CSM) | Moshi & CSM struggle with complex multi-step coding/MCP tool use; **Kyutai Unmute** wraps any OpenAI-compatible text LLM with streaming STT + Kyutai TTS (~450 ms round-trip) | Open-weight / self-hosted |

### 2.5 Voice Orchestration Frameworks (LiveKit Agents vs. Pipecat)

- **LiveKit Agents (`@livekit/agents`):**
  - **Mental model:** WebRTC Selective Forwarding Unit (SFU) rooms where the agent joins as a programmable participant (`AgentServer` → `AgentSession`).
  - **Language fit:** First-class **Node.js / TypeScript** (`@livekit/agents`) alongside Python.
  - **Strengths:** Multimodal semantic+acoustic `TurnDetector` (prevents cutting off mid-thought pauses), adaptive interruption handling (`resumeFalseInterruption`), native SIP telephony, multi-party rooms, and unified support for both STT→LLM→TTS pipelines and `RealtimeModel`s.
  - **Tradeoff:** Introduces a `livekit-server` SFU dependency, which is unnecessary overhead for a single-user local `umwelten agent up` workbench (`:7460`), though ideal for `The-Focus-AI/habitats` multi-user rooms.
- **Pipecat (by Daily):**
  - **Mental model:** Transport-agnostic conveyor belt of typed **Frames** (audio, text, system interrupt frames) flowing through modular **Frame Processors**.
  - **Language fit:** **Python-first** (JS/Swift/Kotlin are client SDKs only).
  - **Tradeoff:** Powerful pipeline abstractions (`Pipecat Flows`), but integrating a Python runtime inside a Node `22.19+` TypeScript workspace violates Umwelten's single-process `DurableAgent` / `serveAgent` model unless run as a managed external `app` subprocess.

---

## Part 3 — Voice as a First-Class Durable Agent Concept

### Core Architectural Principle

> **Voice is an ephemeral acoustic projection of a durable conversation—never a separate brain or a second source of truth.**

WebSockets drop, browser tabs sleep, Gemini Live connections reset every ~10 minutes, and `serveAgent` or `AgentHost` processes restart or evict idle Harnesses from RAM. Therefore:
1. **`agent.sqlite` remains the canonical ledger.** Every spoken user turn and spoken assistant response becomes a standard `UserEntry` / `AssistantEntry` on the active `ConversationId`, so **Chat (`chat.js`), Beat Lens (`beats.js`), zero-copy `fork()`, `Explorations`, `PromotionRouter`, `ui://` views, MCP Skills, and A2A** work seamlessly across typed and spoken turns.
2. **Voice-specific state lives in a `pi-durable` `VoiceSessionDoc` (`defineDoc`)**, never only in RAM.

### Two Complementary Patterns

```mermaid
flowchart LR
    subgraph Browser["Umwelten Shell (voice.js)"]
        Mic["getUserMedia + AudioWorklet (16 kHz PCM16)"]
        Spk["AudioWorklet Playback Ring Buffer (24 kHz)"]
        Mic -->|"WS binary/JSON frames"| WS
        WS -->|"PCM audio + interrupt + transcripts"| Spk
    end

    subgraph Server["serveAgent (:7460) — onUpgrade /api/voice"]
        WS["Voice WebSocket Bridge"]
        STT["Streaming STT (Deepgram Flux / Gemini Transcribe)"]
        TTS["Streaming TTS (Cartesia Sonic / ElevenLabs)"]
        Chunker["Speakability & Clause Chunker"]
        S2S["Optional S2S Front-End (gemini-3.8-live)"]
    end

    subgraph Durable["DurableAgent (pi-durable + agent.sqlite)"]
        Conv["Conversation (admit / abort / entries)"]
        Live["LiveDoc (pi.live 100ms deltas)"]
        Tools["ToolTask + CodingTools + MCP Skills"]
        VDoc["VoiceSessionDoc (state + resumption handle)"]
    end

    WS -->|"Pattern 1: Cascaded"| STT
    STT -->|"Final transcript → conv.submit()"| Conv
    Conv --> Live
    Live -->|"Harness.observeDoc()"| Chunker
    Chunker -->|"context_id + continue: true"| TTS
    TTS --> WS
    WS -->|"Barge-in → conv.abort()"| Conv

    WS -.->|"Pattern 2: Dual-Brain"| S2S
    S2S -.->|"NON_BLOCKING tool call"| Conv
    Conv -.->|"Tool result / sendClientContent"| S2S
    S2S -.->|"Transcripts + handle"| VDoc
    Conv <--> Tools
    Conv <--> VDoc
```

#### Pattern 1: Cascaded Durable Voice Bridge (Recommended Default)
Best for coding agents, MCP tools, `ui://` views, Beat Lens, and zero-surprise tool execution using any `pi-ai` model (including local Mycel/vLLM/Ollama models).
- **Inbound:** Browser captures 16 kHz PCM16 via `AudioWorklet`, streams to `wss://.../api/voice`, which pipes audio to Deepgram Flux (or `gemini-3.5-transcribe-live`).
- **Commit:** On `EndOfTurn` (or `EagerEndOfTurn` with speculative cancel on `TurnResumed`), the bridge submits `{ type: "input", content: transcript, whenBusy: "followUp" }` to the active `Conversation`—or triggers barge-in first if the agent is currently speaking.
- **Outbound:** The bridge subscribes via `agent.harness.observeDoc(LiveDoc, conv.id, ...)` to `pi.live.generation.message` (`100ms` in-memory `PROGRESS_COMMIT`s). A **speakability filter** buffers clauses (splitting on sentence/clause punctuation, stripping/summarizing fenced code blocks, file diffs, and Markdown tables into concise speech like *"I updated server.ts—check the workspace tab"*), and pushes chunks over a persistent Cartesia Sonic WebSocket (`context_id` + `continue: true`, ending with `continue: false` on `GenerationTask` completion).

#### Pattern 2: Dual-Brain (Live S2S Front-End + `DurableAgent` Async Back-End)
Best when natural acoustic presence, sub-300 ms latency, emotion detection, and conversational fillers matter more than verbatim model control.
- **Front-End (`gemini-3.8-live` or `gemini-3.8-live-extended-thinking`):** Handles full-duplex audio, VAD, backchanneling, and instant answers.
- **Async Delegation:** Exposes `NON_BLOCKING` tools to the Live session (`delegate_to_durable_agent`, `check_agent_status`, `interrupt_durable_agent`, `approve_pending_skill`) backed by `DurableAgent`. While `DurableAgent` runs multi-step `CodingTools` or MCP tools, the Live model speaks natural fillers and updates the user asynchronously when `DurableAgent` finishes (`sendToolResponse` / `sendClientContent`).
- **Ledger Sync:** Every `inputTranscription`, `outputTranscription`, and `sessionResumptionUpdate.newHandle` is persisted into `agent.sqlite` (`VoiceSessionDoc` + mirrored conversation entries) so a dropped ~10-minute Live WebSocket or `AgentHost` eviction resumes seamlessly.

### Mapping Voice Mechanics onto `pi-durable` Primitives

1. **Shared Transcript & Voice Metadata (`VoiceSessionDoc` + `VoiceTurnMetaEntry`):**
   - Keep `UserEntry` and `AssistantEntry` clean text so all existing `umwelten` tools (Beats, `PromotionRouter`, `Explorations`, `EvalSuite`) work without changes.
   - Define `VoiceSessionDoc = defineDoc({ kind: "umwelten.voice", version: 1, scope: "conversation", fork: "initial", ... })` storing:
     - `mode`: `"off" | "listening" | "thinking" | "speaking" | "interrupted"`
     - `activeInputMode`: `"vad" | "ptt"` (push-to-talk vs hands-free)
     - `resumptionHandle?: string` (for Gemini Live 2-hour resumption)
     - `lastSpokenOffsetByEntry?: Record<number, number>` (tracks how many characters of an `AssistantEntry` actually played out of the user's speakers before barge-in)
   - Optionally define `VoiceTurnMetaEntry = defineEntry({ kind: "umwelten.voice-meta", ... })` with `model: undefined` (display/audit only, excluded from LLM prompt replay) to record STT latency, TTFA, voice/provider used, and optional audio clip URIs.

2. **Barge-In & Honest Truncation Protocol (`Conversation.abort`):**
   Because `whenBusy: "steer"` waits for a `postTools` boundary instead of cancelling an active `streamSimple()` call, true mid-speech interruption requires an explicit 4-step sequence:
   1. **Stop local playback immediately (`<10 ms`):** Server (or client-side VAD on `StartOfTurn`) sends `{ type: "interrupt" }` to `voice.js`, which clears its `AudioWorklet` ring buffer.
   2. **Cancel TTS synthesis:** Send a cancel frame for the active `context_id` on the Cartesia/ElevenLabs WebSocket so no queued audio frames keep arriving.
   3. **Abort the durable generation:** Call `await conv.abort(ctx)`. `pi-durable` aborts the active `AbortSignal` and `GenerationTask`'s `abort()` handler invokes `convertPartial()` to commit whatever tokens were generated so far as an aborted `AssistantEntry`.
   4. **Preserve honest spoken context:** `voice.js` reports back `{ type: "playback_stopped", entryId, spokenChars }`. If the user interrupted halfway through a generated paragraph, prepend a compact system/context annotation (or `VoiceSessionDoc` note) on the next submission—e.g. `[Interrupted after speaking: "..."]`—so the LLM knows what the user actually heard vs. what was only generated silently.

3. **Long-Running Tools & Parked MCP Skill Approvals:**
   - Observe `LiveDoc.tools[]` (`pi.live.tools`). When a tool runs longer than ~1.5 s (e.g., `bash` running tests), emit a `{ type: "status", tool: call.name, state: "running" }` UI/earcon cue in `voice.js` rather than blocking the audio loop.
   - When `ToolTask.beforeTool` parks on `McpSkillApprovalSignal` (`packages/agent/src/durable/mcp-skills.ts:241-306`), notify the voice bridge to speak *"Agent wants to load MCP skill X—say approve or deny, or click in chat"* and resolve via `answerMcpSkillApproval()` from either voice intent or UI click.

4. **Security, Zero-Key & `AgentHost` Compatibility:**
   - **Zero-Key Posture (`docs/specs/orchestration/durable-habitats.md`):** Never ship raw Deepgram, Cartesia, ElevenLabs, or Gemini API keys to the browser. Terminate STT/TTS/Live WebSockets inside `serveAgent` (or pass through `habitats-auth-proxy`), and if using direct browser-to-Gemini/OpenAI WebRTC later, mint short-lived **ephemeral tokens** server-side.
   - **Host-Agnostic Storage:** `VoiceSessionDoc` uses `pi-durable`'s generic `Storage` (`openNodeSqliteStorage`, `MemoryStorage`, Postgres)—never SQLite-specific APIs or Cloudflare Workers bindings.
   - **`AgentHost` Eviction Safety:** Hold a lightweight ref/activity touch on `AgentHost.get(id)` while `/api/voice` has an open WebSocket so `evictIdle()` does not close the `Harness` mid-call; once the socket closes, normal `idleEvictMs` eviction resumes.

---

## Part 4 — Phased Build Recipe for Umwelten

### Phase 0 — Prerequisite: Live Delta Stream & Abort in `serveAgent`

Before adding audio, expose `pi-durable`'s existing live state over HTTP so **both** `chat.js` and voice share the same real-time backbone:
1. In `packages/agent/src/runtime/server.ts`:
   - Add `GET /api/events?conversationId=<id>` as a Server-Sent Events (`text/event-stream`) endpoint backed by `agent.harness.observeConversation(conv.id, observer, ctx)` (and/or `observeDoc(LiveDoc, ...)`), emitting `live_delta`, `tool_progress`, `entry_committed`, and `idle` events.
   - Add `POST /api/chat/abort` calling `await conv.abort(ctx)` and returning `{ ok: true, conversationId: conv.id }`.
   - Extend `POST /api/chat` to accept optional `whenBusy: "followUp" | "steer"` (default `"followUp"`).

### Phase 1 — Prompt-First Lab Prototype (`examples/29-voice-durable-agent/`)

Validate end-to-end latency, speakability chunking, and barge-in as a standalone lab conforming to `docs/specs/interfaces/labs.md` (`README.md`, `PROMPT.md`, `FINDINGS.md`, offline `--smoke` test):
1. **Transport & Wire Protocol (`ws(s)://127.0.0.1:7460/api/voice`):**
   - Wire `serveAgent({ onUpgrade, extraApiHandler, shell: { customDir } })` using `ws` (`WebSocketServer({ noServer: true })`).
   - Binary frames:
     - Client → Server: raw `Int16Array` 16 kHz mono PCM chunks.
     - Server → Client: raw `Int16Array` 24 kHz mono PCM TTS chunks.
   - JSON text control frames:
     - Client → Server: `{ type: "config", conversationId, mode: "vad" | "ptt" }`, `{ type: "ptt_start" | "ptt_end" }`, `{ type: "barge_in" }`, `{ type: "playback_ack", playedSamples }`.
     - Server → Client: `{ type: "state", state: "listening" | "thinking" | "speaking" }`, `{ type: "transcript", role: "user" | "assistant", text, final: boolean }`, `{ type: "interrupt" }`, `{ type: "error", message }`.
2. **Voice Bridge (`CascadedVoiceBridge`):**
   - Plug-in interfaces: `StreamingSttAdapter` (implement `DeepgramFluxStt` + `GeminiTranscribeStt` + `MockSttAdapter` for `--smoke`) and `StreamingTtsAdapter` (implement `CartesiaSonicTts` + `MockTtsAdapter` for `--smoke`).
   - Clause chunker + Markdown/code speakability filter reading `LiveDoc` deltas via `harness.observeDoc(LiveDoc, ...)`.
   - `--smoke` mode drives `DurableAgent` with `fauxProvider` (`@earendil-works/pi-ai`) + `MemoryStorage` + mock WS client asserting: (a) streamed TTS chunk emission before `GenerationTask` finishes, and (b) mid-turn `barge_in` triggers `conv.abort()` and commits partial `AssistantEntry` to `agent.sqlite`.
3. **Zero-Dependency Shell Panel (`voice.js`):**
   - Plain ESM `ComponentSpec` injecting `[serviceKey("shell:region"), serviceKey("shell:base")]`, registering `data-component="voice"` (kept alive in `.umw-wb-parking` when switching tabs).
   - Uses an inline `Blob` URL `AudioWorkletProcessor` for capture (downsampling `AudioContext.sampleRate` → 16 kHz PCM16) and a second `AudioWorkletProcessor` ring buffer for gapless 24 kHz playback with instant `port.postMessage({ type: "flush" })` on `{ type: "interrupt" }`.
   - UI controls: Mic toggle, Push-to-Talk button / Spacebar hold, VAD vs. PTT selector, live interim transcript strip, audio level meter, and Interrupt button.

### Phase 2 — Promote into `@umwelten/agent` & `@umwelten/substrate`

1. Move `VoiceSessionDoc`, `createVoiceExtension()`, `SpeakabilityFilter`, and `VoiceBridge` interfaces into `packages/agent/src/voice/` (or a dedicated `@umwelten/voice` workspace package depending on `@umwelten/agent`), with adapter drivers for Deepgram Flux, Gemini Transcribe Live, and Cartesia Sonic.
2. Add optional `voice` config to `AgentManifestSchema` (`packages/agent/src/runtime/manifest.ts`) and `serveAgent` (`packages/agent/src/runtime/server.ts`), keeping it off unless enabled or configured in `agent.json`.
3. Promote `voice.js` into `packages/substrate/shell/components/voice.js` and register it in `DEFAULT_SHELL_COMPONENTS` when voice is enabled.
4. Update `docs/specs/orchestration/agent-runtime.md`, `docs/specs/foundation/substrate-composition.md`, and `docs/decisions.jsonl`, then verify:
   ```bash
   pnpm run specs:check
   pnpm typecheck
   pnpm test:run
   ```

### Phase 3 — Optional Dual-Brain S2S Adapter (`gemini-3.8-live`)

1. Implement `GeminiLiveVoiceBridge` using `@google/genai` (`ai.live.connect({ model: "gemini-3.8-live", ... })` or `gemini-3.8-live-extended-thinking`).
2. Configure `responseModalities: ["audio"]`, `inputAudioTranscription`, `outputAudioTranscription`, `sessionResumption: { handle }` (stored in `VoiceSessionDoc`), and `NON_BLOCKING` tool declarations delegating to `DurableAgent`.
3. Mirror `inputTranscription` and `outputTranscription` into `agent.sqlite` entries so Beat Lens, `Explorations`, and text `chat.js` remain synchronized with the live voice conversation.

### Phase 4 — Optional WebRTC / Multi-Party Transport (`@livekit/agents`)

When `The-Focus-AI/habitats` requires multi-user voice rooms, mobile WebRTC resilience, or SIP phone numbers, attach a `@livekit/agents` worker (`Node.js / TypeScript`) that wraps the exact same `DurableAgent` conversation (`submit` / `observeDoc(LiveDoc)` / `abort`) as its `LLM` backend while delegating WebRTC SFU routing, hardware AEC, and semantic `TurnDetector` to LiveKit.

---

## Part 5 — Primary Sources & References

### Local Codebase & Specs Audited
- `node_modules/@earendil-works/pi-ai/dist/types.d.ts` (`:20-38,266-298,390-463,610-663,716-724`) — `KnownApi`, `Transport`, `UserMessage`, `AssistantMessageEvent`, `ModelTypeMap`
- `node_modules/@earendil-works/pi-ai/dist/models.d.ts` (`:144-207`) & `dist/providers/model-schema.d.ts` (`:4,9,83`) — `Models` methods & `MODEL_INPUT_MODALITIES`
- `node_modules/@earendil-works/pi-ai/dist/api/openai-codex-responses.js` (`:194-259`) — JSON Responses API WebSocket transport
- `node_modules/@earendil-works/pi-durable/dist/harness/generation.js` (`:544-612`), `generation.d.ts` (`:8-103`), `agent.js` (`:17-21`) — `LiveDoc` streaming (`100ms` partial interval), `convertPartial()`
- `node_modules/@earendil-works/pi-durable/dist/harness/live.d.ts` (`:9-48,162-189`), `inbox.d.ts` (`:6-58`), `types.d.ts` (`:32-117,851-981`), `dist/types.d.ts` (`:330-359,446-461,1035-1242`) — `PROGRESS_COMMIT`, `InboxDoc`, `Conversation.abort()`, `Harness.observeConversation()`, `Session.observeDoc()`
- `packages/agent/src/durable/durable-agent.ts` (`:120-851`), `extensions.ts` (`:54-581`), `mcp-skills.ts` (`:48-52,158-320`) — `DurableAgent`, `AgentHost`, `McpSkillApprovalSignal`
- `packages/agent/src/runtime/server.ts` (`:83-91,170-181,1107-1140,1246-1607`) — `serveAgent`, `/api/chat`, `extraApiHandler`, `onUpgrade`
- `packages/substrate/shell/components/workbench-layout.js` (`:69-78,214-217,592-637`), `chat.js` (`:473-611`), `terminal.js` (`:73-75,182-264`) — `.umw-wb-parking` WebSocket preservation, polling, WS panel pattern
- `docs/specs/orchestration/durable-habitats.md`, `docs/specs/orchestration/agent-runtime.md`, `docs/specs/foundation/substrate-composition.md`, `docs/decisions.jsonl` (`D-46`, `D-57`, `D-58`)

### External Official Documentation & SDK References
- **Gemini Live API & Live Transcribe:** Gemini API Docs (`gemini-api-guides/live-api/session-management.md`, `live-api/ephemeral-tokens.md`, `models/gemini-3.8-live.md`, `pricing.md`) and Google AI Studio docs (`https://aistudio.google.com/docs/live-api.md`, `thinking.md`, `live-transcribe.md`)
- **OpenAI Realtime API (GA):** OpenAI Platform Documentation (`https://platform.openai.com/docs/guides/realtime`, WebRTC, WebSockets, and SIP endpoints; `gpt-realtime-2.1` / `gpt-realtime-2.1-mini`)
- **Deepgram Flux & Nova-3:** Deepgram Developer Docs (`https://developers.deepgram.com/docs/flux` — `wss://api.deepgram.com/v2/listen`, `StartOfTurn`, `EagerEndOfTurn`, `TurnResumed`, `EndOfTurn`, `ForceEndTurn`)
- **Cartesia Sonic:** Cartesia Documentation (`https://docs.cartesia.ai` — `wss://api.cartesia.ai/tts/websocket`, `context_id`, `continue`, `max_buffer_delay_ms`)
- **LiveKit Agents (Node.js/TypeScript):** LiveKit Docs (`https://docs.livekit.io/agents/` — `@livekit/agents`, `AgentServer`, `AgentSession`, `TurnDetector`)
- **Pipecat & Kyutai Moshi / Unmute:** Pipecat (`https://docs.pipecat.ai/`), Kyutai (`https://kyutai.org/`)
