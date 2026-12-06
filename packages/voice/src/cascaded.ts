import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { LiveDoc, type Extension } from "@earendil-works/pi-durable";
import {
  extractModelMessageText,
  hasRunningTool,
  observeLiveGeneration,
  type DurableAgent,
} from "@umwelten/agent";
import { handleVoiceBargeIn } from "./barge-in.js";
import { SpeakabilityChunker } from "./chunker.js";
import {
  createVoiceController,
  createVoiceExtension,
  GEMINI_VOICES,
  readVoiceDoc,
  updateVoiceDoc,
  type VoiceController,
} from "./doc.js";
import { serveVoiceAudioWorklets, voicePanelDir } from "./shell.js";
import { createSttSession, type SttKind } from "./stt.js";
import { createTtsSession, type TtsKind } from "./tts.js";
import { createWsUpgradeHandler, type WsConnection } from "./ws.js";

export interface CascadedVoiceBridgeOptions {
  getAgent: () => DurableAgent;
  sttKind?: SttKind;
  ttsKind?: TtsKind;
  initialVoice?: string;
  prototype?: string;
  wsPath?: string;
  statusPath?: string;
  ctx?: Context;
}

export interface CascadedVoiceBridge {
  extension: Extension;
  tools: { set_voice: VoiceController["tool"] };
  extraApiHandler: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ) => Promise<boolean>;
  onUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean;
  shellCustomDir: string;
  voiceController: VoiceController;
  close: () => void;
}

/**
 * Create a cascaded streaming voice bridge (`AudioWorklet` -> STT -> `DurableAgent`
 * `LiveDoc` -> `SpeakabilityChunker` -> Multi-Context TTS) ready to mount on
 * `serveAgent({ extensions, tools, extraApiHandler, onUpgrade, shell })`.
 */
