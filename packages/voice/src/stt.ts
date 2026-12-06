import { extractNewTranscriptTurn } from "./chunker.js";
import { decodeWsData } from "./ws.js";

export type SttKind = "mock" | "deepgram" | "gemini";

export interface SttSession {
  readonly name: string;
  pushAudio(pcm16: Buffer): void;
  forceEndTurn(): void;
  close(): void;
}

export interface SttCallbacks {
  onStartOfTurn: () => void;
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (msg: string) => void;
}

/**
 * Create a streaming STT adapter (Deepgram Flux `/v2/listen`, Gemini 3.5
 * Transcribe Live, or offline RMS energy VAD mock). Falls back to mock if the
 * requested vendor API key is absent.
 */
export function createSttSession(
  kind: SttKind,
  callbacks: SttCallbacks,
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
          const transcript =
            typeof msg.transcript === "string" ? msg.transcript : "";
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
          callbacks.onError(
            `Deepgram Flux WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`,
          );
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
    const apiKey =
      process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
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
            const interimDelta = extractNewTranscriptTurn(
              committedTranscript,
              interimFull,
            );
            if (interimDelta) callbacks.onInterim(interimDelta);
          }
          const finalFull = msg.serverContent?.inputTranscription?.text;
          if (finalFull) {
            const delta = extractNewTranscriptTurn(
              committedTranscript,
              finalFull,
            );
            committedTranscript = finalFull.trim();
            if (delta && delta !== lastEmittedDelta) {
              lastEmittedDelta = delta;
              callbacks.onFinal(delta);
            }
          }
        } catch {}
      };
      gws.onerror = () =>
        callbacks.onError("Gemini Transcribe Live WebSocket error");
      gws.onclose = (ev) => {
        if (!closing && ev.code !== 1000) {
          callbacks.onError(
            `Gemini Transcribe WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`,
          );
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
