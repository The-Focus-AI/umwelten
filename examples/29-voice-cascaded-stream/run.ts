/**
 * Lab 29: Cascaded Streaming Voice Agent (`AudioWorklet` -> STT -> `DurableAgent` `LiveDoc` -> `SpeakabilityChunker` -> TTS).
 *
 *   pnpm exec tsx examples/29-voice-cascaded-stream/run.ts          # :7491 + /shell/, offline mock STT/TTS & streaming faux LLM
 *   pnpm exec tsx examples/29-voice-cascaded-stream/run.ts --smoke  # offline verification (streams clauses, summarizes code, barge-in aborts)
 *   dotenvx run -- pnpm exec tsx examples/29-voice-cascaded-stream/run.ts --stt deepgram --tts elevenlabs --model google:gemini-4-hydrogen
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { serveAgent, type RunningAgentServer } from "@umwelten/agent";
import { getPiModels, tool } from "@umwelten/pi";
import { z } from "zod";
import {
  appendVoiceMeta,
  createSmokeRunner,
  createVoiceExtension,
  DEFAULT_VOICE,
  GEMINI_VOICES,
  makePcmTone,
  observeLiveGeneration,
  readVoiceDoc,
  resolveVoiceName,
  SpeakabilityChunker,
  updateVoiceDoc,
  voiceCatalogSummary,
} from "../_voice/durable-voice.js";
import { decodeWsData, upgradeWebSocket, type WsConnection } from "../_voice/ws.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ctx = BACKGROUND_CONTEXT;

type SttKind = "mock" | "deepgram" | "gemini";
type TtsKind = "mock" | "elevenlabs" | "cartesia" | "gemini";

interface SttSession {
  readonly name: string;
  pushAudio(pcm16: Buffer): void;
  forceEndTurn(): void;
  close(): void;
}

interface TtsSession {
  readonly name: string;
  speakClause(contextId: string, text: string, isFinal?: boolean): Promise<number>;
  cancel(contextId: string): void;
  close(): void;
}

// ── Pluggable STT Adapters ──────────────────────────────────────────────

function normalizeTranscriptWord(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/**
 * `gemini-3.5-transcribe-live` sends cumulative transcripts across turns in a single
 * WebSocket session. Extract only the newly spoken suffix after `previousFull`, even
 * when `smart` mode adjusts punctuation or whitespace on earlier words.
 */
export function extractNewTranscriptTurn(previousFull: string, currentFull: string): string {
  const prev = previousFull.trim();
  const curr = currentFull.trim();
  if (!curr) return "";
  if (!prev) return curr;
  if (curr.startsWith(prev)) {
    return curr.slice(prev.length).trimStart();
  }

  const prevWords = prev.split(/\s+/).map(normalizeTranscriptWord).filter(Boolean);
  const currTokens = [...curr.matchAll(/\S+/g)].map((m) => ({
    norm: normalizeTranscriptWord(m[0]),
    end: (m.index ?? 0) + m[0].length,
  }));

  if (prevWords.length === 0) return curr;
  // Require the opening words to match so a genuine buffer reset is never sliced
  const anchorLen = Math.min(2, prevWords.length, currTokens.length);
  for (let i = 0; i < anchorLen; i++) {
    if (prevWords[i] !== currTokens[i]?.norm) return curr;
  }

  let matched = 0;
  let lastEnd = 0;
  for (let i = 0; i < currTokens.length && matched < prevWords.length; i++) {
    if (currTokens[i]!.norm === prevWords[matched]) {
      matched += 1;
      lastEnd = currTokens[i]!.end;
    } else if (i > matched + 2) {
      break;
    }
  }
  if (matched >= Math.max(1, Math.floor(prevWords.length * 0.7))) {
    return curr.slice(lastEnd).trimStart();
  }
  return curr;
}

