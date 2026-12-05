/**
 * Lab 31: Dual-Brain Native Speech-to-Speech (`gemini-3.8-live`) + DurableAgent (`NON_BLOCKING` Tools).
 *
 * The "Fast Talker" (Gemini Live WebSocket) owns real-time acoustic presence,
 * VAD, and spoken fillers, while delegating heavy/durable work asynchronously
 * via `NON_BLOCKING` function calls to `DurableAgent` ("Durable Thinker").
 * `sessionResumptionUpdate` handles persist in `VoiceSessionDoc` across `goAway`
 * reconnects, and `barge_in` interrupts both brains.
 *
 *   pnpm exec tsx examples/31-voice-live-dual-brain/run.ts          # :7493 + /shell/, offline mock Talker + streaming faux Thinker
 *   pnpm exec tsx examples/31-voice-live-dual-brain/run.ts --smoke  # offline verification, exit 0
 *   dotenvx run -- pnpm exec tsx examples/31-voice-live-dual-brain/run.ts --live --model google:gemini-4-hydrogen
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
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
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { serveAgent, type RunningAgentServer } from "@umwelten/agent";
import { getPiModels, tool } from "@umwelten/pi";
import { z } from "zod";
import {
  appendMirroredAssistantTurn,
  appendMirroredUserTurn,
  appendVoiceMeta,
  createSmokeRunner,
  createVoiceExtension,
  DEFAULT_VOICE,
  GEMINI_VOICES,
  loadRecentLiveTurns,
  makePcmTone,
  observeLiveGeneration,
  readVoiceDoc,
  resolveVoiceName,
  updateVoiceDoc,
  voiceCatalogSummary,
  type LiveContextTurn,
} from "../_voice/durable-voice.js";
import { decodeWsData, upgradeWebSocket, type WsConnection } from "../_voice/ws.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ctx = BACKGROUND_CONTEXT;
const FAUX_MODEL = "faux-dual-brain:thinker";

interface LiveFunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

interface LiveTalkerSession {
  readonly mode: "mock" | "live";
  readonly resumptionHandleUsed: string;
  sendAudio(pcm16: Buffer): void;
  sendText(text: string): void;
  sendClientContent(turns: LiveContextTurn[], turnComplete?: boolean): void;
  sendToolResponse(callId: string, name: string, result: unknown): void;
  interrupt(): void;
  simulateGoAway?(): void;
  close(): void;
}

interface LiveTalkerCallbacks {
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
        "Delegate a multi-step engineering task, repository check, or tool workflow to the background DurableAgent.",
      behavior: "NON_BLOCKING",
      parameters: {
        type: "OBJECT",
        properties: {
          task: { type: "STRING", description: "Clear task description for the DurableAgent" },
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
          voice: { type: "STRING", description: "Target voice name, e.g. 'Puck', 'Sulafat', 'Algenib', 'Kore'" },
        },
        required: ["voice"],
      },
    },
  ];
}

function createGeminiLiveTalker(
  apiKey: string,
  resumptionHandle: string,
  voiceName: string,
  cb: LiveTalkerCallbacks,
): LiveTalkerSession {
  const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
  const gws = new WebSocket(wsUrl);
  let ready = false;
  let closing = false;
  const pending: string[] = [];

  const sendJson = (obj: unknown) => {
    const raw = JSON.stringify(obj);
    if (ready && gws.readyState === WebSocket.OPEN) gws.send(raw);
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
              text:
                "You are a fast, friendly voice front-end paired with a background DurableAgent. " +
                `Your current speaking voice is ${voiceName}. ` +
                "Answer quick chitchat directly, call delegate_to_durable_agent (NON_BLOCKING) for checks or multi-step work while speaking short status fillers, " +
                "and only call set_voice (NON_BLOCKING) when the user asks to switch to a DIFFERENT voice — never call set_voice for your current voice.",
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
        toolCall?: { functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> };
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
          if (gws.readyState === WebSocket.OPEN) gws.send(raw);
        }
        cb.onReady();
      }
      if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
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
        if (sc.inputTranscription?.text) cb.onInputTranscript(sc.inputTranscription.text);
        if (sc.outputTranscription?.text) cb.onOutputTranscript(sc.outputTranscription.text);
        if (sc.interrupted) cb.onInterrupted();
        if (sc.turnComplete) cb.onTurnComplete();
      }
    } catch {
      // ignore malformed frames
    }
  };

  gws.onerror = () => cb.onError("Gemini Live WebSocket error");
  gws.onclose = (ev) => {
    if (!closing && ev.code !== 1000) {
      cb.onError(`Gemini Live WS closed (${ev.code}${ev.reason ? `: ${ev.reason}` : ""})`);
    }
  };

  return {
    mode: "live",
    resumptionHandleUsed: resumptionHandle,
    sendAudio(pcm16) {
      sendJson({
        realtimeInput: {
          audio: { data: pcm16.toString("base64"), mimeType: "audio/pcm;rate=16000" },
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
    sendToolResponse(callId, name, result) {
      sendJson({
        toolResponse: {
          functionResponses: [{ id: callId, name, response: { result } }],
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

function createMockLiveTalker(
  resumptionHandle: string,
  voiceName: string,
  cb: LiveTalkerCallbacks,
): LiveTalkerSession {
  let seq = 0;
  let closed = false;
  let activeCancelled = false;
  const contextTurns: LiveContextTurn[] = [];

  queueMicrotask(() => {
    if (closed) return;
    cb.onReady();
    const initialHandle = resumptionHandle || `gemini-live-handle-${++seq}`;
    cb.onResumptionHandle(initialHandle);
  });

  return {
    mode: "mock",
    resumptionHandleUsed: resumptionHandle,
    sendAudio() {
      // In mock mode, mic PCM audio frames keep stream alive; explicit text triggers turns
    },
    sendClientContent(turns) {
      contextTurns.push(...turns);
    },
    sendText(text) {
      if (closed) return;
      activeCancelled = false;
      cb.onInputTranscript(text);

      if (/switch.*voice|change.*voice/i.test(text)) {
        const target =
          GEMINI_VOICES.find((v) => new RegExp(`\\b${v.name}\\b`, "i").test(text))?.name ?? "Puck";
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

      const needsThinker = /check|run|audit|delegate|project|status|build|fix|test|\[HOLD/i.test(text);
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
        // Talker speaks a conversational filler immediately BEFORE Thinker finishes
        if (!activeCancelled) {
          cb.onOutputTranscript("On it — delegating that to the durable agent while we stay connected.", true);
          cb.onAudio(makePcmTone(523.25, 160, 24000));
        }
      } else {
        const vIdx = Math.max(0, GEMINI_VOICES.findIndex((v) => v.name === voiceName));
        cb.onOutputTranscript("Heard you loud and clear. That was quick chitchat handled directly by the Live talker.");
        cb.onAudio(makePcmTone(440 + (vIdx % 7) * 24, 180, 24000));
        cb.onTurnComplete();
      }
    },
    sendToolResponse(_callId, _name, result) {
      if (closed || activeCancelled) return;
      const summary =
        typeof result === "string"
          ? result
          : JSON.stringify(result);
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

function createFauxThinkerModels(options?: {
  onTurnHold?: (signal?: AbortSignal) => Promise<void>;
}): MutableModels {
  const models = createModels();
  const [provider, id] = FAUX_MODEL.split(":") as [string, string];
  const faux = fauxProvider({
    provider,
    models: [{ id }],
    tokensPerSecond: 60,
    tokenSize: { min: 3, max: 6 },
  });

  let seq = 0;
  const brain: FauxResponseFactory = async (context, streamOpts) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(`Check passed: ${contentText(last.content)}`);
    }
    const lastUser = context.messages
      .filter((m) => m.role === "user")
      .map((m) => contentText(m.content))
      .at(-1) ?? "";

    if (lastUser.includes("[HOLD") && options?.onTurnHold) {
      await options.onTurnHold(streamOpts?.signal);
    }

    const call = fauxToolCall("run_project_check", { target: "workspace" }, { id: `chk-${++seq}` });
    return fauxAssistantMessage([fauxText("Running durable project check. "), call], {
      stopReason: "toolUse",
    });
  };

  faux.setResponses([brain]);
  models.setProvider(faux.provider);
  return models;
}

async function startDualBrainServer(opts: {
  port: number;
  live: boolean;
  voice?: string;
  dbPath?: string;
  modelSpec?: string;
  models?: MutableModels;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  const activeSockets = new Set<WsConnection>();
  const voiceListeners = new Set<(voice: string, source: "ui" | "tool", announce: boolean) => void>();
  let server!: RunningAgentServer;
  let currentVoice =
    resolveVoiceName(opts.voice ?? process.env.GEMINI_TTS_VOICE ?? DEFAULT_VOICE)?.name ?? DEFAULT_VOICE;
  let storage: Storage;
  if (opts.dbPath) {
    await mkdir(dirname(opts.dbPath), { recursive: true });
    storage = await openNodeSqliteStorage(opts.dbPath);
  } else {
    storage = new MemoryStorage();
  }

  async function applyVoiceChange(requested: string, source: "ui" | "tool", announce = false) {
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
      (d) => {
        d.voice = match.name;
        // Fresh Live WebSocket session so the new speechConfig takes effect cleanly
        d.resumptionHandle = "";
      },
      ctx,
    );
    await appendVoiceMeta(
      conv,
      {
        event: "voice_changed",
        prototype: "31-voice-live-dual-brain",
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
    for (const listener of voiceListeners) {
      listener(match.name, source, announce);
    }
    return { ok: true as const, voice: match.name, style: match.style, unchanged: false as const };
  }

  const setVoiceTool = tool({
    description: `Change the Live speaking voice immediately. Available voices: ${voiceCatalogSummary()}.`,
    inputSchema: z.object({
      voice: z.string().describe("Target Gemini voice name (e.g. 'Puck', 'Sulafat', 'Algenib', 'Kore')"),
    }),
    execute: async ({ voice }) => applyVoiceChange(voice, "tool", false),
  });

  const runProjectCheckTool = tool({
    description: "Run a durable verification check across the project.",
    inputSchema: z.object({ target: z.string() }),
    execute: async ({ target }) => ({
      target,
      passed: true,
      tests: 12,
      durationMs: 42,
    }),
  });

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (req.method === "GET" && pathname === "/api/voice-live/status") {
      const conv = await server.agent.root(ctx);
      const doc = await readVoiceDoc(server.agent.harness, conv.id, ctx);
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(
        JSON.stringify({
          prototype: "31-voice-live-dual-brain",
          mode: opts.live ? "live" : "mock",
          persisted: Boolean(opts.dbPath),
          dbPath: opts.dbPath ?? null,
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
    req: IncomingMessage,
    socket: import("node:stream").Duplex,
    head: Buffer,
  ): boolean => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname !== "/api/voice-live") return false;
    const ws = upgradeWebSocket(req, socket, head);
    if (!ws) return false;
    activeSockets.add(ws);
    void attachDualBrain(ws);
    return true;
  };

  async function attachDualBrain(ws: WsConnection): Promise<void> {
    const conv = await server.agent.root(ctx);
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.prototype = "31-voice-live-dual-brain";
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
    const skipSyncQueue: string[] = [];
    let mirrorQueue: Promise<void> = Promise.resolve();
    const enqueueMirror = (fn: () => Promise<void>) => {
      mirrorQueue = mirrorQueue.then(fn).catch(() => {});
      return mirrorQueue;
    };

    const liveSub = await observeLiveGeneration(
      server.agent.harness,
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
            ws.sendJson({ type: "memory_synced", role, text: text.slice(0, 120) });
          }
        },
      },
      ctx,
    );

    const openTalker = async (openOpts?: { resetResumption?: boolean; announceVoice?: string }) => {
      talker?.close();
      const doc = await readVoiceDoc(server.agent.harness, conv.id, ctx);
      const savedHandle = openOpts?.resetResumption ? "" : (doc.resumptionHandle || "");
      const hydratedTurns = savedHandle ? [] : (await loadRecentLiveTurns(conv, 20, ctx)).turns;

      const callbacks: LiveTalkerCallbacks = {
        onReady() {
          if (ws.isOpen()) {
            ws.sendJson({
              type: "ready",
              mode: opts.live ? "live" : "mock",
              resumedFrom: savedHandle || null,
              voice: currentVoice,
              voices: GEMINI_VOICES,
              persisted: Boolean(opts.dbPath),
              conversationId: conv.id,
            });
          }
          if (!savedHandle && hydratedTurns.length > 0) {
            talker?.sendClientContent(hydratedTurns, false);
            if (ws.isOpen()) {
              ws.sendJson({
                type: "memory_hydrated",
                turns: hydratedTurns.length,
                persisted: Boolean(opts.dbPath),
              });
            }
          }
          if (openOpts?.announceVoice && talker?.mode === "live") {
            talker.sendText(
              `Your speaking voice is already active as ${openOpts.announceVoice}. Do not call any tools. Speak one short friendly sentence saying hello in your new voice.`,
            );
          }
        },
        onAudio(pcm24k) {
          if (ws.isOpen()) ws.sendBinary(pcm24k);
        },
        onInputTranscript(chunk) {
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
          void openTalker();
        },
        onInterrupted() {
          const wasDelegated = turnDelegated;
          const inText = !wasDelegated ? pendingInputText.trim() : "";
          const outText = !wasDelegated ? pendingOutputText.trim() : "";
          const modelId = talker?.mode === "live" ? "gemini-3.8-live" : "mock-live";
          pendingInputText = "";
          pendingOutputText = "";
          turnDelegated = false;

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
          });
        },
        onTurnComplete() {
          const wasDelegated = turnDelegated;
          const inText = !wasDelegated ? pendingInputText.trim() : "";
          const outText = pendingOutputText.trim();
          const mirrorOutText = !wasDelegated ? outText : "";
          const modelId = talker?.mode === "live" ? "gemini-3.8-live" : "mock-live";
          pendingInputText = "";
          pendingOutputText = "";
          turnDelegated = false;

          void enqueueMirror(async () => {
            if (inText) {
              skipSyncQueue.push(`user:${inText}`);
              await appendMirroredUserTurn(conv, inText, ctx);
            }
            if (mirrorOutText) {
              skipSyncQueue.push(`model:${mirrorOutText}`);
              await appendMirroredAssistantTurn(conv, mirrorOutText, modelId, ctx);
              await appendVoiceMeta(
                conv,
                {
                  event: "talker_turn_mirrored",
                  prototype: "31-voice-live-dual-brain",
                  detail: mirrorOutText.slice(0, 120),
                  ts: Date.now(),
                },
                ctx,
              );
            }
          }).then(() => {
            if (ws.isOpen()) {
              if (inText) ws.sendJson({ type: "talker_input", text: inText, final: true });
              if (outText) {
                ws.sendJson({ type: "talker_output", text: outText, isFiller: false, final: true });
              }
              ws.sendJson({ type: "turn_done" });
            }
          });
        },
        onError(msg) {
          if (ws.isOpen()) ws.sendJson({ type: "error", message: msg });
        },
        onToolCall(calls) {
          for (const call of calls) {
            if (ws.isOpen()) {
              ws.sendJson({ type: "non_blocking_call", id: call.id, name: call.name, args: call.args });
            }
            if (call.name === "abort_durable_agent") {
              void conv.abort(ctx).then(() => {
                talker?.sendToolResponse(call.id, call.name, { aborted: true });
              });
              continue;
            }
            if (call.name === "set_voice") {
              const requested = String(call.args.voice ?? "");
              void applyVoiceChange(requested, "tool", true).then((res) => {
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
              pendingInputText = "";
              pendingOutputText = "";
              thinkerBusy = true;
              activeDelegation = true;
              if (taskText.trim()) skipSyncQueue.push(`user:${taskText.trim()}`);
              if (ws.isOpen()) ws.sendJson({ type: "thinker_state", status: "running", task: taskText });
              void updateVoiceDoc(conv, (d) => {
                d.status = "thinking";
                d.turns += 1;
              }, ctx)
                .then(() => server.agent.ask(taskText, { conversation: conv, ctx }))
                .then(async (res) => {
                  thinkerBusy = false;
                  await updateVoiceDoc(conv, (d) => {
                    d.status = "listening";
                  }, ctx);
                  await appendVoiceMeta(
                    conv,
                    {
                      event: "delegated_task_done",
                      prototype: "31-voice-live-dual-brain",
                      detail: taskText.slice(0, 100),
                      ts: Date.now(),
                    },
                    ctx,
                  );
                  if (ws.isOpen()) {
                    ws.sendJson({ type: "thinker_done", text: res.text, answerEntryId: res.answerEntryId });
                    ws.sendJson({ type: "thinker_state", status: "idle" });
                  }
                  talker?.sendToolResponse(call.id, call.name, { answer: res.text });
                  queueMicrotask(() => {
                    if (!thinkerBusy) activeDelegation = false;
                  });
                })
                .catch((err) => {
                  thinkerBusy = false;
                  activeDelegation = false;
                  const msg = err instanceof Error ? err.message : String(err);
                  if (ws.isOpen()) ws.sendJson({ type: "thinker_state", status: "aborted", error: msg });
                });
            }
          }
        },
      };

      const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY;
      if (opts.live && apiKey) {
        talker = createGeminiLiveTalker(apiKey, savedHandle, currentVoice, callbacks);
      } else {
        if (opts.live && !apiKey && ws.isOpen()) {
          ws.sendJson({ type: "error", message: "GEMINI_API_KEY missing; using mock Gemini Live talker" });
        }
        talker = createMockLiveTalker(savedHandle, currentVoice, callbacks);
      }
    };

    const onVoiceChanged = (_voice: string, _source: "ui" | "tool", announce: boolean) => {
      void openTalker({
        resetResumption: true,
        announceVoice: announce ? currentVoice : undefined,
      });
    };
    voiceListeners.add(onVoiceChanged);

    ws.onBinary((pcm16) => {
      talker?.sendAudio(pcm16);
    });

    ws.onText((raw) => {
      try {
        const msg = JSON.parse(raw) as { type?: string; text?: string; voice?: string };
        if (msg.type === "utterance" && typeof msg.text === "string") {
          void updateVoiceDoc(conv, (d) => {
            d.turns += 1;
          }, ctx);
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
          void applyVoiceChange(msg.voice, "ui", false);
        } else if (msg.type === "simulate_goaway") {
          talker?.simulateGoAway?.();
        } else if (msg.type === "barge_in") {
          talker?.interrupt();
          void (thinkerBusy ? conv.abort(ctx) : Promise.resolve())
            .then(() => {
              thinkerBusy = false;
              activeDelegation = false;
              return updateVoiceDoc(
                conv,
                (d) => {
                  d.status = "interrupted";
                  d.bargeIns += 1;
                },
                ctx,
              );
            })
            .then((updated) => {
              if (ws.isOpen()) {
                ws.sendJson({
                  type: "interrupt",
                  source: "barge_in",
                  bargeIns: updated.bargeIns,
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
      talker?.close();
    });

    await openTalker();
  }

  server = await serveAgent({
    id: "voice-dual-brain",
    name: "Dual-Brain Live Voice Agent",
    description: "Lab 31: Gemini 3.8 Live Talker + DurableAgent NON_BLOCKING Thinker",
    port: opts.port,
    storage,
    models,
    model,
    instructions:
      "You are the background DurableAgent Thinker. Run requested checks and return concise results. " +
      "When asked to change or switch voices, call set_voice.",
    tools: { run_project_check: runProjectCheckTool, set_voice: setVoiceTool },
    extensions: [createVoiceExtension()],
    extraApiHandler,
    onUpgrade,
    shell: {
      components: ["workbench-layout", "chat", "beats"],
      customDir: join(__dirname, "components"),
    },
  });

  const bootConv = await server.agent.root(ctx);
  const persistedDoc = await readVoiceDoc(server.agent.harness, bootConv.id, ctx);
  if (!opts.voice) {
    const storedVoice = persistedDoc.voice ? resolveVoiceName(persistedDoc.voice) : undefined;
    if (storedVoice) currentVoice = storedVoice.name;
  }
  // Clear any prior-process resumption handle so a server restart starts a fresh Live socket and hydrates from SQLite
  if (persistedDoc.resumptionHandle) {
    await updateVoiceDoc(
      bootConv,
      (d) => {
        d.resumptionHandle = "";
      },
      ctx,
    );
  }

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
  const runner = createSmokeRunner("Lab 31 (Live dual-brain)");
  let holdReached = false;
  let onHoldReached: (() => void) | undefined;
  let releaseHold: (() => void) | undefined;

  const models = createFauxThinkerModels({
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

  const app = await startDualBrainServer({
    port: 0,
    live: false,
    modelSpec: FAUX_MODEL,
    models,
  });

  const wsUrl = app.server.url.replace(/^http/, "ws") + "/api/voice-live";

  try {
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
      const seen = events.slice(startIdx).map((e) => `${e.type}${e.role ? `(${String(e.role)})` : ""}`).join(", ");
      throw new Error(`Timed out waiting for WS event after index ${startIdx}; seen=[${seen}]`);
    };

    await runner.check("talker-streams-audio-and-transcripts", async () => {
      const start = events.length;
      const audioBefore = binaryChunks.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Hi there, how are you?" }));
      const out = await waitForEvent((e) => e.type === "talker_output", start);
      const done = await waitForEvent((e) => e.type === "turn_done", start);
      assert.ok(binaryChunks.length > audioBefore, "Talker must stream 24kHz PCM audio");
      assert.equal(
        events.slice(start, done.idx).some((e) => e.type === "non_blocking_call"),
        false,
        "Chitchat must not invoke Durable Thinker",
      );
      return `audioChunks=${binaryChunks.length - audioBefore} text="${String(out.event.text).slice(0, 40)}"`;
    });

    await runner.check("talker-turns-mirrored-to-chat", async () => {
      const stateRes = await fetch(`${app.server.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as {
        messages: Array<{ role: string; text?: string }>;
      };
      assert.ok(
        state.messages.some((m) => m.role === "user" && m.text === "Hi there, how are you?"),
        "Talker user turn must be mirrored to /api/state messages",
      );
      assert.ok(
        state.messages.some(
          (m) => m.role === "assistant" && (m.text ?? "").includes("Heard you loud and clear"),
        ),
        "Talker assistant reply must be mirrored to /api/state messages",
      );
      return `messages=${state.messages.length}`;
    });

    await runner.check("non-blocking-delegation-with-filler", async () => {
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "[HOLD] Please run project check." }));
      const filler = await waitForEvent((e) => e.type === "talker_output" && e.isFiller === true, start);
      if (!holdReached) {
        await new Promise<void>((resolve) => {
          onHoldReached = resolve;
        });
      }
      assert.equal(
        events.slice(start).some((e) => e.type === "thinker_done"),
        false,
        "Filler must arrive BEFORE Durable Thinker completes",
      );
      releaseHold?.();
      const thinkerDone = await waitForEvent((e) => e.type === "thinker_done", start);
      const finalOut = await waitForEvent(
        (e) => e.type === "talker_output" && e.isFiller !== true,
        thinkerDone.idx,
      );
      assert.ok(filler.idx < thinkerDone.idx, "Filler must precede thinker_done");
      assert.ok(String(finalOut.event.text).includes("Check passed"), "Talker must speak grounded Thinker result");

      const stateRes = await fetch(`${app.server.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as {
        messages: Array<{ role: string; text?: string }>;
      };
      const delegatedUsers = state.messages.filter(
        (m) => m.role === "user" && m.text === "[HOLD] Please run project check.",
      );
      assert.equal(delegatedUsers.length, 1, "Delegated prompt must appear exactly once in /api/state");
      assert.ok(
        state.messages.some((m) => m.role === "assistant" && (m.text ?? "").includes("Check passed")),
        "Grounded Thinker answer must appear in /api/state",
      );
      return `fillerIdx=${filler.idx} thinkerDoneIdx=${thinkerDone.idx}`;
    });

    await runner.check("session-resumption-persists-across-goaway", async () => {
      const latestHandleEvt = [...events]
        .reverse()
        .find((e) => e.type === "resumption_handle");
      assert.ok(latestHandleEvt, "Expected at least one resumption_handle event");
      const savedHandle = String(latestHandleEvt.handle);
      const start = events.length;
      ws.send(JSON.stringify({ type: "simulate_goaway" }));
      const goaway = await waitForEvent((e) => e.type === "goaway", start);
      const reconnected = await waitForEvent((e) => e.type === "ready", goaway.idx);
      assert.equal(reconnected.event.resumedFrom, savedHandle);
      return `resumedFrom=${String(reconnected.event.resumedFrom)}`;
    });

    await runner.check("barge-in-interrupts-both-brains", async () => {
      holdReached = false;
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "[HOLD] Run another deep check." }));
      if (!holdReached) {
        await new Promise<void>((resolve) => {
          onHoldReached = resolve;
        });
      }
      ws.send(JSON.stringify({ type: "barge_in" }));
      const interrupted = await waitForEvent((e) => e.type === "interrupt" && e.source === "barge_in", start);
      releaseHold?.();
      assert.equal(interrupted.event.bargeIns, 1);

      const statusRes = await fetch(`${app.server.url}/api/voice-live/status`);
      const status = (await statusRes.json()) as { voice: { bargeIns: number } };
      assert.equal(status.voice.bargeIns, 1);
      return `bargeIns=${status.voice.bargeIns} (Talker + Thinker aborted)`;
    });

    await runner.check("chat-turns-sync-into-live-talker", async () => {
      const start = events.length;
      const chatRes = await fetch(`${app.server.url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Remember my favorite color is cobalt." }),
      });
      assert.equal(chatRes.status, 202);
      const userSync = await waitForEvent((e) => e.type === "memory_synced" && e.role === "user", start);
      const modelSync = await waitForEvent((e) => e.type === "memory_synced" && e.role === "model", start);
      assert.ok(String(userSync.event.text).includes("cobalt"), "Chat user turn must sync to Talker");
      assert.ok(String(modelSync.event.text).length > 0, "Chat assistant reply must sync to Talker");
      return "Chat user & assistant turns pushed via clientContent";
    });

    await runner.check("voice-selector-and-self-update-tool", async () => {
      const uiStart = events.length;
      ws.send(JSON.stringify({ type: "set_voice", voice: "Sulafat" }));
      const uiEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "ui", uiStart);
      assert.equal(uiEvt.event.voice, "Sulafat");
      const uiReady = await waitForEvent((e) => e.type === "ready" && e.voice === "Sulafat", uiEvt.idx);
      assert.equal(uiReady.event.voice, "Sulafat");
      const hydratedEvt = await waitForEvent((e) => e.type === "memory_hydrated", uiReady.idx);
      assert.ok(
        Number(hydratedEvt.event.turns) >= 2,
        `Expected >= 2 hydrated turns after voice switch, got ${String(hydratedEvt.event.turns)}`,
      );

      const toolStart = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Please switch your voice to Puck." }));
      await waitForEvent((e) => e.type === "non_blocking_call" && e.name === "set_voice", toolStart);
      const toolEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "tool", toolStart);
      assert.equal(toolEvt.event.voice, "Puck");
      await waitForEvent((e) => e.type === "ready" && e.voice === "Puck", toolEvt.idx);

      const statusRes = await fetch(`${app.server.url}/api/voice-live/status`);
      assert.equal(statusRes.status, 200);
      const status = (await statusRes.json()) as {
        currentVoice: string;
        voice: { voice: string };
        voices: unknown[];
      };
      assert.equal(status.currentVoice, "Puck");
      assert.equal(status.voice.voice, "Puck");
      assert.equal(status.voices.length, 30);

      // Asking to switch to the already-active voice must NOT reconnect or emit voice_changed again
      const sameVoiceStart = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Please switch your voice to Puck." }));
      await waitForEvent((e) => e.type === "non_blocking_call" && e.name === "set_voice", sameVoiceStart);
      await new Promise((r) => setTimeout(r, 150));
      const sameSlice = events.slice(sameVoiceStart);
      assert.equal(
        sameSlice.some((e) => e.type === "voice_changed" || e.type === "ready"),
        false,
        "Setting the already-active voice must not reconnect or emit voice_changed",
      );

      return `ui=Sulafat -> tool=${status.currentVoice} (${status.voices.length} voices, idempotent)`;
    });

    await runner.check("sqlite-persists-memory-and-voice-across-restart", async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "lab31-sqlite-"));
      const dbPath = join(tmpDir, "agent.sqlite");
      try {
        const modelsA = createFauxThinkerModels();
        const srvA = await startDualBrainServer({
          port: 0,
          live: false,
          dbPath,
          modelSpec: FAUX_MODEL,
          models: modelsA,
        });
        try {
          const evA: Array<{ type: string; [k: string]: unknown }> = [];
          const wsA = new WebSocket(srvA.server.url.replace(/^http/, "ws") + "/api/voice-live");
          await new Promise<void>((resolveReady, rejectReady) => {
            const t = setTimeout(() => rejectReady(new Error("wsA ready timeout")), 5000);
            wsA.onmessage = (ev) => {
              if (typeof ev.data !== "string") return;
              const p = JSON.parse(ev.data) as { type: string; [k: string]: unknown };
              evA.push(p);
              if (p.type === "ready") {
                clearTimeout(t);
                resolveReady();
              }
            };
          });
          wsA.send(JSON.stringify({ type: "set_voice", voice: "Sulafat" }));
          await new Promise<void>((resolveSwitch, rejectSwitch) => {
            const deadline = Date.now() + 4000;
            const poll = () => {
              if (evA.some((e) => e.type === "ready" && e.voice === "Sulafat")) return resolveSwitch();
              if (Date.now() > deadline) return rejectSwitch(new Error("wsA Sulafat timeout"));
              setTimeout(poll, 20);
            };
            poll();
          });
          wsA.send(JSON.stringify({ type: "utterance", text: "My dog is named Pixel." }));
          await new Promise<void>((resolveTurn, rejectTurn) => {
            const deadline = Date.now() + 4000;
            const poll = () => {
              if (evA.some((e) => e.type === "turn_done")) return resolveTurn();
              if (Date.now() > deadline) return rejectTurn(new Error("wsA turn_done timeout"));
              setTimeout(poll, 20);
            };
            poll();
          });
          wsA.close();
        } finally {
          await srvA.close();
        }

        const modelsB = createFauxThinkerModels();
        const srvB = await startDualBrainServer({
          port: 0,
          live: false,
          dbPath,
          modelSpec: FAUX_MODEL,
          models: modelsB,
        });
        try {
          const evB: Array<{ type: string; [k: string]: unknown }> = [];
          const wsB = new WebSocket(srvB.server.url.replace(/^http/, "ws") + "/api/voice-live");
          await new Promise<void>((resolveBoot, rejectBoot) => {
            const deadline = Date.now() + 5000;
            const timer = setInterval(() => {
              if (Date.now() > deadline) {
                clearInterval(timer);
                rejectBoot(new Error("wsB hydration timeout"));
              }
            }, 50);
            wsB.onmessage = (ev) => {
              if (typeof ev.data !== "string") return;
              const p = JSON.parse(ev.data) as { type: string; [k: string]: unknown };
              evB.push(p);
              const r = evB.find((e) => e.type === "ready");
              const h = evB.find((e) => e.type === "memory_hydrated");
              if (r && h) {
                clearInterval(timer);
                resolveBoot();
              }
            };
          });
          const readyB = evB.find((e) => e.type === "ready")!;
          const hydratedB = evB.find((e) => e.type === "memory_hydrated")!;
          assert.equal(readyB.voice, "Sulafat");
          assert.equal(readyB.persisted, true);
          assert.ok(Number(hydratedB.turns) >= 2);
          wsB.close();
          return `restarted voice=${String(readyB.voice)} hydratedTurns=${String(hydratedB.turns)}`;
        } finally {
          await srvB.close();
        }
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    });

    await runner.check("substrate-component-served", async () => {
      const manRes = await fetch(`${app.server.url}/shell/manifest.json`);
      const manifest = (await manRes.json()) as { entries: Array<{ id: string }> };
      assert.ok(manifest.entries.some((e) => e.id === "custom:voice-dual-brain"));
      const compRes = await fetch(`${app.server.url}/shell/custom/voice-dual-brain.js`);
      assert.equal(compRes.status, 200);
      return "custom:voice-dual-brain mounted & served";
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
    live: { type: "boolean", default: false },
    port: { type: "string", default: "7493" },
    voice: { type: "string" },
    db: { type: "string" },
    ephemeral: { type: "boolean", default: false },
    model: { type: "string" },
  },
});

if (values.smoke) {
  await runSmoke();
} else {
  const models = values.model ? getPiModels() : createFauxThinkerModels();
  const dbPath = values.ephemeral
    ? undefined
    : resolve(values.db ?? join(__dirname, "../../.umwelten/lab-31-voice/agent.sqlite"));
  const app = await startDualBrainServer({
    port: Number(values.port),
    live: values.live,
    voice: values.voice,
    dbPath,
    modelSpec: values.model,
    models,
  });
  console.log(`Lab 31 (Dual-Brain Live Voice) listening on ${app.server.url}/shell/`);
  console.log(`Dual-Brain WebSocket: ${app.server.url.replace(/^http/, "ws")}/api/voice-live`);
  console.log(`Durable Storage: ${dbPath ?? "in-memory (--ephemeral)"}`);
  process.on("SIGINT", async () => {
    await app.close();
    process.exit(0);
  });
}
