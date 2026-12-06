/**
 * Lab 30: Managed Bidirectional Voice Edge -> DurableAgent BYO-LLM Bridge.
 *
 * Exposes an OpenAI-compatible `POST /api/v1/chat/completions` (streaming SSE +
 * non-streaming) on `serveAgent({ extraApiHandler })` via `@umwelten/voice`'s
 * `createByoLlmVoiceBridge` so ElevenLabs Agents, Deepgram Voice Agent API, or
 * Vapi own WebRTC/VAD/TTS while `DurableAgent` owns memory, tools, and SQLite.
 *
 *   pnpm exec tsx examples/30-voice-byo-llm-bridge/run.ts          # :7492 + /shell/
 *   pnpm exec tsx examples/30-voice-byo-llm-bridge/run.ts --smoke  # offline verification, exit 0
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
import { getPiModels, tool } from "@umwelten/pi";
import { createByoLlmVoiceBridge, VoiceMetaEntry } from "@umwelten/voice";
import { z } from "zod";
import { createSmokeRunner, modelsWithFaux } from "../_shared/lab-harness.js";

const ctx = BACKGROUND_CONTEXT;
const FAUX_MODEL = "faux-byo-edge:assistant";

function createFauxByoModels(options?: {
  onTurnHold?: (signal?: AbortSignal) => Promise<void>;
}): MutableModels {
  const [provider, id] = FAUX_MODEL.split(":") as [string, string];
  const faux = fauxProvider({
    provider,
    models: [{ id }],
    tokensPerSecond: 45,
    tokenSize: { min: 3, max: 6 },
  });

  let callSeq = 0;
  const brain: FauxResponseFactory = async (context, streamOpts) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(
        `Status check complete: ${contentText(last.content)}. Everything is healthy.`,
      );
    }

    const lastUser =
      context.messages
        .filter((m) => m.role === "user")
        .map((m) => contentText(m.content))
        .at(-1) ?? "";

    if (lastUser.includes("[HOLD_FOR_DISCONNECT]")) {
      if (options?.onTurnHold) {
        await options.onTurnHold(streamOpts?.signal);
      }
      return fauxAssistantMessage(
        "This response is intentionally slow so the managed voice edge can drop the HTTP stream to simulate user barge-in.",
      );
    }

    if (lastUser.includes("[HOLD_TOOL_FOR_DISCONNECT]")) {
      const call = fauxToolCall("slow_lookup_status", { service: "edge-voice" }, { id: `edge-${++callSeq}` });
      return fauxAssistantMessage([fauxText("Running slow lookup. "), call], {
        stopReason: "toolUse",
      });
    }

    if (/status|check|lookup/i.test(lastUser)) {
      const call = fauxToolCall("lookup_status", { service: "edge-voice" }, { id: `edge-${++callSeq}` });
      return fauxAssistantMessage([fauxText("Checking service status. "), call], {
        stopReason: "toolUse",
      });
    }

    return fauxAssistantMessage(
      "Connected through the custom LLM bridge. Your voice platform handles WebRTC and TTS while DurableAgent handles memory and tools.",
    );
  };

  faux.setResponses([brain]);
  return modelsWithFaux(faux);
}

async function startByoBridgeServer(opts: {
  port: number;
  modelSpec?: string;
  models?: MutableModels;
  onSlowToolStart?: (release: () => void) => void;
  onSlowToolDone?: () => void;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  let server!: RunningAgentServer;

  const bridge = createByoLlmVoiceBridge({
    getAgent: () => server.agent,
    defaultModel: model,
    prototype: "30-voice-byo-llm-bridge",
    getPublicUrl: () => server.url,
    ctx,
  });

  const lookupStatusTool = tool({
    description: "Check live operational status of an internal service.",
    inputSchema: z.object({ service: z.string() }),
    execute: async ({ service }) => ({
      service,
      healthy: true,
      activeWorkers: 3,
      checkedAt: new Date().toISOString(),
    }),
  });

  const slowLookupStatusTool = tool({
    description: "Slow durable operational status check (survives HTTP stream disconnect).",
    inputSchema: z.object({ service: z.string() }),
    execute: async ({ service }, { abortSignal }) => {
      await new Promise<void>((resolve, reject) => {
        opts.onSlowToolStart?.(resolve);
        abortSignal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
      opts.onSlowToolDone?.();
      return { service, healthy: true, survivedDisconnect: true };
    },
  });

  server = await serveAgent({
    id: "voice-byo-llm-bridge",
    name: "BYO-LLM Voice Edge Bridge",
    description: "Lab 30: OpenAI-compatible SSE endpoint for managed bidirectional voice edges",
    port: opts.port,
    storage: new MemoryStorage(),
    models,
    model,
    instructions: "You are a concise voice agent answering via a bidirectional voice edge.",
    tools: {
      lookup_status: lookupStatusTool,
      slow_lookup_status: slowLookupStatusTool,
    },
    extensions: [bridge.extension],
    extraApiHandler: bridge.extraApiHandler,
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
  const runner = createSmokeRunner("Lab 30 (BYO-LLM bridge)");
  let holdReached = false;
  let onHoldReached: (() => void) | undefined;
  let releaseHold: (() => void) | undefined;

  let slowToolStarted = false;
  let onSlowToolStarted: (() => void) | undefined;
  let releaseSlowTool: (() => void) | undefined;
  let slowToolDone = false;

  const models = createFauxByoModels({
    onTurnHold: (signal) =>
      new Promise<void>((resolve) => {
        holdReached = true;
        onHoldReached?.();
        releaseHold = resolve;
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
  });

  const app = await startByoBridgeServer({
    port: 0,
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

  try {
    const endpoint = `${app.server.url}/api/v1/chat/completions`;

    await runner.check("sse-streams-openai-chunks", async () => {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: FAUX_MODEL,
          stream: true,
          messages: [{ role: "user", content: "Explain how the voice bridge works." }],
        }),
      });
      assert.equal(res.status, 200);
      assert.match(String(res.headers.get("content-type")), /text\/event-stream/);
      const raw = await res.text();
      assert.ok(raw.includes("data: [DONE]"), "SSE stream must terminate with [DONE]");
      const contentChunks = raw
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)) as { choices: Array<{ delta: { content?: string } }> })
        .map((c) => c.choices[0]?.delta?.content ?? "")
        .filter(Boolean);
      assert.ok(contentChunks.length >= 2);
      return `chunks=${contentChunks.length} text="${contentChunks.join("").slice(0, 45)}..."`;
    });

    await runner.check("durable-tool-runs-behind-byo-llm", async () => {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: FAUX_MODEL,
          stream: true,
          messages: [{ role: "user", content: "Check the edge-voice status please." }],
        }),
      });
      const raw = await res.text();
      const joined = raw
        .split("\n")
        .filter((l) => l.startsWith("data: {"))
        .map((l) => JSON.parse(l.slice(6)) as { choices: Array<{ delta: { content?: string } }> })
        .map((c) => c.choices[0]?.delta?.content ?? "")
        .join("");
      assert.ok(joined.includes("healthy"));
      assert.ok(joined.includes("Everything is healthy."));
      const stateRes = await fetch(`${app.server.url}/api/state`);
      const state = (await stateRes.json()) as { messages: Array<{ role: string; toolName?: string }> };
      assert.ok(state.messages.some((m) => m.role === "tool" && m.toolName === "lookup_status"));
      return "tool=lookup_status committed & grounded";
    });

    await runner.check("client-disconnect-triggers-durable-abort", async () => {
      const ac = new AbortController();
      const fetchPromise = fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: FAUX_MODEL,
          stream: true,
          messages: [{ role: "user", content: "[HOLD_FOR_DISCONNECT] Keep talking slowly." }],
        }),
        signal: ac.signal,
      });

      const res = await fetchPromise;
      const reader = res.body!.getReader();
      await reader.read();
      if (!holdReached) {
        await new Promise<void>((resolve) => {
          onHoldReached = resolve;
        });
      }
      ac.abort();
      await reader.cancel().catch(() => {});

      const deadline = Date.now() + 5000;
      let bargeIns = 0;
      while (Date.now() < deadline) {
        const cfgRes = await fetch(`${app.server.url}/api/voice-edge/configs`);
        const cfg = (await cfgRes.json()) as { voice: { bargeIns: number } };
        if (cfg.voice.bargeIns >= 1) {
          bargeIns = cfg.voice.bargeIns;
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      releaseHold?.();
      assert.equal(bargeIns, 1, "HTTP disconnect must trigger conv.abort() and increment bargeIns");
      const conv = await app.server.agent.root(ctx);
      await conv.waitForIdle(ctx);
      return `bargeIns=${bargeIns} (HTTP abort -> conv.abort)`;
    });

    await runner.check("disconnect-during-running-tool-preserves-tool", async () => {
      const ac = new AbortController();
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: FAUX_MODEL,
          stream: true,
          messages: [{ role: "user", content: "[HOLD_TOOL_FOR_DISCONNECT] Check slow status." }],
        }),
        signal: ac.signal,
      });
      const reader = res.body!.getReader();
      await reader.read();
      if (!slowToolStarted) {
        await new Promise<void>((resolve) => {
          onSlowToolStarted = resolve;
        });
      }
      await new Promise((r) => setTimeout(r, 40));
      ac.abort();
      await reader.cancel().catch(() => {});

      // Allow disconnect handler to inspect LiveDoc and preserve the running tool.
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(slowToolDone, false, "Running durable tool must not be aborted on disconnect");
      releaseSlowTool?.();

      const conv = await app.server.agent.root(ctx);
      await conv.waitForIdle(ctx);
      assert.equal(slowToolDone, true, "Preserved durable tool must complete cleanly");

      const cfgRes = await fetch(`${app.server.url}/api/voice-edge/configs`);
      const cfg = (await cfgRes.json()) as { voice: { bargeIns: number } };
      assert.equal(cfg.voice.bargeIns, 1, "bargeIns must stay 1 when tool was preserved");

      const page = await conv.entries({ order: "ascending" }, 200, undefined, ctx);
      assert.ok(
        page.items.some((e) => VoiceMetaEntry.is(e) && e.data.event === "barge_in_tool_preserved"),
        "VoiceMetaEntry must record barge_in_tool_preserved",
      );
      return "slow_lookup_status survived disconnect & committed";
    });

    await runner.check("non-streaming-completion-works", async () => {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: FAUX_MODEL,
          stream: false,
          messages: [{ role: "user", content: "Hello non-streaming edge." }],
        }),
      });
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        object: string;
        choices: Array<{ message: { role: string; content: string } }>;
      };
      assert.equal(data.object, "chat.completion");
      assert.equal(data.choices[0]?.message.role, "assistant");
      assert.ok(data.choices[0]?.message.content.length > 0);
      return `chars=${data.choices[0]?.message.content.length}`;
    });

    await runner.check("substrate-component-served", async () => {
      const manRes = await fetch(`${app.server.url}/shell/manifest.json`);
      const manifest = (await manRes.json()) as { entries: Array<{ id: string }> };
      assert.ok(manifest.entries.some((e) => e.id === "custom:voice-byo-edge"));
      const compRes = await fetch(`${app.server.url}/shell/custom/voice-byo-edge.js`);
      assert.equal(compRes.status, 200);
      return "custom:voice-byo-edge mounted & served";
    });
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
    port: { type: "string", default: "7492" },
    model: { type: "string" },
  },
});

if (values.smoke) {
  await runSmoke();
} else {
  const models = values.model ? getPiModels() : createFauxByoModels();
  const app = await startByoBridgeServer({
    port: Number(values.port),
    modelSpec: values.model,
    models,
  });
  console.log(`Lab 30 (BYO-LLM Voice Edge) listening on ${app.server.url}/shell/`);
  console.log(`OpenAI SSE Custom LLM Endpoint: ${app.server.url}/api/v1/chat/completions`);
  process.on("SIGINT", async () => {
    await app.close();
    process.exit(0);
  });
}