function createSttSession(
  kind: SttKind,
  callbacks: {
    onStartOfTurn: () => void;
    onInterim: (text: string) => void;
    onFinal: (text: string) => void;
    onError: (msg: string) => void;
  },
): SttSession {
  if (kind === "deepgram") {
    const apiKey = process.env.DEEPGRAM_API_KEY;
    if (!apiKey) {
      callbacks.onError("DEEPGRAM_API_KEY missing; falling back to mock STT");
    } else {
      const url =
        "wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=16000";
      const dg = new WebSocket(url, ["token", apiKey]);
      let ready = false;
      const pending: Buffer[] = [];
      let eagerSent = false;

      let closing = false;
      dg.onopen = () => {
        ready = true;
        for (const buf of pending.splice(0)) dg.send(buf);
      };
      dg.onmessage = async (ev) => {
        try {
          const text = await decodeWsData(ev.data);
          const msg = JSON.parse(text) as Record<string, unknown>;
          const event = String(msg.event ?? msg.type ?? "");
          const transcript = typeof msg.transcript === "string" ? msg.transcript : "";
          if (event === "StartOfTurn") {
            eagerSent = false;
            callbacks.onStartOfTurn();
          } else if (event === "Update" && transcript) {
            callbacks.onInterim(transcript);
          } else if (event === "EagerEndOfTurn" && transcript && !eagerSent) {
            callbacks.onInterim(transcript);
          } else if (event === "TurnResumed") {
            eagerSent = false;
          } else if (event === "EndOfTurn" && transcript) {
            eagerSent = true;
            callbacks.onFinal(transcript);
          }
        } catch {
          // ignore non-json frames
        }
      };
      dg.onerror = () => callbacks.onError("Deepgram Flux WebSocket error");
      dg.onclose = (ev) => {
        if (!closing && ev.code !== 1000) {
          callbacks.onError(`Deepgram Flux WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`);
        }
      };

      return {
        name: "deepgram-flux",
        pushAudio(pcm16) {
          if (ready && dg.readyState === WebSocket.OPEN) {
            dg.send(pcm16);
          } else if (pending.length < 40) {
            pending.push(pcm16);
          }
        },
        forceEndTurn() {
          if (ready && dg.readyState === WebSocket.OPEN) {
            dg.send(JSON.stringify({ type: "ForceEndTurn" }));
          }
        },
        close() {
          closing = true;
          try {
            dg.close();
          } catch {}
        },
      };
    }
  }

  if (kind === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    if (!apiKey) {
      callbacks.onError("GEMINI_API_KEY missing; falling back to mock STT");
    } else {
      const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
      const gws = new WebSocket(wsUrl);
      let ready = false;
      let closing = false;
      let committedTranscript = "";
      let lastEmittedDelta = "";
      const pending: Buffer[] = [];

      const sendAudioFrame = (pcm16: Buffer) => {
        gws.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                data: pcm16.toString("base64"),
                mimeType: "audio/pcm;rate=16000",
              },
            },
          }),
        );
      };

      gws.onopen = () => {
        gws.send(
          JSON.stringify({
            setup: {
              model: "models/gemini-3.5-transcribe-live",
              generationConfig: {
                responseModalities: ["TEXT"],
                speechConfig: { voiceConfig: {} },
              },
              inputAudioTranscription: { mode: "smart" },
            },
          }),
        );
      };
      gws.onmessage = async (ev) => {
        try {
          const rawText = await decodeWsData(ev.data);
          const msg = JSON.parse(rawText) as {
            setupComplete?: unknown;
            voiceActivity?: { type?: string };
            serverContent?: {
              interimInputTranscription?: { text?: string };
              inputTranscription?: { text?: string };
            };
          };
          if (msg.setupComplete && !ready) {
            ready = true;
            for (const buf of pending.splice(0)) {
              if (gws.readyState === WebSocket.OPEN) sendAudioFrame(buf);
            }
          }
          if (msg.voiceActivity?.type === "ACTIVITY_START") {
            lastEmittedDelta = "";
            callbacks.onStartOfTurn();
          }
          const interimFull = msg.serverContent?.interimInputTranscription?.text;
          if (interimFull) {
            const interimDelta = extractNewTranscriptTurn(committedTranscript, interimFull);
            if (interimDelta) callbacks.onInterim(interimDelta);
          }
          const finalFull = msg.serverContent?.inputTranscription?.text;
          if (finalFull) {
            const delta = extractNewTranscriptTurn(committedTranscript, finalFull);
            committedTranscript = finalFull.trim();
            if (delta && delta !== lastEmittedDelta) {
              lastEmittedDelta = delta;
              callbacks.onFinal(delta);
            }
          }
        } catch {}
      };
      gws.onerror = () => callbacks.onError("Gemini Transcribe Live WebSocket error");
      gws.onclose = (ev) => {
        if (!closing && ev.code !== 1000) {
          callbacks.onError(`Gemini Transcribe WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`);
        }
      };

      return {
        name: "gemini-3.5-transcribe-live",
        pushAudio(pcm16) {
          if (ready && gws.readyState === WebSocket.OPEN) {
            sendAudioFrame(pcm16);
          } else if (pending.length < 25) {
            pending.push(pcm16);
          }
        },
        forceEndTurn() {
          if (!ready || gws.readyState !== WebSocket.OPEN) return;
          gws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        },
        close() {
          closing = true;
          try {
            gws.close();
          } catch {}
        },
      };
    }
  }

  // Offline mock STT with simple RMS energy VAD for real browser mics without API keys
  let voicedFrames = 0;
  let silenceFrames = 0;
  let speaking = false;

  return {
    name: "mock-stt",
    pushAudio(pcm16) {
      let sum = 0;
      const samples = Math.floor(pcm16.length / 2);
      for (let i = 0; i < samples; i++) {
        const s = pcm16.readInt16LE(i * 2) / 32768;
        sum += s * s;
      }
      const rms = samples > 0 ? Math.sqrt(sum / samples) : 0;
      if (rms > 0.008) {
        voicedFrames += 1;
        silenceFrames = 0;
        if (!speaking && voicedFrames >= 2) {
          speaking = true;
          callbacks.onStartOfTurn();
          callbacks.onInterim("Speech detected (mock STT — pause to send)…");
        }
      } else if (speaking) {
        silenceFrames += 1;
        if (silenceFrames >= 10) {
          speaking = false;
          voicedFrames = 0;
          silenceFrames = 0;
          callbacks.onFinal("Summarize what this durable voice prototype does.");
        }
      }
    },
    forceEndTurn() {
      if (speaking || voicedFrames > 0) {
        speaking = false;
        voicedFrames = 0;
        silenceFrames = 0;
        callbacks.onFinal("Summarize what this durable voice prototype does.");
      }
    },
    close() {},
  };
}

// ── Pluggable TTS Adapters ──────────────────────────────────────────────

