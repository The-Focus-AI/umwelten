/**
 * Lab 29: Cascaded Streaming Voice Agent (`AudioWorklet` -> STT -> `DurableAgent` `LiveDoc` -> `SpeakabilityChunker` -> TTS).
 *
 *   pnpm exec tsx examples/29-voice-cascaded-stream/run.ts          # :7491 + /shell/, offline mock STT/TTS & streaming faux LLM
 *   pnpm exec tsx examples/29-voice-cascaded-stream/run.ts --smoke  # offline verification (clauses, code summary, tool-safe barge-in)
 *   dotenvx run -- pnpm exec tsx examples/29-voice-cascaded-stream/run.ts --stt deepgram --tts elevenlabs --model google:gemini-4-hydrogen
 */

import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { serveAgent, type RunningAgentServer } from "@umwelten/agent";
import { getPiModels, tool, type ExecutableTool } from "@umwelten/pi";
import {
  createCascadedVoiceBridge,
  extractNewTranscriptTurn,
  GEMINI_VOICES,
  makePcmTone,
  VoiceMetaEntry,
  type SttKind,
  type TtsKind,
} from "@umwelten/voice";
import { z } from "zod";
import { createSmokeRunner, modelsWithFaux } from "../_shared/lab-harness.js";

const ctx = BACKGROUND_CONTEXT;
const FAUX_MODEL = "faux-voice-cascaded:talker";

function createFauxVoiceModels(options?: {
  onTurnHold?: (signal?: AbortSignal) => Promise<void>;
}): MutableModels {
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
      return fauxAssistantMessage(`Tool result ready: ${contentText(last.content)}`);
    }
    const lastUser =
      context.messages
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

    if (lastUser.includes("[HOLD_TOOL_FOR_BARGE_IN]")) {
      const call = fauxToolCall("lookup_status", { service: "cascaded-voice" }, { id: `chk-${++seq}` });
      return fauxAssistantMessage([fauxText("Checking status. "), call], {
        stopReason: "toolUse",
      });
    }

    if (lastUser.includes("[HOLD_FOR_BARGE_IN]")) {
      if (options?.onTurnHold) {
        await options.onTurnHold(streamOpts?.signal);
      }
      return fauxAssistantMessage(
        "Starting a very long spoken explanation about streaming durability. " +
          "First sentence streams immediately while the rest is still generating.",
      );
    }

    if (/code|typescript|snippet/i.test(lastUser)) {
      return fauxAssistantMessage(
        "Here is the streaming handler for the voice bridge.\n\n" +
          '```ts\nexport const secretCodeToken = "DO_NOT_READ_ALOUD";\nconst x = await conv.abort(ctx);\n```\n\n' +
          "The code block stays in chat while speech stays concise.",
      );
    }

    return fauxAssistantMessage(
      "Cascaded voice streaming is active. " +
        "Your spoken input commits to the durable ledger, and each clause streams out to TTS in real time!",
    );
  };

  faux.setResponses([brain]);
  return modelsWithFaux(faux);
}