export function createCascadedVoiceBridge(
  options: CascadedVoiceBridgeOptions,
): CascadedVoiceBridge {
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;
  const sttKind = options.sttKind ?? "mock";
  const ttsKind = options.ttsKind ?? "mock";
  const prototype = options.prototype ?? "voice-cascaded-stream";
  const wsPath = options.wsPath ?? "/api/voice";
  const statusPath = options.statusPath ?? "/api/voice/status";
  const activeSockets = new Set<WsConnection>();

  const voiceController = createVoiceController({
    getAgent: options.getAgent,
    prototype,
    initialVoice: options.initialVoice,
    ctx,
    onVoiceChanged({ voice, style, source }) {
      for (const sock of activeSockets) {
        if (sock.isOpen()) {
          sock.sendJson({ type: "voice_changed", voice, style, source });
        }
      }
    },
  });

  async function attachVoiceSession(ws: WsConnection): Promise<void> {
    const agent = options.getAgent();
    const conv = await agent.root(ctx);
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.prototype = prototype;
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
    const cancelledContexts = new Set<string>();

    const tts = createTtsSession(
      ttsKind,
      () => voiceController.getVoice(),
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
      // Start TTS synthesis immediately so clause N+1 prefetches while clause N plays.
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
        ws.sendJson({
          type: "stage",
          stage: "durable",
          detail: `conv.submit(${trimmed.length} chars)`,
        });
      }
      await updateVoiceDoc(
        conv,
        (doc) => {
          doc.status = "thinking";
          doc.turns += 1;
        },
        ctx,
      );
      const live = await agent.harness
        .snapshot(LiveDoc, conv.id, ctx)
        .catch(() => undefined);
      const whenBusy = hasRunningTool(live) ? "steer" : "followUp";
      await conv.submit({ type: "input", content: trimmed, whenBusy }, ctx);
    };

    const triggerBargeIn = async (
      reason: string,
      spokenChars = 0,
      interruptingText?: string,
    ) => {
      const now = Date.now();
      if (now - lastBargeInAt < 400) return;
      lastBargeInAt = now;

      // Immediately cancel TTS synthesis so playback stops even before DB/abort completes.
      const prevCtx = activeContextId;
      cancelledContexts.add(prevCtx);
      tts.cancel(prevCtx);
      activeContextId = `ctx-${Date.now()}-${++ctxSeq}`;
      chunker.reset();
      ttsInFlight = 0;
      browserPlaying = false;
      const wasGenerating = Boolean(activeRunTaskId);

      const res = await handleVoiceBargeIn({
        harness: agent.harness,
        conv,
        prototype,
        emittedChars: spokenChars,
        interruptingText,
        reason,
        ctx,
      });

      if (ws.isOpen()) {
        ws.sendJson({
          type: "interrupt",
          reason,
          bargeIns: res.bargeIns,
          aborted: res.aborted,
          action: res.action,
          ...(res.aborted ? {} : { toolPreserved: true }),
        });
        ws.sendJson({
          type: "state",
          state: res.aborted ? "listening" : "thinking",
        });
        ws.sendJson({
          type: "stage",
          stage: res.aborted ? "abort" : "barge-in",
          detail: res.aborted
            ? `${wasGenerating ? "conv.abort() + " : ""}TTS cancelled (${reason})`
            : `Tool running — preserved durable ToolTask (${reason})`,
        });
      }
    };

    const stt = createSttSession(sttKind, {
      onStartOfTurn() {
        if (ws.isOpen()) ws.sendJson({ type: "stage", stage: "stt", detail: "StartOfTurn" });
        if (activeRunTaskId || ttsInFlight > 0 || browserPlaying) {
          void triggerBargeIn("stt-start-of-turn");
        }
      },
      onInterim(text) {
        if (ws.isOpen()) {
          ws.sendJson({ type: "transcript", role: "user", text, final: false });
        }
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
      agent.harness,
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
            ws.sendJson({
              type: "stage",
              stage: "livedoc",
              detail: `Run ${taskId} streaming`,
            });
          }
        },
        onTextDelta(delta, fullText) {
          const cid = activeContextId;
          lastFullText = fullText;
          if (ws.isOpen()) {
            ws.sendJson({
              type: "transcript",
              role: "assistant",
              text: fullText,
              final: false,
            });
          }
          for (const clause of chunker.push(delta)) {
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
            extractModelMessageText(state.generation?.message?.content);
          void ttsQueue.then(async () => {
            await updateVoiceDoc(
              conv,
              (d) => {
                d.status = "listening";
              },
              ctx,
            );
            if (ws.isOpen()) {
              if (finalFull) {
                ws.sendJson({
                  type: "transcript",
                  role: "assistant",
                  text: finalFull,
                  final: true,
                });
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
          interruptingText?: string;
          active?: boolean;
        };
        if (msg.type === "utterance" && typeof msg.text === "string") {
          void submitUtterance(msg.text);
        } else if (msg.type === "set_voice" && typeof msg.voice === "string") {
          void voiceController.setVoice(msg.voice, "ui", false);
        } else if (msg.type === "ptt_end") {
          stt.forceEndTurn();
        } else if (msg.type === "playback_state" && typeof msg.active === "boolean") {
          browserPlaying = msg.active;
        } else if (msg.type === "barge_in") {
          void triggerBargeIn(
            "user-barge-in",
            msg.spokenChars ?? 0,
            typeof msg.interruptingText === "string" ? msg.interruptingText : undefined,
          );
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
      voice: voiceController.getVoice(),
      voices: GEMINI_VOICES,
      conversationId: conv.id,
    });
    ws.sendJson({ type: "state", state: "listening" });
  }

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (await serveVoiceAudioWorklets(req, res, pathname)) {
      return true;
    }
    if (req.method === "GET" && pathname === statusPath) {
      const agent = options.getAgent();
      const conv = await agent.root(ctx);
      const doc = await readVoiceDoc(agent.harness, conv.id, ctx);
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(
        JSON.stringify({
          prototype,
          stt: sttKind,
          tts: ttsKind,
          currentVoice: voiceController.getVoice(),
          voices: GEMINI_VOICES,
          conversationId: conv.id,
          voice: doc,
        }),
      );
      return true;
    }
    return false;
  };

  const onUpgrade = createWsUpgradeHandler(wsPath, (ws) => {
    activeSockets.add(ws);
    void attachVoiceSession(ws);
  });

  return {
    extension: createVoiceExtension(),
    tools: { set_voice: voiceController.tool },
    extraApiHandler,
    onUpgrade,
    shellCustomDir: voicePanelDir("cascaded"),
    voiceController,
    close() {
      for (const ws of [...activeSockets]) {
        ws.close(1001, "server shutting down");
      }
      activeSockets.clear();
    },
  };
}