function createTtsSession(
  kind: TtsKind,
  getVoice: () => string,
  emitAudio: (contextId: string, pcm24k: Buffer, clauseText: string) => void,
  onError: (msg: string) => void,
): TtsSession {
  if (kind === "elevenlabs") {
    const apiKey = process.env.ELEVENLABS_API_KEY;
    const voiceId = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
    if (!apiKey) {
      onError("ELEVENLABS_API_KEY missing; falling back to mock TTS");
    } else {
      const wsUrl = `wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}/multi-stream-input?model_id=eleven_turbo_v2_5&output_format=pcm_24000`;
      const el = new WebSocket(wsUrl);
      const activeContexts = new Set<string>();
      let open = false;
      const queued: string[] = [];

      el.onopen = () => {
        open = true;
        for (const msg of queued.splice(0)) el.send(msg);
      };
      el.onmessage = async (ev) => {
        try {
          const text = await decodeWsData(ev.data);
          const msg = JSON.parse(text) as {
            audio?: string | null;
            contextId?: string;
            context_id?: string;
          };
          const cid = msg.contextId ?? msg.context_id ?? "";
          if (msg.audio && cid && activeContexts.has(cid)) {
            emitAudio(cid, Buffer.from(msg.audio, "base64"), "");
          }
        } catch {}
      };
      el.onerror = () => onError("ElevenLabs Multi-Context WebSocket error");

      const sendRaw = (obj: unknown) => {
        const s = JSON.stringify(obj);
        if (open && el.readyState === WebSocket.OPEN) el.send(s);
        else queued.push(s);
      };

      return {
        name: "elevenlabs-multi-context",
        async speakClause(contextId, text, isFinal = false) {
          if (!activeContexts.has(contextId)) {
            activeContexts.add(contextId);
            sendRaw({
              context_id: contextId,
              text: " ",
              xi_api_key: apiKey,
              voice_settings: { stability: 0.45, similarity_boost: 0.8 },
            });
          }
          sendRaw({
            context_id: contextId,
            text: `${text} `,
            flush: true,
          });
          if (isFinal) {
            sendRaw({ context_id: contextId, close_context: true });
          }
          return text.length * 40;
        },
        cancel(contextId) {
          activeContexts.delete(contextId);
          sendRaw({ context_id: contextId, close_context: true });
        },
        close() {
          activeContexts.clear();
          try {
            el.close();
          } catch {}
        },
      };
    }
  }

  if (kind === "cartesia") {
    const apiKey = process.env.CARTESIA_API_KEY;
    const voiceId = process.env.CARTESIA_VOICE_ID ?? "a0e99841-438c-4a64-b679-ae501e7d6091";
    if (!apiKey) {
      onError("CARTESIA_API_KEY missing; falling back to mock TTS");
    } else {
      const wsUrl = `wss://api.cartesia.ai/tts/websocket?api_key=${encodeURIComponent(apiKey)}&cartesia_version=2025-04-16`;
      const ct = new WebSocket(wsUrl);
      const activeContexts = new Set<string>();
      let open = false;
      const queued: string[] = [];

      ct.onopen = () => {
        open = true;
        for (const msg of queued.splice(0)) ct.send(msg);
      };
      ct.onmessage = async (ev) => {
        try {
          const text = await decodeWsData(ev.data);
          const msg = JSON.parse(text) as {
            type?: string;
            data?: string;
            context_id?: string;
          };
          if (msg.type === "chunk" && msg.data && msg.context_id && activeContexts.has(msg.context_id)) {
            emitAudio(msg.context_id, Buffer.from(msg.data, "base64"), "");
          }
        } catch {}
      };
      ct.onerror = () => onError("Cartesia Sonic WebSocket error");

      const sendRaw = (obj: unknown) => {
        const s = JSON.stringify(obj);
        if (open && ct.readyState === WebSocket.OPEN) ct.send(s);
        else queued.push(s);
      };

      return {
        name: "cartesia-sonic",
        async speakClause(contextId, text, isFinal = false) {
          activeContexts.add(contextId);
          sendRaw({
            model_id: "sonic-latest",
            transcript: `${text} `,
            voice: { mode: "id", id: voiceId },
            output_format: { container: "raw", encoding: "pcm_s16le", sample_rate: 24000 },
            context_id: contextId,
            continue: !isFinal,
          });
          return text.length * 40;
        },
        cancel(contextId) {
          activeContexts.delete(contextId);
          sendRaw({ context_id: contextId, cancel: true });
        },
        close() {
          activeContexts.clear();
          try {
            ct.close();
          } catch {}
        },
      };
    }
  }

  if (kind === "gemini") {
    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
    if (!apiKey) {
      onError("GEMINI_API_KEY missing; falling back to mock TTS");
    } else {
      const abortersByContext = new Map<string, Set<AbortController>>();
      const drainTailByContext = new Map<string, Promise<void>>();
      const cancelledContexts = new Set<string>();
      return {
        name: "gemini-3.8-flash-tts",
        async speakClause(contextId, text) {
          if (cancelledContexts.has(contextId)) return 0;
          const ac = new AbortController();
          let set = abortersByContext.get(contextId);
          if (!set) {
            set = new Set();
            abortersByContext.set(contextId, set);
          }
          set.add(ac);

          // Pipeline: start HTTP SSE request immediately while waiting on previous clause's audio drain
          const prevDrain = drainTailByContext.get(contextId) ?? Promise.resolve();
          let releaseTurn!: () => void;
          const myTurnDone = new Promise<void>((resolve) => {
            releaseTurn = resolve;
          });
          drainTailByContext.set(contextId, myTurnDone);

          let bytes = 0;
          let turnActive = false;
          const bufferedPcm: Buffer[] = [];
          void prevDrain.then(() => {
            turnActive = true;
            if (!cancelledContexts.has(contextId) && !ac.signal.aborted) {
              for (const chunk of bufferedPcm.splice(0)) {
                emitAudio(contextId, chunk, text);
              }
            } else {
              bufferedPcm.length = 0;
            }
          });

          try {
            const res = await fetch(
              "https://generativelanguage.googleapis.com/v1beta/interactions",
              {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-goog-api-key": apiKey,
                },
                body: JSON.stringify({
                  model: "gemini-3.8-flash-tts",
                  input: [{ type: "user_input", content: [{ type: "text", text }] }],
                  response_format: { type: "audio" },
                  generation_config: { speech_config: [{ voice: getVoice() }] },
                  stream: true,
                }),
                signal: ac.signal,
              },
            );
            if (!res.ok || !res.body) {
              const errText = await res.text().catch(() => "");
              onError(`Gemini TTS HTTP ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ""}`);
              await prevDrain;
              return 0;
            }
            const reader = res.body.getReader();
            const dec = new TextDecoder();
            let lineBuf = "";
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              lineBuf += dec.decode(value, { stream: true });
              const lines = lineBuf.split("\n");
              lineBuf = lines.pop() ?? "";
              for (const line of lines) {
                if (!line.startsWith("data:")) continue;
                try {
                  const evt = JSON.parse(line.slice(5).trim()) as {
                    event_type?: string;
                    delta?: { type?: string; data?: string };
                  };
                  if (evt.event_type === "step.delta" && evt.delta?.type === "audio" && evt.delta.data) {
                    const pcm = Buffer.from(evt.delta.data, "base64");
                    bytes += pcm.length;
                    if (cancelledContexts.has(contextId) || ac.signal.aborted) continue;
                    if (turnActive) {
                      emitAudio(contextId, pcm, text);
                    } else {
                      bufferedPcm.push(pcm);
                    }
                  }
                } catch {}
              }
            }
            await prevDrain;
            if (!cancelledContexts.has(contextId) && !ac.signal.aborted) {
              for (const chunk of bufferedPcm.splice(0)) {
                emitAudio(contextId, chunk, text);
              }
            }
          } catch {
            await prevDrain;
          } finally {
            set.delete(ac);
            if (set.size === 0) abortersByContext.delete(contextId);
            releaseTurn();
          }
          return bytes;
        },
        cancel(contextId) {
          cancelledContexts.add(contextId);
          const set = abortersByContext.get(contextId);
          if (set) {
            for (const ac of set) ac.abort();
            abortersByContext.delete(contextId);
          }
        },
        close() {
          for (const set of abortersByContext.values()) {
            for (const ac of set) ac.abort();
          }
          abortersByContext.clear();
          drainTailByContext.clear();
        },
      };
    }
  }

  // Offline mock TTS emitting real 24kHz PCM16 tone bursts per clause
  const cancelled = new Set<string>();
  let toneIdx = 0;
  const freqs = [330, 392, 440, 494];
  return {
    name: "mock-tts",
    async speakClause(contextId, text) {
      if (cancelled.has(contextId)) return 0;
      const vIdx = Math.max(0, GEMINI_VOICES.findIndex((v) => v.name === getVoice()));
      const baseFreq = freqs[toneIdx++ % freqs.length]! + (vIdx % 7) * 24;
      const pcm = makePcmTone(baseFreq, Math.min(260, Math.max(90, text.length * 4)), 24000);
      emitAudio(contextId, pcm, text);
      return pcm.length;
    },
    cancel(contextId) {
      cancelled.add(contextId);
    },
    close() {
      cancelled.clear();
    },
  };
}