async function startCascadedServer(opts: {
  port: number;
  sttKind: SttKind;
  ttsKind: TtsKind;
  voice?: string;
  modelSpec?: string;
  models?: MutableModels;
  extraTools?: Record<string, ExecutableTool<any, any>>;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  let server!: RunningAgentServer;

  const bridge = createCascadedVoiceBridge({
    getAgent: () => server.agent,
    sttKind: opts.sttKind,
    ttsKind: opts.ttsKind,
    initialVoice: opts.voice,
    prototype: "29-voice-cascaded-stream",
    ctx,
  });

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
    tools: { ...bridge.tools, ...opts.extraTools },
    extensions: [bridge.extension],
    extraApiHandler: bridge.extraApiHandler,
    onUpgrade: bridge.onUpgrade,
    shell: {
      components: ["workbench-layout", "chat", "beats"],
      customDir: bridge.shellCustomDir,
    },
  });

  return {
    server,
    async close() {
      bridge.close();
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

  let toolStarted = false;
  let onToolStarted: (() => void) | undefined;
  let releaseTool: (() => void) | undefined;
  let toolCompleted = false;

  const models = createFauxVoiceModels({
    onTurnHold: (signal) =>
      new Promise<void>((resolve) => {
        holdReached = true;
        onHoldReached?.();
        releaseHold = resolve;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
  });

  const app = await startCascadedServer({
    port: 0,
    sttKind: "mock",
    ttsKind: "mock",
    modelSpec: FAUX_MODEL,
    models,
    extraTools: {
      lookup_status: tool({
        description: "Slow durable status check",
        inputSchema: z.object({ service: z.string() }),
        execute: async ({ service }, { abortSignal }) => {
          await new Promise<void>((resolve, reject) => {
            toolStarted = true;
            onToolStarted?.();
            releaseTool = resolve;
            abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
          });
          toolCompleted = true;
          return { service, healthy: true };
        },
      }),
    },
  });

  const wsUrl = app.server.url.replace(/^http/, "ws") + "/api/voice";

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
      assert.ok(clauses.some((c) => c.includes("code block")), `Expected code summary clause`);
      assert.ok(clauses.every((c) => !c.includes("DO_NOT_READ_ALOUD")), "Raw code must never be sent to TTS");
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

      const statusRes = await fetch(`${app.server.url}/api/voice/status`);
      const status = (await statusRes.json()) as { voice: { bargeIns: number; lastSpokenChars: number } };
      assert.equal(status.voice.bargeIns, 1);
      assert.equal(status.voice.lastSpokenChars, 42);
      return `bargeIns=${status.voice.bargeIns} lastSpokenChars=${status.voice.lastSpokenChars}`;
    });

    await runner.check("tool-safe-barge-in-preserves-running-tool", async () => {
      await new Promise((r) => setTimeout(r, 450));
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "[HOLD_TOOL_FOR_BARGE_IN] Check status." }));
      if (!toolStarted) {
        await new Promise<void>((resolve) => {
          onToolStarted = resolve;
        });
      }
      await new Promise((r) => setTimeout(r, 40));
      ws.send(
        JSON.stringify({
          type: "barge_in",
          spokenChars: 15,
          interruptingText: "Also keep it brief",
        }),
      );
      const interrupted = await waitForEvent((e) => e.type === "interrupt", start);
      assert.equal(interrupted.event.aborted, false);
      assert.equal(interrupted.event.action, "steered-around-tool");
      assert.equal(interrupted.event.bargeIns, 1, "bargeIns must not increment when tool is preserved");
      assert.equal(toolCompleted, false);

      releaseTool?.();
      await waitForEvent((e) => e.type === "turn_done", interrupted.idx);
      assert.equal(toolCompleted, true);

      const conv = await app.server.agent.root(ctx);
      const page = await conv.entries({ order: "ascending" }, 200, undefined, ctx);
      assert.ok(
        page.items.some((e) => VoiceMetaEntry.is(e) && e.data.event === "barge_in_tool_preserved"),
        "VoiceMetaEntry must record barge_in_tool_preserved",
      );
      return "tool completed without abort; steered interrupting utterance";
    });

    await runner.check("shared-durable-ledger-with-chat", async () => {
      const stateRes = await fetch(`${app.server.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { messages: Array<{ role: string; text: string }> };
      assert.ok(state.messages.some((m) => m.role === "user" && m.text.includes("Hello voice bridge!")));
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
      assert.ok(sttStage.idx < done.idx);
      return "binary 16kHz PCM -> mock-stt -> turn_done";
    });

    await runner.check("barge-in-while-browser-playing-after-llm-done", async () => {
      await new Promise((r) => setTimeout(r, 450));
      const start = events.length;
      ws.send(JSON.stringify({ type: "playback_state", active: true }));
      const voicedFrame = makePcmTone(260, 40, 16000, 0.05);
      for (let i = 0; i < 4; i++) ws.send(voicedFrame);
      const interrupted = await waitForEvent(
        (e) => e.type === "interrupt" && e.reason === "stt-start-of-turn",
        start,
      );
      const silentFrame = Buffer.alloc(1280);
      for (let i = 0; i < 12; i++) ws.send(silentFrame);
      await waitForEvent((e) => e.type === "turn_done", interrupted.idx);
      return `bargeIns=${interrupted.event.bargeIns} (duplex over playback)`;
    });

    await runner.check("cumulative-stt-prefix-sliced", () => {
      const t1 = extractNewTranscriptTurn("", "All right, can you hear me?");
      assert.equal(t1, "All right, can you hear me?");
      const t2 = extractNewTranscriptTurn(t1, "All right, can you hear me? What tools do you have installed?");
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
      const toolEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "tool", toolStart);
      assert.equal(toolEvt.event.voice, "Puck");
      await waitForEvent((e) => e.type === "turn_done", toolStart);

      const statusRes = await fetch(`${app.server.url}/api/voice/status`);
      const status = (await statusRes.json()) as { currentVoice: string; voice: { voice: string }; voices: unknown[] };
      assert.equal(status.currentVoice, "Puck");
      assert.equal(status.voice.voice, "Puck");
      assert.equal(status.voices.length, 30);
      return `ui=Sulafat -> tool=${status.currentVoice} (${status.voices.length} voices)`;
    });

    await runner.check("substrate-component-served", async () => {
      const manRes = await fetch(`${app.server.url}/shell/manifest.json`);
      assert.equal(manRes.status, 200);
      const manifest = (await manRes.json()) as { entries: Array<{ id: string }> };
      assert.ok(manifest.entries.some((e) => e.id === "custom:voice-cascaded"));
      const compRes = await fetch(`${app.server.url}/shell/custom/voice-cascaded.js`);
      assert.equal(compRes.status, 200);
      const workletRes = await fetch(`${app.server.url}/api/voice/audio-worklets.js`);
      assert.equal(workletRes.status, 200);
      return "custom:voice-cascaded + audio-worklets.js served";
    });

    ws.close();
  } finally {
    releaseHold?.();
    releaseTool?.();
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
