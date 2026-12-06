import { makePcmTone } from "./chunker.js";
import { GEMINI_VOICES } from "./doc.js";
import { decodeWsData } from "./ws.js";

export type TtsKind = "mock" | "elevenlabs" | "cartesia" | "gemini";

export interface TtsSession {
  readonly name: string;
  speakClause(contextId: string, text: string, isFinal?: boolean): Promise<number>;
  cancel(contextId: string): void;
  close(): void;
}

/**
 * Create a streaming TTS adapter (ElevenLabs Multi-Context WS, Cartesia Sonic,
 * Gemini 3.8 Flash TTS, or offline 24kHz PCM16 tone mock). Falls back to mock if
 * the requested vendor API key is absent.
 */
export function createTtsSession(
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
    const voiceId =
      process.env.CARTESIA_VOICE_ID ?? "a0e99841-438c-4a64-b679-ae501e7d6091";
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
          if (
            msg.type === "chunk" &&
            msg.data &&
            msg.context_id &&
            activeContexts.has(msg.context_id)
          ) {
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
            output_format: {
              container: "raw",
              encoding: "pcm_s16le",
              sample_rate: 24000,
            },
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
    const apiKey =
      process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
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
          const prevDrain =
            drainTailByContext.get(contextId) ?? Promise.resolve();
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
                  input: [
                    { type: "user_input", content: [{ type: "text", text }] },
                  ],
                  response_format: { type: "audio" },
                  generation_config: {
                    speech_config: [{ voice: getVoice() }],
                  },
                  stream: true,
                }),
                signal: ac.signal,
              },
            );
            if (!res.ok || !res.body) {
              const errText = await res.text().catch(() => "");
              onError(
                `Gemini TTS HTTP ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ""}`,
              );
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
                  if (
                    evt.event_type === "step.delta" &&
                    evt.delta?.type === "audio" &&
                    evt.delta.data
                  ) {
                    const pcm = Buffer.from(evt.delta.data, "base64");
                    bytes += pcm.length;
                    if (cancelledContexts.has(contextId) || ac.signal.aborted) {
                      continue;
                    }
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
      const vIdx = Math.max(
        0,
        GEMINI_VOICES.findIndex((v) => v.name === getVoice()),
      );
      const baseFreq = freqs[toneIdx++ % freqs.length]! + (vIdx % 7) * 24;
      const pcm = makePcmTone(
        baseFreq,
        Math.min(260, Math.max(90, text.length * 4)),
        24000,
      );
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
