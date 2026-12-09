import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import WsClient from "ws";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Extension } from "@earendil-works/pi-durable";
import { observeLiveGeneration, type DurableAgent } from "@umwelten/agent";
import { handleVoiceBargeIn } from "./barge-in.js";
import { makePcmTone } from "./chunker.js";
import {
  appendMirroredAssistantTurn,
  appendMirroredUserTurn,
  appendVoiceMeta,
  createVoiceController,
  createVoiceExtension,
  GEMINI_VOICES,
  loadRecentLiveTurns,
  readVoiceDoc,
  resolveVoiceName,
  updateVoiceDoc,
  voiceCatalogSummary,
  type LiveContextTurn,
  type VoiceController,
} from "./doc.js";
import { serveVoiceAudioWorklets, voicePanelDir } from "./shell.js";
import { createWsUpgradeHandler, decodeWsData, type WsConnection } from "./ws.js";

export interface LiveFunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type LiveToolScheduling = "SILENT" | "WHEN_IDLE" | "INTERRUPT";

export type LiveAuthCredential = {
  kind: "apiKey" | "ephemeralToken";
  token: string;
};

export interface LiveTalkerSession {
  readonly mode: "mock" | "live";
  readonly authKindUsed?: "apiKey" | "ephemeralToken";
  readonly resumptionHandleUsed: string;
  readonly systemInstructionUsed?: string;
  sendAudio(pcm16: Buffer): void;
  sendText(text: string, opts?: { greeting?: boolean }): void;
  sendClientContent(turns: LiveContextTurn[], turnComplete?: boolean): void;
  sendToolResponse(
    callId: string,
    name: string,
    result: unknown,
    scheduling?: LiveToolScheduling,
  ): void;
  interrupt(): void;
  simulateGoAway?(): void;
  close(): void;
}

export interface LiveTalkerCallbacks {
  onReady: () => void;
  onAudio: (pcm24k: Buffer) => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string, isFiller?: boolean) => void;
  onToolCall: (calls: LiveFunctionCall[]) => void;
  onInterrupted: () => void;
  onTurnComplete: () => void;
  onResumptionHandle: (handle: string) => void;
  onGoAway: (reason: string) => void;
  onError: (message: string) => void;
}

function liveToolDeclarations() {
  return [
    {
      name: "delegate_to_durable_agent",
      description:
        "Delegate a multi-step engineering task, background research lookup, or tool workflow to the background DurableAgent.",
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          task: {
            type: "STRING",
            description: "Clear task description for the DurableAgent",
          },
          background: {
            type: "BOOLEAN",
            description:
              "Set true for quiet background research/lookup that should NOT interrupt speech; set false only when the user is explicitly waiting for an immediate spoken answer.",
          },
        },
        required: ["task"],
      },
    },
    {
      name: "abort_durable_agent",
      description: "Stop the currently running background DurableAgent task.",
      behavior: "NON_BLOCKING",
      parameters: { type: "OBJECT", properties: {} },
    },
    {
      name: "set_voice",
      description: `Change your own speaking voice immediately. Available voices: ${voiceCatalogSummary()}.`,
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          voice: {
            type: "STRING",
            description:
              "Target voice name, e.g. 'Puck', 'Sulafat', 'Algenib', 'Kore'",
          },
        },
        required: ["voice"],
      },
    },
  ];
}

function defaultTalkerSystemInstruction(voiceName: string): string {
  return (
    "You are a fast, friendly voice front-end paired with a background DurableAgent. " +
    `Your current speaking voice is ${voiceName}. ` +
    "Answer quick chitchat directly, call delegate_to_durable_agent (NON_BLOCKING) for checks or multi-step work while speaking short status fillers, " +
    "and only call set_voice (NON_BLOCKING) when the user asks to switch to a DIFFERENT voice — never call set_voice for your current voice."
  );
}

/**
 * Connect a real Gemini 3.8 Live (`BidiGenerateContent` / `BidiGenerateContentConstrained`)
 * WebSocket Fast Talker paired with `NON_BLOCKING` declarations for delegating durable work.
 */