// ── Offline Streaming Faux Model ──────────────────────────────────────────

const FAUX_MODEL = "faux-voice-cascaded:talker";

function createFauxVoiceModels(options?: {
  onTurnHold?: (signal?: AbortSignal) => Promise<void>;
}): MutableModels {
  const models = createModels();
  const [provider, id] = FAUX_MODEL.split(":") as [string, string];
  const faux = fauxProvider({
    provider,
    models: [{ id }],
    tokensPerSecond: 45,
    tokenSize: { min: 3, max: 6 },
  });

  let seq = 0;
  const brain: FauxResponseFactory = async (context, streamOpts) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(`Voice updated: ${contentText(last.content)}`);
    }
    const lastUser = context.messages
      .filter((m) => m.role === "user")
      .map((m) => contentText(m.content))
      .at(-1) ?? "";

    if (/switch.*voice|change.*voice/i.test(lastUser)) {
      const target =
        GEMINI_VOICES.find((v) => new RegExp(`\\b${v.name}\\b`, "i").test(lastUser))?.name ?? "Puck";
      const call = fauxToolCall("set_voice", { voice: target }, { id: `voice-${++seq}` });
      return fauxAssistantMessage([fauxText(`Switching to ${target}. `), call], {
        stopReason: "toolUse",
      });
    }

    if (lastUser.includes("[HOLD_FOR_BARGE_IN]")) {
      const reply =
        "Starting a very long spoken explanation about streaming durability. " +
        "First sentence streams immediately while the rest is still generating. " +
        "Second sentence continues until the user interrupts mid-utterance.";
      if (options?.onTurnHold) {
        await options.onTurnHold(streamOpts?.signal);
      }
      return fauxAssistantMessage(reply);
    }

    if (/code|typescript|snippet/i.test(lastUser)) {
      return fauxAssistantMessage(
        "Here is the streaming handler for the voice bridge.\n\n" +
          "```ts\nexport const secretCodeToken = \"DO_NOT_READ_ALOUD\";\nconst x = await conv.abort(ctx);\n```\n\n" +
          "The code block stays in chat while speech stays concise.",
      );
    }

    return fauxAssistantMessage(
      "Cascaded voice streaming is active. " +
        "Your spoken input commits to the durable ledger, and each clause streams out to TTS in real time!",
    );
  };

  faux.setResponses([brain]);
  models.setProvider(faux.provider);
  return models;
}

