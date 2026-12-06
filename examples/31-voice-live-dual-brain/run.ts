/**
 * Lab 31: Dual-Brain Native Speech-to-Speech (`gemini-3.8-live`) + DurableAgent (`NON_BLOCKING` Tools).
 *
 * Uses `@umwelten/voice`'s `createDualBrainLiveBridge` for Fast Talker S2S audio,
 * `NON_BLOCKING` delegation to `DurableAgent`, `sessionResumption` persistence
 * across `goAway`, chitchat mirroring (`VoiceMetaEntry`), and tool-safe barge-in.
 *
 *   pnpm exec tsx examples/31-voice-live-dual-brain/run.ts          # :7493 + /shell/
 *   pnpm exec tsx examples/31-voice-live-dual-brain/run.ts --smoke  # offline verification, exit 0
 *   dotenvx run -- pnpm exec tsx examples/31-voice-live-dual-brain/run.ts --live --model google:gemini-4-hydrogen
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { serveAgent, type RunningAgentServer } from "@umwelten/agent";
import { getPiModels, tool } from "@umwelten/pi";
import { createDualBrainLiveBridge, VoiceMetaEntry } from "@umwelten/voice";
import { z } from "zod";
import { createSmokeRunner, modelsWithFaux } from "../_shared/lab-harness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ctx = BACKGROUND_CONTEXT;
const FAUX_MODEL = "faux-dual-brain:thinker";

function createFauxThinkerModels(options?: {
  onTurnHold?: (signal?: AbortSignal) => Promise<void>;
}): MutableModels {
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
    const lastUser =
      context.messages
        .filter((m) => m.role === "user")
        .map((m) => contentText(m.content))
        .at(-1) ?? "";

    if (lastUser.includes("[HOLD_TOOL]")) {
      const call = fauxToolCall("run_project_check", { target: "slow-workspace" }, { id: `chk-${++seq}` });
      return fauxAssistantMessage([fauxText("Running slow project check. "), call], {
        stopReason: "toolUse",
      });
    }

    if (lastUser.includes("[HOLD") && options?.onTurnHold) {
      await options.onTurnHold(streamOpts?.signal);
    }

    const call = fauxToolCall("run_project_check", { target: "workspace" }, { id: `chk-${++seq}` });
    return fauxAssistantMessage([fauxText("Running durable project check. "), call], {
      stopReason: "toolUse",
    });
  };

  faux.setResponses([brain]);
  return modelsWithFaux(faux);
}

async function startDualBrainServer(opts: {
  port: number;
  live: boolean;
  voice?: string;
  dbPath?: string;
  modelSpec?: string;
  models?: MutableModels;
  onSlowToolStart?: (release: () => void) => void;
  onSlowToolDone?: () => void;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  let server!: RunningAgentServer;
  let storage: Storage;
  if (opts.dbPath) {
    await mkdir(dirname(opts.dbPath), { recursive: true });
    storage = await openNodeSqliteStorage(opts.dbPath);
  } else {
    storage = new MemoryStorage();
  }

  const bridge = createDualBrainLiveBridge({
    getAgent: () => server.agent,
    live: opts.live,
    initialVoice: opts.voice,
    persisted: Boolean(opts.dbPath),
    dbPath: opts.dbPath ?? null,
    prototype: "31-voice-live-dual-brain",
    ctx,
  });

  const runProjectCheckTool = tool({
    description: "Run a durable verification check across the project.",
    inputSchema: z.object({ target: z.string() }),
    execute: async ({ target }, { abortSignal }) => {
      if (target === "slow-workspace" && opts.onSlowToolStart) {
        await new Promise<void>((resolve, reject) => {
          opts.onSlowToolStart!(resolve);
          abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
        opts.onSlowToolDone?.();
      }
      return { target, passed: true, tests: 12, durationMs: 42 };
    },
  });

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
    tools: { ...bridge.tools, run_project_check: runProjectCheckTool },
    extensions: [bridge.extension],
    extraApiHandler: bridge.extraApiHandler,
    onUpgrade: bridge.onUpgrade,
    shell: {
      components: ["workbench-layout", "chat", "beats"],
      customDir: bridge.shellCustomDir,
    },
  });

  await bridge.initialize();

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
  const runner = createSmokeRunner("Lab 31 (Live dual-brain)");
  let holdReached = false;
  let onHoldReached: (() => void) | undefined;
  let releaseHold: (() => void) | undefined;

  let slowToolStarted = false;
  let onSlowToolStarted: (() => void) | undefined;
  let releaseSlowTool: (() => void) | undefined;
  let slowToolDone = false;

  const models = createFauxThinkerModels({
    onTurnHold: (signal) =>
      new Promise<void>((resolve) => {
        holdReached = true;
        onHoldReached?.();
        releaseHold = resolve;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
  });

  const app = await startDualBrainServer({
    port: 0,
    live: false,
    modelSpec: FAUX_MODEL,
    models,
    onSlowToolStart(release) {
      slowToolStarted = true;
      releaseSlowTool = release;
      onSlowToolStarted?.();
    },
    onSlowToolDone() {
      slowToolDone = true;
    },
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
      assert.ok(binaryChunks.length > audioBefore);
      assert.equal(events.slice(start, done.idx).some((e) => e.type === "non_blocking_call"), false);
      return `audioChunks=${binaryChunks.length - audioBefore} text="${String(out.event.text).slice(0, 40)}"`;
    });

    await runner.check("talker-turns-mirrored-to-chat", async () => {
      const stateRes = await fetch(`${app.server.url}/api/state`);
      assert.equal(stateRes.status, 200);
      const state = (await stateRes.json()) as { messages: Array<{ role: string; text?: string }> };
      assert.ok(state.messages.some((m) => m.role === "user" && m.text === "Hi there, how are you?"));
      assert.ok(state.messages.some((m) => m.role === "assistant" && (m.text ?? "").includes("Heard you loud and clear")));

      const conv = await app.server.agent.root(ctx);
      const page = await conv.entries({ order: "ascending" }, 200, undefined, ctx);
      assert.ok(
        page.items.some((e) => VoiceMetaEntry.is(e) && e.data.event === "talker_chitchat"),
        "Pure Talker chitchat must emit VoiceMetaEntry(event: 'talker_chitchat')",
      );
      return `messages=${state.messages.length} (chitchat mirrored + VoiceMetaEntry)`;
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
      assert.equal(events.slice(start).some((e) => e.type === "thinker_done"), false);
      releaseHold?.();
      const thinkerDone = await waitForEvent((e) => e.type === "thinker_done", start);
      const finalOut = await waitForEvent((e) => e.type === "talker_output" && e.isFiller !== true, thinkerDone.idx);
      assert.ok(filler.idx < thinkerDone.idx);
      assert.ok(String(finalOut.event.text).includes("Check passed"));
      return `fillerIdx=${filler.idx} thinkerDoneIdx=${thinkerDone.idx}`;
    });

    await runner.check("session-resumption-persists-across-goaway", async () => {
      const latestHandleEvt = [...events].reverse().find((e) => e.type === "resumption_handle");
      assert.ok(latestHandleEvt);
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

    await runner.check("barge-in-preserves-running-durable-tool", async () => {
      const start = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "[HOLD_TOOL] Run slow check." }));
      if (!slowToolStarted) {
        await new Promise<void>((resolve) => {
          onSlowToolStarted = resolve;
        });
      }
      await new Promise((r) => setTimeout(r, 40));
      ws.send(JSON.stringify({ type: "barge_in", spokenChars: 18 }));
      const interrupted = await waitForEvent((e) => e.type === "interrupt" && e.source === "barge_in", start);
      assert.equal(interrupted.event.aborted, false);
      assert.equal(interrupted.event.toolPreserved, true);
      assert.equal(interrupted.event.bargeIns, 1, "bargeIns must stay 1 while tool is preserved");
      assert.equal(slowToolDone, false);

      releaseSlowTool?.();
      await waitForEvent((e) => e.type === "thinker_done", interrupted.idx);
      assert.equal(slowToolDone, true);

      const conv = await app.server.agent.root(ctx);
      const page = await conv.entries({ order: "ascending" }, 200, undefined, ctx);
      assert.ok(
        page.items.some((e) => VoiceMetaEntry.is(e) && e.data.event === "barge_in_tool_preserved"),
        "VoiceMetaEntry must record barge_in_tool_preserved",
      );
      return "Talker interrupted; running run_project_check preserved";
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
      assert.ok(String(userSync.event.text).includes("cobalt"));
      assert.ok(String(modelSync.event.text).length > 0);
      return "Chat user & assistant turns pushed via clientContent";
    });

    await runner.check("voice-selector-and-self-update-tool", async () => {
      const uiStart = events.length;
      ws.send(JSON.stringify({ type: "set_voice", voice: "Sulafat" }));
      const uiEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "ui", uiStart);
      assert.equal(uiEvt.event.voice, "Sulafat");
      const uiReady = await waitForEvent((e) => e.type === "ready" && e.voice === "Sulafat", uiEvt.idx);
      const hydratedEvt = await waitForEvent((e) => e.type === "memory_hydrated", uiReady.idx);
      assert.ok(Number(hydratedEvt.event.turns) >= 2);

      const toolStart = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Please switch your voice to Puck." }));
      await waitForEvent((e) => e.type === "non_blocking_call" && e.name === "set_voice", toolStart);
      const toolEvt = await waitForEvent((e) => e.type === "voice_changed" && e.source === "tool", toolStart);
      assert.equal(toolEvt.event.voice, "Puck");
      await waitForEvent((e) => e.type === "ready" && e.voice === "Puck", toolEvt.idx);

      const statusRes = await fetch(`${app.server.url}/api/voice-live/status`);
      const status = (await statusRes.json()) as { currentVoice: string; voice: { voice: string }; voices: unknown[] };
      assert.equal(status.currentVoice, "Puck");
      assert.equal(status.voice.voice, "Puck");
      assert.equal(status.voices.length, 30);
      return `ui=Sulafat -> tool=${status.currentVoice} (${status.voices.length} voices)`;
    });

    await runner.check("sqlite-persists-memory-and-voice-across-restart", async () => {
      const tmpDir = await mkdtemp(join(tmpdir(), "lab31-sqlite-"));
      const dbPath = join(tmpDir, "agent.sqlite");
      try {
        const srvA = await startDualBrainServer({
          port: 0,
          live: false,
          dbPath,
          modelSpec: FAUX_MODEL,
          models: createFauxThinkerModels(),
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

        const srvB = await startDualBrainServer({
          port: 0,
          live: false,
          dbPath,
          modelSpec: FAUX_MODEL,
          models: createFauxThinkerModels(),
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
              if (evB.some((e) => e.type === "ready") && evB.some((e) => e.type === "memory_hydrated")) {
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
      const workletRes = await fetch(`${app.server.url}/api/voice/audio-worklets.js`);
      assert.equal(workletRes.status, 200);
      return "custom:voice-dual-brain + audio-worklets.js served";
    });

    ws.close();
  } finally {
    releaseHold?.();
    releaseSlowTool?.();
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