export function createGeminiLiveTalker(
  auth: string | LiveAuthCredential,
  resumptionHandle: string,
  voiceName: string,
  cb: LiveTalkerCallbacks,
  systemInstruction?: string,
): LiveTalkerSession {
  const cred: LiveAuthCredential =
    typeof auth === "string" ? { kind: "apiKey", token: auth } : auth;
  const wsUrl =
    cred.kind === "ephemeralToken"
      ? `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${encodeURIComponent(cred.token)}`
      : `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(cred.token)}`;
  const gws = new WsClient(wsUrl);
  let ready = false;
  let closing = false;
  const pending: string[] = [];
  const effectiveSystemInstruction =
    systemInstruction?.trim() || defaultTalkerSystemInstruction(voiceName);

  const sendJson = (obj: unknown) => {
    const raw = JSON.stringify(obj);
    if (ready && gws.readyState === WsClient.OPEN) gws.send(raw);
    else if (pending.length < 40) pending.push(raw);
  };

  gws.onopen = () => {
    const setupPayload = {
      setup: {
        model: "models/gemini-3.8-live",
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
        },
        systemInstruction: {
          parts: [
            {
              text: effectiveSystemInstruction,
            },
          ],
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: resumptionHandle ? { handle: resumptionHandle } : {},
        tools: [{ functionDeclarations: liveToolDeclarations() }],
      },
    };
    gws.send(JSON.stringify(setupPayload));
  };

  gws.onmessage = async (ev) => {
    try {
      const rawText = await decodeWsData(ev.data);
      const msg = JSON.parse(rawText) as {
        setupComplete?: unknown;
        sessionResumptionUpdate?: { resumable?: boolean; newHandle?: string };
        goAway?: { timeLeft?: string };
        toolCall?: {
          functionCalls?: Array<{
            id?: string;
            name?: string;
            args?: Record<string, unknown>;
          }>;
        };
        serverContent?: {
          modelTurn?: { parts?: Array<{ inlineData?: { data?: string } }> };
          inputTranscription?: { text?: string };
          outputTranscription?: { text?: string };
          interrupted?: boolean;
          turnComplete?: boolean;
        };
      };

      if (msg.setupComplete && !ready) {
        ready = true;
        for (const raw of pending.splice(0)) {
          if (gws.readyState === WsClient.OPEN) gws.send(raw);
        }
        cb.onReady();
      }
      if (
        msg.sessionResumptionUpdate?.resumable &&
        msg.sessionResumptionUpdate.newHandle
      ) {
        cb.onResumptionHandle(msg.sessionResumptionUpdate.newHandle);
      }
      if (msg.goAway) {
        cb.onGoAway(`goAway (${msg.goAway.timeLeft ?? "resetting"})`);
      }
      if (msg.toolCall?.functionCalls?.length) {
        cb.onToolCall(
          msg.toolCall.functionCalls.map((c, i) => ({
            id: c.id ?? `call-${Date.now()}-${i}`,
            name: c.name ?? "delegate_to_durable_agent",
            args: c.args ?? {},
          })),
        );
      }
      const sc = msg.serverContent;
      if (sc) {
        for (const part of sc.modelTurn?.parts ?? []) {
          if (part.inlineData?.data) {
            cb.onAudio(Buffer.from(part.inlineData.data, "base64"));
          }
        }
        if (sc.inputTranscription?.text) {
          cb.onInputTranscript(sc.inputTranscription.text);
        }
        if (sc.outputTranscription?.text) {
          cb.onOutputTranscript(sc.outputTranscription.text);
        }
        if (sc.interrupted) cb.onInterrupted();
        if (sc.turnComplete) cb.onTurnComplete();
      }
    } catch {
      // ignore malformed frames
    }
  };

  gws.onerror = (ev) => {
    if (!closing) {
      cb.onError(
        `Gemini Live WebSocket error${ev.message ? `: ${ev.message}` : ""}`,
      );
    }
  };
  gws.onclose = (ev) => {
    if (!closing && ev.code !== 1000) {
      cb.onError(
        `Gemini Live WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`,
      );
    }
  };

  return {
    mode: "live",
    authKindUsed: cred.kind,
    resumptionHandleUsed: resumptionHandle,
    systemInstructionUsed: effectiveSystemInstruction,
    sendAudio(pcm16) {
      sendJson({
        realtimeInput: {
          audio: {
            data: pcm16.toString("base64"),
            mimeType: "audio/pcm;rate=16000",
          },
        },
      });
    },
    sendText(text) {
      sendJson({ realtimeInput: { text } });
    },
    sendClientContent(turns, turnComplete = false) {
      if (turns.length === 0) return;
      sendJson({ clientContent: { turns, turnComplete } });
    },
    sendToolResponse(callId, name, result, scheduling) {
      sendJson({
        toolResponse: {
          functionResponses: [
            {
              id: callId,
              name,
              response: { result },
              ...(scheduling ? { scheduling } : {}),
            },
          ],
        },
      });
    },
    interrupt() {
      sendJson({ realtimeInput: { audioStreamEnd: true } });
    },
    close() {
      closing = true;
      try {
        gws.close();
      } catch {}
    },
  };
}