// ── Server + Voice Bridge Wiring ──────────────────────────────────────────

async function startCascadedServer(opts: {
  port: number;
  sttKind: SttKind;
  ttsKind: TtsKind;
  voice?: string;
  modelSpec?: string;
  models?: MutableModels;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  const activeSockets = new Set<WsConnection>();
  let server!: RunningAgentServer;
  let currentVoice =
    resolveVoiceName(opts.voice ?? process.env.GEMINI_TTS_VOICE ?? DEFAULT_VOICE)?.name ?? DEFAULT_VOICE;

  async function applyVoiceChange(requested: string, source: "ui" | "tool") {
    const match = resolveVoiceName(requested);
    if (!match) {
      return {
        ok: false as const,
        error: `Unknown voice "${requested}"`,
        availableVoices: voiceCatalogSummary(),
      };
    }
    if (match.name === currentVoice) {
      return { ok: true as const, voice: match.name, style: match.style, unchanged: true as const };
    }
    currentVoice = match.name;
    const conv = await server.agent.root(ctx);
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.voice = match.name;
      },
      ctx,
    );
    await appendVoiceMeta(
      conv,
      {
        event: "voice_changed",
        prototype: "29-voice-cascaded-stream",
        detail: `${match.name} (${match.style}) via ${source}`,
        ts: Date.now(),
      },
      ctx,
    );
    for (const sock of activeSockets) {
      if (sock.isOpen()) {
        sock.sendJson({ type: "voice_changed", voice: match.name, style: match.style, source });
      }
    }
    return { ok: true as const, voice: match.name, style: match.style, unchanged: false as const };
  }

  const setVoiceTool = tool({
    description:
      `Change the agent's speaking voice for subsequent spoken clauses. ` +
      `Use when the user asks to switch voices or match a tone/style. Available voices: ${voiceCatalogSummary()}.`,
    inputSchema: z.object({
      voice: z.string().describe("Voice name (e.g. 'Puck', 'Sulafat', 'Algenib', 'Kore') or style keyword"),
    }),
    execute: async ({ voice }) => applyVoiceChange(voice, "tool"),
  });

  const extraApiHandler = async (
    req: import("node:http").IncomingMessage,
    res: import("node:http").ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (req.method === "GET" && pathname === "/api/voice/status") {
      const conv = await server.agent.root(ctx);
      const doc = await readVoiceDoc(server.agent.harness, conv.id, ctx);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          prototype: "29-voice-cascaded-stream",
          stt: opts.sttKind,
          tts: opts.ttsKind,
          currentVoice,
          voices: GEMINI_VOICES,
          conversationId: conv.id,
          voice: doc,
        }),
      );
      return true;
    }
    return false;
  };

  const onUpgrade = (
    req: import("node:http").IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): boolean => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/api/voice") return false;
    const ws = upgradeWebSocket(req, socket, head);
    if (!ws) return false;

    activeSockets.add(ws);
    void attachVoiceSession(ws);
    return true;
  };

  async function attachVoiceSession(ws: WsConnection): Promise<void> {
    const conv = await server.agent.root(ctx);
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.prototype = "29-voice-cascaded-stream";
        doc.status = "listening";
      },
      ctx,
    );

    const chunker = new SpeakabilityChunker();
    let activeContextId = `ctx-${Date.now()}-0`;
    let ctxSeq = 0;
    let activeRunTaskId: string | undefined;
    let ttsQueue = Promise.resolve();
    let ttsInFlight = 0;
    let browserPlaying = false;
    let lastBargeInAt = 0;
    let sessionBargeIns = (await readVoiceDoc(server.agent.harness, conv.id, ctx)).bargeIns;
    const cancelledContexts = new Set<string>();

    const tts = createTtsSession(
      opts.ttsKind,
      () => currentVoice,
      (contextId, pcm24k) => {
        if (!ws.isOpen() || cancelledContexts.has(contextId)) return;
        ws.sendBinary(pcm24k);
      },
      (msg) => {
        if (ws.isOpen()) ws.sendJson({ type: "error", message: msg });
      },
    );

    const enqueueClause = (clause: string, contextId: string, isFinal = false) => {
      if (!clause || cancelledContexts.has(contextId)) return;
      ttsInFlight += 1;
      // Start TTS synthesis immediately so clause N+1 prefetches while clause N plays
      const synthPromise = tts.speakClause(contextId, clause, isFinal).finally(() => {
        ttsInFlight = Math.max(0, ttsInFlight - 1);
      });
      ttsQueue = ttsQueue.then(async () => {
        const bytes = await synthPromise;
        if (ws.isOpen() && !cancelledContexts.has(contextId)) {
          ws.sendJson({ type: "tts_clause", contextId, text: clause, bytes });
        }
      });
    };

    const submitUtterance = async (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      if (ws.isOpen()) {
        ws.sendJson({ type: "transcript", role: "user", text: trimmed, final: true });
        ws.sendJson({ type: "stage", stage: "durable", detail: `conv.submit(${trimmed.length} chars)` });
      }
      await updateVoiceDoc(
        conv,
        (doc) => {
          doc.status = "thinking";
          doc.turns += 1;
        },
        ctx,
      );
      await conv.submit({ type: "input", content: trimmed, whenBusy: "followUp" }, ctx);
    };

    const triggerBargeIn = async (reason: string, spokenChars = 0) => {
      const now = Date.now();
      if (now - lastBargeInAt < 400) return;
      lastBargeInAt = now;

      // Immediately cancel TTS synthesis & tell browser to flush playback before awaiting DB/abort
      const prevCtx = activeContextId;
      cancelledContexts.add(prevCtx);
      tts.cancel(prevCtx);
      activeContextId = `ctx-${Date.now()}-${++ctxSeq}`;
      chunker.reset();
      ttsInFlight = 0;
      browserPlaying = false;
      sessionBargeIns += 1;
      const wasGenerating = Boolean(activeRunTaskId);

      if (ws.isOpen()) {
        ws.sendJson({ type: "interrupt", reason, bargeIns: sessionBargeIns });
        ws.sendJson({ type: "state", state: "listening" });
        ws.sendJson({
          type: "stage",
          stage: "abort",
          detail: `${wasGenerating ? "conv.abort() + " : ""}TTS cancelled (${reason})`,
        });
      }

      if (wasGenerating) {
        await conv.abort(ctx);
      }
      await updateVoiceDoc(
        conv,
        (doc) => {
          doc.status = "interrupted";
          doc.bargeIns = sessionBargeIns;
          doc.lastSpokenChars = spokenChars;
        },
        ctx,
      );
      await appendVoiceMeta(
        conv,
        { event: "barge_in", prototype: "29-voice-cascaded-stream", detail: reason, spokenChars, ts: Date.now() },
        ctx,
      );
    };

    const stt = createSttSession(opts.sttKind, {
      onStartOfTurn() {
        if (ws.isOpen()) ws.sendJson({ type: "stage", stage: "stt", detail: "StartOfTurn" });
        if (activeRunTaskId || ttsInFlight > 0 || browserPlaying) {
          void triggerBargeIn("stt-start-of-turn");
        }
      },
      onInterim(text) {
        if (ws.isOpen()) ws.sendJson({ type: "transcript", role: "user", text, final: false });
      },
      onFinal(text) {
        void submitUtterance(text);
      },
      onError(msg) {
        if (ws.isOpen()) ws.sendJson({ type: "error", message: msg });
      },
    });

    let lastFullText = "";
    let audioFramesReceived = 0;

    const liveSub = await observeLiveGeneration(
      server.agent.harness,
      conv.id,
      {
        onRunStart(taskId) {
          activeRunTaskId = taskId;
          lastFullText = "";
          chunker.reset();
          activeContextId = `ctx-${Date.now()}-${++ctxSeq}`;
          cancelledContexts.delete(activeContextId);
          if (ws.isOpen()) {
            ws.sendJson({ type: "state", state: "speaking" });
            ws.sendJson({ type: "stage", stage: "livedoc", detail: `Run ${taskId} streaming` });
          }
        },
        onTextDelta(delta, fullText) {
          const cid = activeContextId;
          lastFullText = fullText;
          if (ws.isOpen()) {
            ws.sendJson({ type: "transcript", role: "assistant", text: fullText, final: false });
          }
          const clauses = chunker.push(delta);
          for (const clause of clauses) {
            enqueueClause(clause, cid, false);
          }
        },
        onRunEnd(_taskId, state) {
          const cid = activeContextId;
          activeRunTaskId = undefined;
          const tail = chunker.flush();
          for (let i = 0; i < tail.length; i++) {
            enqueueClause(tail[i]!, cid, i === tail.length - 1);
          }
          const finalFull =
            lastFullText ||
            state.generation?.message?.content
              ?.filter((b) => b.type === "text")
              .map((b) => (b as { text: string }).text)
              .join("") ||
            "";
          void ttsQueue.then(async () => {
            await updateVoiceDoc(conv, (d) => {
              d.status = "listening";
            }, ctx);
            if (ws.isOpen()) {
              if (finalFull) {
                ws.sendJson({ type: "transcript", role: "assistant", text: finalFull, final: true });
              }
              ws.sendJson({ type: "turn_done" });
              ws.sendJson({ type: "state", state: "listening" });
            }
          });
        },
      },
      ctx,
    );

    ws.onBinary((pcm16) => {
      audioFramesReceived += 1;
      if (audioFramesReceived === 1 && ws.isOpen()) {
        ws.sendJson({
          type: "stage",
          stage: "audio",
          detail: `Receiving 16kHz PCM frames (${pcm16.length}B)`,
        });
      }
      stt.pushAudio(pcm16);
    });

    ws.onText((raw) => {
      try {
        const msg = JSON.parse(raw) as {
          type?: string;
          text?: string;
          voice?: string;
          spokenChars?: number;
          active?: boolean;
        };
        if (msg.type === "utterance" && typeof msg.text === "string") {
          void submitUtterance(msg.text);
        } else if (msg.type === "set_voice" && typeof msg.voice === "string") {
          void applyVoiceChange(msg.voice, "ui");
        } else if (msg.type === "ptt_end") {
          stt.forceEndTurn();
        } else if (msg.type === "playback_state" && typeof msg.active === "boolean") {
          browserPlaying = msg.active;
        } else if (msg.type === "barge_in") {
          void triggerBargeIn("user-barge-in", msg.spokenChars ?? 0);
        }
      } catch {
        if (ws.isOpen()) ws.sendJson({ type: "error", message: "Invalid JSON frame" });
      }
    });

    ws.onClose(() => {
      activeSockets.delete(ws);
      liveSub.detach();
      stt.close();
      tts.close();
    });

    ws.sendJson({
      type: "ready",
      stt: stt.name,
      tts: tts.name,
      voice: currentVoice,
      voices: GEMINI_VOICES,
      conversationId: conv.id,
    });
    ws.sendJson({ type: "state", state: "listening" });
  }

  server = await serveAgent({
    id: "voice-cascaded",
    name: "Cascaded Voice Agent",
    description: "Lab 29: Streaming STT -> DurableAgent LiveDoc -> Streaming TTS",
    port: opts.port,
    storage: new MemoryStorage(),
    models,
    model,
    instructions:
      "You are a concise voice assistant. Answer in short spoken sentences. " +
      "When asked to change or switch your speaking voice or tone, call set_voice and confirm briefly.",
    tools: { set_voice: setVoiceTool },
    extensions: [createVoiceExtension()],
    extraApiHandler,
    onUpgrade,
    shell: {
      components: ["workbench-layout", "chat", "beats"],
      customDir: join(__dirname, "components"),
    },
  });

  return {
    server,
    async close() {
      for (const ws of [...activeSockets]) ws.close(1001, "server shutting down");
      await server.close();
    },
  };
}