/**
 * Offline deterministic mock Talker implementing the Gemini Live protocol for
 * smoke verification and local runs without `GEMINI_API_KEY`.
 */
export function createMockLiveTalker(
  resumptionHandle: string,
  voiceName: string,
  cb: LiveTalkerCallbacks,
  systemInstruction?: string,
): LiveTalkerSession {
  let seq = 0;
  let closed = false;
  let activeCancelled = false;
  const contextTurns: LiveContextTurn[] = [];
  const effectiveSystemInstruction =
    systemInstruction?.trim() || defaultTalkerSystemInstruction(voiceName);

  queueMicrotask(() => {
    if (closed) return;
    cb.onReady();
    const initialHandle = resumptionHandle || `gemini-live-handle-${++seq}`;
    cb.onResumptionHandle(initialHandle);
  });

  return {
    mode: "mock",
    resumptionHandleUsed: resumptionHandle,
    systemInstructionUsed: effectiveSystemInstruction,
    sendAudio() {
      // In mock mode, mic PCM audio frames keep stream alive; explicit text triggers turns.
    },
    sendClientContent(turns) {
      contextTurns.push(...turns);
    },
    sendText(text, opts) {
      if (closed) return;
      activeCancelled = false;
      if (!opts?.greeting) {
        cb.onInputTranscript(text);
      }

      if (!opts?.greeting && /switch.*voice|change.*voice/i.test(text)) {
        const target =
          GEMINI_VOICES.find((v) =>
            new RegExp(`\\b${v.name}\\b`, "i").test(text),
          )?.name ?? "Puck";
        const nextHandle = `gemini-live-handle-${++seq}`;
        cb.onResumptionHandle(nextHandle);
        cb.onToolCall([
          {
            id: `live-voice-${seq}`,
            name: "set_voice",
            args: { voice: target },
          },
        ]);
        return;
      }

      const needsThinker =
        !opts?.greeting &&
        /check|run|audit|delegate|project|status|build|fix|test|\[HOLD/i.test(
          text,
        );
      const nextHandle = `gemini-live-handle-${++seq}`;
      cb.onResumptionHandle(nextHandle);

      if (needsThinker) {
        const callId = `live-call-${seq}`;
        cb.onToolCall([
          {
            id: callId,
            name: "delegate_to_durable_agent",
            args: { task: text },
          },
        ]);
        // Talker speaks a conversational filler immediately BEFORE Thinker finishes.
        if (!activeCancelled) {
          cb.onOutputTranscript(
            "On it — delegating that to the durable agent while we stay connected.",
            true,
          );
          cb.onAudio(makePcmTone(523.25, 160, 24000));
        }
      } else {
        const vIdx = Math.max(
          0,
          GEMINI_VOICES.findIndex((v) => v.name === voiceName),
        );
        cb.onOutputTranscript(
          "Heard you loud and clear. That was quick chitchat handled directly by the Live talker.",
        );
        cb.onAudio(makePcmTone(440 + (vIdx % 7) * 24, 180, 24000));
        cb.onTurnComplete();
      }
    },
    sendToolResponse(_callId, _name, result, scheduling) {
      if (closed || activeCancelled) return;
      const summary =
        typeof result === "string" ? result : JSON.stringify(result);
      if (scheduling === "SILENT") {
        contextTurns.push({ role: "user", parts: [{ text: summary }] });
        return;
      }
      cb.onOutputTranscript(`Durable agent finished: ${summary}`);
      cb.onAudio(makePcmTone(659.25, 200, 24000));
      cb.onTurnComplete();
    },
    interrupt() {
      activeCancelled = true;
      cb.onInterrupted();
    },
    simulateGoAway() {
      if (closed) return;
      cb.onGoAway("simulated server 10-minute reset");
    },
    close() {
      closed = true;
    },
  };
}

export interface DualBrainTurnEvent {
  userText: string;
  assistantText: string;
  delegated: boolean;
  interrupted: boolean;
}

export interface DualBrainLiveBridgeOptions {
  getAgent: () => DurableAgent;
  /** Optional resolver for a dedicated voice conversation (defaults to `agent.root(ctx)`). */
  getConversation?: () => Promise<Awaited<ReturnType<DurableAgent["root"]>>>;
  /** Optional custom handler for `delegate_to_durable_agent` (e.g. spawning a separate subtask thread). */
  onDelegateTask?: (
    task: string,
    callId: string,
    opts?: { background?: boolean },
  ) => Promise<{
    text: string;
    answerEntryId?: unknown;
    conversationId?: number;
    scheduling?: LiveToolScheduling;
  }>;
  /** Optional system instruction string or async resolver applied when opening/resuming the Talker. */
  systemInstruction?: string | (() => string | Promise<string>);
  /** Optional greeting prompt sent once when a new WebSocket voice session first becomes ready. */
  greetingPrompt?: string | (() => string | undefined | Promise<string | undefined>);
  /** Optional callback invoked after a spoken turn is finalized and mirrored. */
  onTurnFinished?: (turn: DualBrainTurnEvent) => void | Promise<void>;
  /** Optional credential resolver for live voice (supports raw API keys or ephemeral tokens). */
  getLiveAuth?: () => Promise<LiveAuthCredential | null> | LiveAuthCredential | null;
  live?: boolean;
  initialVoice?: string;
  persisted?: boolean;
  dbPath?: string | null;
  prototype?: string;
  wsPath?: string;
  statusPath?: string;
  audioWorkletsPath?: string;
  ctx?: Context;
}

export interface DualBrainLiveBridge {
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
  /** Broadcast a background subtask completion alert to connected voice clients and live talker sessions. */
  announce: (alert: {
    title: string;
    summary: string;
    conversationId?: number;
    subtaskId?: string;
    mode?: "silent" | "interrupt";
  }) => void;
  /** Silently inject background context into active talker sessions without interrupting speech (`turnComplete: false`). */
  injectContext: (text: string) => void;
  initialize: () => Promise<void>;
  close: () => void;
}

/**
 * Create a Dual-Brain Live voice bridge pairing a Fast S2S Talker (`gemini-3.8-live`
 * or offline mock) with a background `DurableAgent` Thinker via `NON_BLOCKING`
 * tool calls, durable `sessionResumption` persistence, chitchat mirroring, and
 * tool-safe barge-in.
 */
export function createDualBrainLiveBridge(
  options: DualBrainLiveBridgeOptions,
): DualBrainLiveBridge {
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;
  const live = options.live ?? false;
  const prototype = options.prototype ?? "voice-live-dual-brain";
  const wsPath = options.wsPath ?? "/api/voice-live";
  const statusPath = options.statusPath ?? "/api/voice-live/status";
  const audioWorkletsPath =
    options.audioWorkletsPath ?? "/api/voice/audio-worklets.js";
  const activeSockets = new Set<WsConnection>();
  const activeTalkers = new Set<LiveTalkerSession>();
  const voiceListeners = new Set<
    (voice: string, source: "ui" | "tool", announce: boolean) => void
  >();

  const resolveConv = () =>
    options.getConversation
      ? options.getConversation()
      : options.getAgent().root(ctx);

  const voiceController = createVoiceController({
    getAgent: options.getAgent,
    prototype,
    initialVoice: options.initialVoice,
    resetResumptionOnChange: true,
    ctx,
    onVoiceChanged({ voice, style, source, announce }) {
      for (const sock of activeSockets) {
        if (sock.isOpen()) {
          sock.sendJson({ type: "voice_changed", voice, style, source });
        }
      }
      for (const listener of voiceListeners) {
        listener(voice, source, announce);
      }
    },
  });

  async function attachDualBrain(ws: WsConnection): Promise<void> {
    const agent = options.getAgent();
    const conv = await resolveConv();
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.prototype = prototype;
        doc.status = "listening";
      },
      ctx,
    );

    let talker: LiveTalkerSession | undefined;
    let thinkerBusy = false;
    let activeDelegation = false;
    let pendingInputText = "";
    let pendingOutputText = "";
    let turnDelegated = false;
    let delegatedInputText = "";
    let greetingPending = Boolean(options.greetingPrompt);
    let greetingTurnActive = false;
    const skipSyncQueue: string[] = [];
    let mirrorQueue: Promise<void> = Promise.resolve();
    const enqueueMirror = (fn: () => Promise<void>) => {
      mirrorQueue = mirrorQueue.then(fn).catch(() => {});
      return mirrorQueue;
    };

    const liveSub = await observeLiveGeneration(
      agent.harness,
      conv.id,
      {
        onTextDelta(_delta, fullText) {
          if (ws.isOpen()) {
            ws.sendJson({ type: "thinker_progress", text: fullText });
          }
        },
        onTools(tools) {
          if (ws.isOpen()) {
            ws.sendJson({
              type: "thinker_tools",
              tools: tools.map((t) => ({ name: t.name, status: t.status })),
            });
          }
        },
        onCommittedEntry({ role, text }) {
          const fp = `${role}:${text}`;
          const idx = skipSyncQueue.indexOf(fp);
          if (idx >= 0) {
            skipSyncQueue.splice(idx, 1);
            return;
          }
          if (activeDelegation) return;
          talker?.sendClientContent([{ role, parts: [{ text }] }], false);
          if (ws.isOpen()) {
            ws.sendJson({
              type: "memory_synced",
              role,
              text: text.slice(0, 120),
            });
          }
        },
      },
      ctx,
    );

    const openTalker = async (openOpts?: {
      resetResumption?: boolean;
      announceVoice?: string;
      isGoAwayReconnect?: boolean;
    }) => {
      if (talker) {
        activeTalkers.delete(talker);
        talker.close();
      }
      const doc = await readVoiceDoc(agent.harness, conv.id, ctx);
      const savedHandle = openOpts?.resetResumption
        ? ""
        : doc.resumptionHandle || "";
      const hydratedTurns = savedHandle
        ? []
        : (await loadRecentLiveTurns(conv, 20, ctx)).turns;
      const resolvedSystemInstruction =
        typeof options.systemInstruction === "function"
          ? await options.systemInstruction()
          : options.systemInstruction;

      const callbacks: LiveTalkerCallbacks = {
        onReady() {
          if (ws.isOpen()) {
            ws.sendJson({
              type: "ready",
              mode: live ? "live" : "mock",
              resumedFrom: savedHandle || null,
              voice: voiceController.getVoice(),
              voices: GEMINI_VOICES,
              persisted: Boolean(options.persisted ?? options.dbPath),
              conversationId: conv.id,
            });
          }
          if (!savedHandle && hydratedTurns.length > 0) {
            talker?.sendClientContent(hydratedTurns, false);
            if (ws.isOpen()) {
              ws.sendJson({
                type: "memory_hydrated",
                turns: hydratedTurns.length,
                persisted: Boolean(options.persisted ?? options.dbPath),
              });
            }
          }
          if (openOpts?.announceVoice && talker?.mode === "live") {
            talker.sendText(
              `Your speaking voice is already active as ${openOpts.announceVoice}. Do not call any tools. Speak one short friendly sentence saying hello in your new voice.`,
            );
          } else if (
            greetingPending &&
            !openOpts?.resetResumption &&
            !openOpts?.isGoAwayReconnect &&
            options.greetingPrompt
          ) {
            greetingPending = false;
            void Promise.resolve(
              typeof options.greetingPrompt === "function"
                ? options.greetingPrompt()
                : options.greetingPrompt,
            )
              .then((greeting) => {
                const trimmed = greeting?.trim();
                if (!trimmed || !talker || !ws.isOpen()) return;
                greetingTurnActive = true;
                talker.sendText(trimmed, { greeting: true });
              })
              .catch(() => {
                greetingTurnActive = false;
              });
          }
        },
        onAudio(pcm24k) {
          if (ws.isOpen()) ws.sendBinary(pcm24k);
        },
        onInputTranscript(chunk) {
          if (greetingTurnActive) return;
          pendingInputText += chunk;
          if (ws.isOpen()) {
            ws.sendJson({
              type: "talker_input",
              text: pendingInputText.trim(),
              delta: chunk,
              final: false,
            });
          }
        },
        onOutputTranscript(chunk, isFiller = false) {
          if (isFiller) {
            if (ws.isOpen()) {
              ws.sendJson({
                type: "talker_output",
                text: chunk,
                delta: chunk,
                isFiller: true,
                final: true,
              });
            }
            return;
          }
          pendingOutputText += chunk;
          if (ws.isOpen()) {
            ws.sendJson({
              type: "talker_output",
              text: pendingOutputText.trim(),
              delta: chunk,
              isFiller: false,
              final: false,
            });
          }
        },
        onResumptionHandle(handle) {
          void updateVoiceDoc(
            conv,
            (d) => {
              d.resumptionHandle = handle;
            },
            ctx,
          ).then(() => {
            if (ws.isOpen()) ws.sendJson({ type: "resumption_handle", handle });
          });
        },
        onGoAway(reason) {
          if (ws.isOpen()) ws.sendJson({ type: "goaway", reason });
          void openTalker({ isGoAwayReconnect: true });
        },
        onInterrupted() {
          const wasDelegated = turnDelegated;
          const wasGreeting = greetingTurnActive;
          const inText =
            wasGreeting || wasDelegated ? "" : pendingInputText.trim();
          const outText = !wasDelegated ? pendingOutputText.trim() : "";
          const rawDelegatedIn = delegatedInputText;
          const modelId = talker?.mode === "live" ? "gemini-3.8-live" : "mock-live";
          pendingInputText = "";
          pendingOutputText = "";
          turnDelegated = false;
          delegatedInputText = "";
          greetingTurnActive = false;

          void enqueueMirror(async () => {
            if (inText) {
              skipSyncQueue.push(`user:${inText}`);
              await appendMirroredUserTurn(conv, inText, ctx);
            }
            if (outText) {
              const stampedOut = `${outText} [interrupted]`;
              skipSyncQueue.push(`model:${stampedOut}`);
              await appendMirroredAssistantTurn(conv, stampedOut, modelId, ctx);
            }
            if (!wasDelegated && (inText || outText)) {
              await appendVoiceMeta(
                conv,
                {
                  event: "talker_chitchat",
                  prototype,
                  detail: `${inText.slice(0, 60)}${outText ? ` -> ${outText.slice(0, 80)} [interrupted]` : ""}`,
                  ...(outText ? { spokenChars: outText.length } : {}),
                  ts: Date.now(),
                },
                ctx,
              );
            }
          }).then(() => {
            if (ws.isOpen()) {
              if (inText) ws.sendJson({ type: "talker_input", text: inText, final: true });
              if (outText) {
                ws.sendJson({
                  type: "talker_output",
                  text: `${outText} [interrupted]`,
                  isFiller: false,
                  final: true,
                });
              }
              ws.sendJson({ type: "interrupt", source: "talker" });
            }
            if (!wasGreeting && options.onTurnFinished) {
              void Promise.resolve(
                options.onTurnFinished({
                  userText: inText || rawDelegatedIn,
                  assistantText: outText,
                  delegated: wasDelegated,
                  interrupted: true,
                }),
              ).catch(() => {});
            }
          });
        },
        onTurnComplete() {
          const wasDelegated = turnDelegated;
          const wasGreeting = greetingTurnActive;
          const inText =
            wasGreeting || wasDelegated ? "" : pendingInputText.trim();
          const outText = pendingOutputText.trim();
          const mirrorOutText = !wasDelegated ? outText : "";
          const rawDelegatedIn = delegatedInputText;
          const modelId = talker?.mode === "live" ? "gemini-3.8-live" : "mock-live";
          pendingInputText = "";
          pendingOutputText = "";
          turnDelegated = false;
          delegatedInputText = "";
          greetingTurnActive = false;

          void enqueueMirror(async () => {
            if (inText) {
              skipSyncQueue.push(`user:${inText}`);
              await appendMirroredUserTurn(conv, inText, ctx);
            }
            if (mirrorOutText) {
              skipSyncQueue.push(`model:${mirrorOutText}`);
              await appendMirroredAssistantTurn(conv, mirrorOutText, modelId, ctx);
            }
            if (!wasDelegated && (inText || mirrorOutText)) {
              await appendVoiceMeta(
                conv,
                {
                  event: "talker_chitchat",
                  prototype,
                  detail: `${inText.slice(0, 60)}${mirrorOutText ? ` -> ${mirrorOutText.slice(0, 80)}` : ""}`,
                  ...(mirrorOutText ? { spokenChars: mirrorOutText.length } : {}),
                  ts: Date.now(),
                },
                ctx,
              );
            }
          }).then(() => {
            if (ws.isOpen()) {
              if (inText) ws.sendJson({ type: "talker_input", text: inText, final: true });
              if (outText) {
                ws.sendJson({
                  type: "talker_output",
                  text: outText,
                  isFiller: false,
                  final: true,
                });
              }
              ws.sendJson({ type: "turn_done" });
            }
            if (!wasGreeting && options.onTurnFinished) {
              void Promise.resolve(
                options.onTurnFinished({
                  userText: inText || rawDelegatedIn,
                  assistantText: outText,
                  delegated: wasDelegated,
                  interrupted: false,
                }),
              ).catch(() => {});
            }
          });
        },
        onError(msg) {
          if (ws.isOpen()) ws.sendJson({ type: "error", message: msg });
        },
        onToolCall(calls) {
          for (const call of calls) {
            if (ws.isOpen()) {
              ws.sendJson({
                type: "non_blocking_call",
                id: call.id,
                name: call.name,
                args: call.args,
              });
            }
            if (call.name === "abort_durable_agent") {
              void conv.abort(ctx).then(() => {
                talker?.sendToolResponse(call.id, call.name, { aborted: true });
              });
              continue;
            }
            if (call.name === "set_voice") {
              const requested = String(call.args.voice ?? "");
              void voiceController.setVoice(requested, "tool", true).then((res) => {
                if (!res.ok || res.unchanged) {
                  talker?.sendToolResponse(
                    call.id,
                    call.name,
                    res.ok
                      ? {
                          ok: true,
                          voice: res.voice,
                          alreadyActive: true,
                          note: "Already using this voice; speak directly without calling set_voice again.",
                        }
                      : res,
                  );
                }
              });
              continue;
            }
            if (call.name === "delegate_to_durable_agent") {
              const taskText = String(call.args.task ?? "");
              const spokenInput = pendingInputText.trim() || taskText;
              if (ws.isOpen() && spokenInput) {
                ws.sendJson({ type: "talker_input", text: spokenInput, final: true });
              }
              turnDelegated = true;
              delegatedInputText = spokenInput;
              pendingInputText = "";
              pendingOutputText = "";
              thinkerBusy = true;
              activeDelegation = true;
              if (taskText.trim()) skipSyncQueue.push(`user:${taskText.trim()}`);
              if (ws.isOpen()) {
                ws.sendJson({
                  type: "thinker_state",
                  status: "running",
                  task: taskText,
                });
              }
              const backgroundRequested = call.args.background === true;
              void updateVoiceDoc(
                conv,
                (d) => {
                  d.status = "thinking";
                  d.turns += 1;
                },
                ctx,
              )
                .then(
                  (): Promise<{
                    text: string;
                    answerEntryId?: unknown;
                    scheduling?: LiveToolScheduling;
                  }> =>
                    options.onDelegateTask
                      ? options.onDelegateTask(taskText, call.id, {
                          background: backgroundRequested,
                        })
                      : agent.ask(taskText, { conversation: conv, ctx }),
                )
                .then(async (res) => {
                  thinkerBusy = false;
                  await updateVoiceDoc(
                    conv,
                    (d) => {
                      d.status = "listening";
                    },
                    ctx,
                  );
                  await appendVoiceMeta(
                    conv,
                    {
                      event: "delegated_task_done",
                      prototype,
                      detail: taskText.slice(0, 100),
                      ts: Date.now(),
                    },
                    ctx,
                  );
                  if (ws.isOpen()) {
                    ws.sendJson({
                      type: "thinker_done",
                      text: res.text,
                      answerEntryId: res.answerEntryId,
                    });
                    ws.sendJson({ type: "thinker_state", status: "idle" });
                  }
                  const scheduling: LiveToolScheduling =
                    res.scheduling ?? (backgroundRequested ? "SILENT" : "WHEN_IDLE");
                  talker?.sendToolResponse(
                    call.id,
                    call.name,
                    { answer: res.text },
                    scheduling,
                  );
                  queueMicrotask(() => {
                    if (!thinkerBusy) activeDelegation = false;
                  });
                })
                .catch((err) => {
                  thinkerBusy = false;
                  activeDelegation = false;
                  const msg = err instanceof Error ? err.message : String(err);
                  if (ws.isOpen()) {
                    ws.sendJson({ type: "thinker_state", status: "aborted", error: msg });
                  }
                });
            }
          }
        },
      };

      if (live) {
        let cred: LiveAuthCredential | null = null;
        try {
          if (options.getLiveAuth) {
            cred = await options.getLiveAuth();
          } else {
            const envKey =
              process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
            cred = envKey ? { kind: "apiKey", token: envKey } : null;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (ws.isOpen()) {
            ws.sendJson({
              type: "error",
              message: `Live voice auth failed: ${msg}`,
            });
            ws.close(1008, "Voice authentication failed");
          }
          return;
        }
        if (!cred || !cred.token) {
          if (ws.isOpen()) {
            ws.sendJson({
              type: "error",
              message:
                "Live voice credentials missing (set GEMINI_API_KEY or configure Gaia Hub gemini key grant). Refusing mock fallback.",
            });
            ws.close(1008, "Live voice credentials missing");
          }
          return;
        }
        talker = createGeminiLiveTalker(
          cred,
          savedHandle,
          voiceController.getVoice(),
          callbacks,
          resolvedSystemInstruction,
        );
      } else {
        talker = createMockLiveTalker(
          savedHandle,
          voiceController.getVoice(),
          callbacks,
          resolvedSystemInstruction,
        );
      }
      activeTalkers.add(talker);
    };

    const onVoiceChanged = (
      _voice: string,
      _source: "ui" | "tool",
      announce: boolean,
    ) => {
      void openTalker({
        resetResumption: true,
        announceVoice: announce ? voiceController.getVoice() : undefined,
      });
    };
    voiceListeners.add(onVoiceChanged);

    ws.onBinary((pcm16) => {
      talker?.sendAudio(pcm16);
    });

    ws.onText((raw) => {
      try {
        const msg = JSON.parse(raw) as {
          type?: string;
          text?: string;
          voice?: string;
          spokenChars?: number;
          interruptingText?: string;
        };
        if (msg.type === "utterance" && typeof msg.text === "string") {
          void updateVoiceDoc(
            conv,
            (d) => {
              d.turns += 1;
            },
            ctx,
          );
          if (talker?.mode === "live") {
            pendingInputText = msg.text;
            pendingOutputText = "";
            turnDelegated = false;
            if (ws.isOpen()) {
              ws.sendJson({ type: "talker_input", text: msg.text, final: false });
            }
          }
          talker?.sendText(msg.text);
        } else if (msg.type === "set_voice" && typeof msg.voice === "string") {
          void voiceController.setVoice(msg.voice, "ui", false);
        } else if (msg.type === "simulate_goaway") {
          talker?.simulateGoAway?.();
        } else if (msg.type === "barge_in") {
          talker?.interrupt();
          void handleVoiceBargeIn({
            harness: agent.harness,
            conv,
            prototype,
            emittedChars: msg.spokenChars,
            interruptingText:
              typeof msg.interruptingText === "string"
                ? msg.interruptingText
                : undefined,
            reason: "barge_in",
            ctx,
          }).then((res) => {
            if (res.aborted) {
              thinkerBusy = false;
              activeDelegation = false;
            }
            if (ws.isOpen()) {
              ws.sendJson({
                type: "interrupt",
                source: "barge_in",
                bargeIns: res.bargeIns,
                aborted: res.aborted,
                action: res.action,
                ...(res.aborted ? {} : { toolPreserved: true }),
              });
            }
          });
        }
      } catch {}
    });

    ws.onClose(() => {
      activeSockets.delete(ws);
      voiceListeners.delete(onVoiceChanged);
      liveSub.detach();
      if (talker) {
        activeTalkers.delete(talker);
        talker.close();
      }
    });

    await openTalker();
  }

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (await serveVoiceAudioWorklets(req, res, pathname, audioWorkletsPath)) {
      return true;
    }
    if (req.method === "GET" && pathname === statusPath) {
      const agent = options.getAgent();
      const conv = await resolveConv();
      const doc = await readVoiceDoc(agent.harness, conv.id, ctx);
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      });
      res.end(
        JSON.stringify({
          prototype,
          mode: live ? "live" : "mock",
          persisted: Boolean(options.persisted ?? options.dbPath),
          dbPath: options.dbPath ?? null,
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
    void attachDualBrain(ws);
  });

  return {
    extension: createVoiceExtension(),
    tools: { set_voice: voiceController.tool },
    extraApiHandler,
    onUpgrade,
    shellCustomDir: voicePanelDir("dual-brain"),
    voiceController,
    announce(alert) {
      for (const sock of activeSockets) {
        if (sock.isOpen()) {
          sock.sendJson({ type: "subtask_alert", ...alert });
        }
      }
      for (const session of activeTalkers) {
        if (session.mode === "live") {
          if (alert.mode === "silent") {
            session.sendClientContent(
              [
                {
                  role: "user",
                  parts: [
                    {
                      text: `[Background note — do not interrupt] ${alert.title}: ${alert.summary}`,
                    },
                  ],
                },
              ],
              false,
            );
          } else {
            session.sendText(
              `[Background subtask finished] ${alert.title}: ${alert.summary}. Briefly mention this to the user in one short sentence without calling any tools.`,
            );
          }
        }
      }
    },
    injectContext(text) {
      const trimmed = text.trim();
      if (!trimmed) return;
      for (const session of activeTalkers) {
        session.sendClientContent(
          [{ role: "user", parts: [{ text: trimmed }] }],
          false,
        );
      }
    },
    async initialize() {
      const agent = options.getAgent();
      const bootConv = await resolveConv();
      const persistedDoc = await readVoiceDoc(agent.harness, bootConv.id, ctx);
      if (!options.initialVoice && persistedDoc.voice) {
        const storedVoice = resolveVoiceName(persistedDoc.voice);
        if (storedVoice) voiceController.hydrateVoice(storedVoice.name);
      }
      // Clear any prior-process resumption handle so a restart hydrates from SQLite.
      if (persistedDoc.resumptionHandle) {
        await updateVoiceDoc(
          bootConv,
          (d) => {
            d.resumptionHandle = "";
          },
          ctx,
        );
      }
    },
    close() {
      for (const ws of [...activeSockets]) {
        ws.close(1001, "server shutting down");
      }
      activeSockets.clear();
    },
  };
}