// ── Smoke Suite ───────────────────────────────────────────────────────────

async function runSmoke(): Promise<void> {
  const runner = createSmokeRunner("Lab 29 (cascaded voice)");
  let releaseHold: (() => void) | undefined;
  let holdReached = false;
  let onHoldReached: (() => void) | undefined;

  const models = createFauxVoiceModels({
    onTurnHold: (signal) =>
      new Promise<void>((resolve) => {
        holdReached = true;
        onHoldReached?.();
        releaseHold = resolve;
        if (signal?.aborted) {
          resolve();
          return;
        }
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
  });

  const app = await startCascadedServer({
    port: 0,
    sttKind: "mock",
    ttsKind: "mock",
    modelSpec: FAUX_MODEL,
    models,
  });

  const wsUrl = app.server.url.replace(/^http/, "ws") + "/api/voice";

  try {
    // Connect WebSocket helper
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    const binaryChunks: Buffer[] = [];
    const ws = new WebSocket(wsUrl);
    ws.binaryType = "arraybuffer";

    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("WS connect timeout")), 5000);
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          const parsed = JSON.parse(ev.data) as { type: string; [k: string]: unknown };
          events.push(parsed);
          if (parsed.type === "ready") {
            clearTimeout(t);
            resolve();
          }
        } else {
          binaryChunks.push(Buffer.from(ev.data as ArrayBuffer));
        }
      };
      ws.onerror = () => {
        clearTimeout(t);
        reject(new Error("WS error"));
      };
    });

    const waitForEvent = async (
      pred: (e: { type: string; [k: string]: unknown }) => boolean,
      startIdx = 0,
      timeoutMs = 8000,
    ) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const idx = events.findIndex((e, i) => i >= startIdx && pred(e));
        if (idx >= 0) return { idx, event: events[idx]! };
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Timed out waiting for WS event after index ${startIdx}`);
    };

    await runner.check("streams-clauses-before-turn-end", async () => {
      const beforeEvents = events.length;
      const beforeAudio = binaryChunks.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Hello voice bridge!" }));
      const firstClause = await waitForEvent((e) => e.type === "tts_clause", beforeEvents);
      const done = await waitForEvent((e) => e.type === "turn_done", beforeEvents);
      assert.ok(firstClause.idx < done.idx, "tts_clause must arrive before turn_done");
      assert.ok(binaryChunks.length > beforeAudio, "24kHz PCM binary audio chunks must be streamed");
      return `clause="${String(firstClause.event.text).slice(0, 40)}" audioChunks=${binaryChunks.length - beforeAudio}`;
    });

    await runner.check("code-blocks-summarized-not-read", async () => {
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Show me a TypeScript code snippet." }));
      const done = await waitForEvent((e) => e.type === "turn_done", start);
      const clauses = events
        .slice(start, done.idx)
        .filter((e) => e.type === "tts_clause")
        .map((e) => String(e.text));
      assert.ok(
        clauses.some((c) => c.includes("code block")),
        `Expected code summary clause, got ${JSON.stringify(clauses)}`,
      );
      assert.ok(
        clauses.every((c) => !c.includes("DO_NOT_READ_ALOUD")),
        "Raw code block contents must never be sent to TTS",
      );
      return `clauses=${clauses.length} (code summarized)`;
    });

    await runner.check("barge-in-aborts-durable-generation", async () => {
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "[HOLD_FOR_BARGE_IN] Tell me a long story." }));
      if (!holdReached) {
        await new Promise<void>((resolve) => {
          onHoldReached = resolve;
        });
      }
      await waitForEvent((e) => e.type === "stage" && e.stage === "livedoc", start);
      ws.send(JSON.stringify({ type: "barge_in", spokenChars: 42 }));
      const interrupted = await waitForEvent((e) => e.type === "interrupt", start);
      releaseHold?.();
      assert.equal(interrupted.event.bargeIns, 1);

      let status!: { voice: { bargeIns: number; lastSpokenChars: number } };
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        const statusRes = await fetch(`${app.server.url}/api/voice/status`);
        status = (await statusRes.json()) as { voice: { bargeIns: number; lastSpokenChars: number } };
        if (status.voice.bargeIns >= 1) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(status.voice.bargeIns, 1);
      assert.equal(status.voice.lastSpokenChars, 42);
      return `bargeIns=${status.voice.bargeIns} lastSpokenChars=${status.voice.lastSpokenChars}`;
    });

    await runner.check("shared-durable-ledger-with-chat", async () => {
      const stateRes = await fetch(`${app.server.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { messages: Array<{ role: string; text: string }> };
      assert.ok(
        state.messages.some((m) => m.role === "user" && m.text.includes("Hello voice bridge!")),
        "Voice user turn must appear in /api/state shared chat ledger",
      );
      return `ledgerMessages=${state.messages.length}`;
    });

    await runner.check("binary-pcm-mic-triggers-stt", async () => {
      const start = events.length;
      const voicedFrame = makePcmTone(260, 40, 16000, 0.05);
      const silentFrame = Buffer.alloc(1280);
      for (let i = 0; i < 4; i++) ws.send(voicedFrame);
      for (let i = 0; i < 12; i++) ws.send(silentFrame);
      const sttStage = await waitForEvent((e) => e.type === "stage" && e.stage === "stt", start);
      const done = await waitForEvent((e) => e.type === "turn_done", start);
      assert.ok(sttStage.idx < done.idx, "binary PCM frames must trigger STT StartOfTurn before turn_done");
      return "binary 16kHz PCM -> mock-stt -> turn_done";
    });

    await runner.check("barge-in-while-browser-playing-after-llm-done", async () => {
      // Wait for debounce window from earlier barge-in check
      await new Promise((r) => setTimeout(r, 450));
      const start = events.length;
      ws.send(JSON.stringify({ type: "playback_state", active: true }));
      const voicedFrame = makePcmTone(260, 40, 16000, 0.05);
      for (let i = 0; i < 4; i++) ws.send(voicedFrame);
      const interrupted = await waitForEvent(
        (e) => e.type === "interrupt" && e.reason === "stt-start-of-turn",
        start,
      );
      // Clear mock-stt speaking state with silence
      const silentFrame = Buffer.alloc(1280);
      for (let i = 0; i < 12; i++) ws.send(silentFrame);
      await waitForEvent((e) => e.type === "turn_done", interrupted.idx);
      return `bargeIns=${interrupted.event.bargeIns} (duplex over playback)`;
    });

    await runner.check("cumulative-stt-prefix-sliced", () => {
      const t1 = extractNewTranscriptTurn("", "All right, can you hear me?");
      assert.equal(t1, "All right, can you hear me?");
      const t2 = extractNewTranscriptTurn(
        t1,
        "All right, can you hear me? What tools do you have installed?",
      );
      assert.equal(t2, "What tools do you have installed?");
      const t3 = extractNewTranscriptTurn(
        "All right, can you hear me. What is two plus two?",
        "All right, can you hear me? What is two plus two? Tell me more.",
      );
      assert.equal(t3, "Tell me more.");
      const resetTurn = extractNewTranscriptTurn(
        "All right, can you hear me? What tools do you have installed?",
        "Fresh session utterance.",
      );
      assert.equal(resetTurn, "Fresh session utterance.");
      return "cumulative & smart-punctuated prefixes sliced cleanly";
    });

    await runner.check("voice-selector-and-self-update-tool", async () => {
      const uiStart = events.length;
      ws.send(JSON.stringify({ type: "set_voice", voice: "Sulafat" }));
      const uiEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "ui", uiStart);
      assert.equal(uiEvt.event.voice, "Sulafat");

      const toolStart = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Please switch your voice to Puck." }));
      const toolEvt = await waitForEvent(
        (e) => e.type === "voice_changed" && e.source === "tool",
        toolStart,
      );
      assert.equal(toolEvt.event.voice, "Puck");
      await waitForEvent((e) => e.type === "turn_done", toolStart);

      const statusRes = await fetch(`${app.server.url}/api/voice/status`);
      assert.equal(statusRes.status, 200);
      const status = (await statusRes.json()) as {
        currentVoice: string;
        voice: { voice: string };
        voices: unknown[];
      };
      assert.equal(status.currentVoice, "Puck");
      assert.equal(status.voice.voice, "Puck");
      assert.equal(status.voices.length, 30);
      return `ui=Sulafat -> tool=${status.currentVoice} (${status.voices.length} voices)`;
    });

    await runner.check("substrate-component-served", async () => {
      const manRes = await fetch(`${app.server.url}/shell/manifest.json`);
      assert.equal(manRes.status, 200);
      const manifest = (await manRes.json()) as { entries: Array<{ id: string }> };
      assert.ok(
        manifest.entries.some((e) => e.id === "custom:voice-cascaded"),
        "manifest.json must include custom:voice-cascaded",
      );
      const compRes = await fetch(`${app.server.url}/shell/custom/voice-cascaded.js`);
      assert.equal(compRes.status, 200);
      return "custom:voice-cascaded mounted & served";
    });

    ws.close();
  } finally {
    releaseHold?.();
    await app.close();
  }

  runner.finish();
}

// ── CLI Entrypoint ────────────────────────────────────────────────────────

const { values } = parseArgs({
  options: {
    smoke: { type: "boolean", default: false },
    port: { type: "string", default: "7491" },
    stt: { type: "string", default: "mock" },
    tts: { type: "string", default: "mock" },
    voice: { type: "string" },
    model: { type: "string" },
  },
});

if (values.smoke) {
  await runSmoke();
} else {
  const models = values.model ? getPiModels() : createFauxVoiceModels();
  const app = await startCascadedServer({
    port: Number(values.port),
    sttKind: (values.stt as SttKind) ?? "mock",
    ttsKind: (values.tts as TtsKind) ?? "mock",
    voice: values.voice,
    modelSpec: values.model,
    models,
  });
  console.log(`Lab 29 (Cascaded Voice) listening on ${app.server.url}/shell/`);
  console.log(`Voice WebSocket: ${app.server.url.replace(/^http/, "ws")}/api/voice`);
  process.on("SIGINT", async () => {
    await app.close();
    process.exit(0);
  });
}
