/**
 * Lab 30: Managed Bidirectional Voice Edge -> DurableAgent BYO-LLM Bridge.
 *
 * Exposes an OpenAI-compatible `POST /api/v1/chat/completions` (streaming SSE +
 * non-streaming) on `serveAgent({ extraApiHandler })` so ElevenLabs Agents,
 * Deepgram Voice Agent API (`think.provider.type = "custom"`), or Vapi can own
 * WebRTC/VAD/turn-taking/TTS while `DurableAgent` owns memory, tools, and SQLite.
 * Dropping the HTTP stream mid-response triggers `Conversation.abort()`.
 *
 *   pnpm exec tsx examples/30-voice-byo-llm-bridge/run.ts          # :7492 + /shell/
 *   pnpm exec tsx examples/30-voice-byo-llm-bridge/run.ts --smoke  # offline verification, exit 0
 */

import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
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
  observeLiveGeneration,
  readVoiceDoc,
  updateVoiceDoc,
} from "../_voice/durable-voice.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ctx = BACKGROUND_CONTEXT;
const FAUX_MODEL = "faux-byo-edge:assistant";

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

function createFauxByoModels(options?: {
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

  let callSeq = 0;
  const brain: FauxResponseFactory = async (context, streamOpts) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(
        `Status check complete: ${contentText(last.content)}. Everything is healthy.`,
      );
    }

    const lastUser = context.messages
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
  models.setProvider(faux.provider);
  return models;
}

async function startByoBridgeServer(opts: {
  port: number;
  modelSpec?: string;
  models?: MutableModels;
}) {
  const models = opts.models ?? getPiModels();
  const model = opts.modelSpec ?? FAUX_MODEL;
  const telemetryClients = new Set<ServerResponse>();
  let server!: RunningAgentServer;

  const emitTelemetry = (event: Record<string, unknown>) => {
    const payload = `data: ${JSON.stringify({ ts: Date.now(), ...event })}\n\n`;
    for (const res of [...telemetryClients]) {
      try {
        res.write(payload);
      } catch {
        telemetryClients.delete(res);
      }
    }
  };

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

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (req.method === "GET" && pathname === "/api/voice-edge/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ kind: "connected", ts: Date.now() })}\n\n`);
      telemetryClients.add(res);
      res.on("close", () => telemetryClients.delete(res));
      return true;
    }

    if (req.method === "GET" && pathname === "/api/voice-edge/configs") {
      const conv = await server.agent.root(ctx);
      const doc = await readVoiceDoc(server.agent.harness, conv.id, ctx);
      const endpoint = `${server.url}/api/v1/chat/completions`;
      sendJson(res, 200, {
        endpoint,
        conversationId: conv.id,
        voice: doc,
        configs: {
          elevenlabs: {
            platform: "ElevenLabs Agents (Custom LLM)",
            llm: {
              url: endpoint,
              model_id: model,
              headers: { "x-conversation-id": String(conv.id) },
            },
          },
          deepgram: {
            platform: "Deepgram Voice Agent API (wss://agent.deepgram.com/v1/agent/converse)",
            type: "Settings",
            agent: {
              listen: { provider: { type: "deepgram", model: "flux-general-en" } },
              speak: { provider: { type: "deepgram", model: "aura-2-asteria-en" } },
              think: {
                provider: { type: "custom", url: endpoint },
              },
            },
          },
          vapi: {
            platform: "Vapi Custom LLM",
            model: { provider: "custom-llm", url: endpoint, model },
          },
        },
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/v1/chat/completions") {
      const body = await readJsonBody(req);
      const messages = Array.isArray(body.messages)
        ? (body.messages as Array<{ role?: string; content?: unknown }>)
        : [];
      const lastUser = [...messages]
        .reverse()
        .find((m) => m.role === "user");
      const prompt =
        typeof lastUser?.content === "string"
          ? lastUser.content
          : Array.isArray(lastUser?.content)
            ? lastUser.content
                .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
                .join(" ")
            : "";

      if (!prompt.trim()) {
        sendJson(res, 400, { error: { message: "messages must contain a user prompt" } });
        return true;
      }

      const streamMode = body.stream === true;
      const reqModel = typeof body.model === "string" ? body.model : model;
      const completionId = `chatcmpl-${Date.now()}`;
      const created = Math.floor(Date.now() / 1000);
      const conv = await server.agent.root(ctx);
      const startedAt = Date.now();

      await updateVoiceDoc(
        conv,
        (doc) => {
          doc.prototype = "30-voice-byo-llm-bridge";
          doc.status = "thinking";
          doc.turns += 1;
        },
        ctx,
      );

      emitTelemetry({ kind: "request_start", stream: streamMode, prompt });

      if (!streamMode) {
        const result = await server.agent.ask(prompt, { conversation: conv, ctx });
        await updateVoiceDoc(conv, (d) => {
          d.status = "idle";
        }, ctx);
        emitTelemetry({ kind: "request_done", stream: false, chars: result.text.length });
        sendJson(res, 200, {
          id: completionId,
          object: "chat.completion",
          created,
          model: reqModel,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: result.text },
              finish_reason: "stop",
            },
          ],
        });
        return true;
      }

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });

      let completed = false;
      let abortedByClient = false;
      let ttftLogged = false;
      let emittedChars = 0;

      const writeChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
        if (completed || abortedByClient || res.writableEnded) return;
        const payload = {
          id: completionId,
          object: "chat.completion.chunk",
          created,
          model: reqModel,
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        };
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      };

      writeChunk({ role: "assistant" });

      const liveSub = await observeLiveGeneration(
        server.agent.harness,
        conv.id,
        {
          onTextDelta(delta) {
            if (!ttftLogged) {
              ttftLogged = true;
              emitTelemetry({ kind: "ttft", ms: Date.now() - startedAt });
            }
            emittedChars += delta.length;
            writeChunk({ content: delta });
            emitTelemetry({ kind: "chunk", delta });
          },
          onTools(tools) {
            for (const t of tools) {
              emitTelemetry({ kind: "tool", name: t.name, status: t.status });
            }
          },
        },
        ctx,
      );

      res.on("close", () => {
        if (completed || abortedByClient) return;
        abortedByClient = true;
        liveSub.detach();
        emitTelemetry({ kind: "client_abort", emittedChars });
        void conv
          .abort(ctx)
          .then(() =>
            updateVoiceDoc(
              conv,
              (d) => {
                d.status = "interrupted";
                d.bargeIns += 1;
                d.lastSpokenChars = emittedChars;
              },
              ctx,
            ),
          )
          .then(() =>
            appendVoiceMeta(
              conv,
              {
                event: "edge_disconnect_abort",
                prototype: "30-voice-byo-llm-bridge",
                spokenChars: emittedChars,
                ts: Date.now(),
              },
              ctx,
            ),
          )
          .catch(() => {});
      });

      try {
        const sub = await conv.submit({ type: "input", content: prompt, whenBusy: "followUp" }, ctx);
        await sub.wait(ctx);
        await conv.waitForIdle(ctx);
        if (!abortedByClient) {
          completed = true;
          writeChunk({}, "stop");
          res.write("data: [DONE]\n\n");
          res.end();
          await updateVoiceDoc(conv, (d) => {
            d.status = "idle";
          }, ctx);
          emitTelemetry({ kind: "request_done", stream: true, chars: emittedChars });
        }
      } catch {
        if (!abortedByClient && !res.writableEnded) {
          completed = true;
          res.end();
        }
      } finally {
        liveSub.detach();
      }
      return true;
    }

    return false;
  };

  server = await serveAgent({
    id: "voice-byo-llm-bridge",
    name: "BYO-LLM Voice Edge Bridge",
    description: "Lab 30: OpenAI-compatible SSE endpoint for managed bidirectional voice edges",
    port: opts.port,
    storage: new MemoryStorage(),
    models,
    model,
    instructions: "You are a concise voice agent answering via a bidirectional voice edge.",
    tools: { lookup_status: lookupStatusTool },
    extensions: [createVoiceExtension()],
    extraApiHandler,
    shell: {
      components: ["workbench-layout", "chat", "beats"],
      customDir: join(__dirname, "components"),
    },
  });

  return {
    server,
    async close() {
      for (const client of [...telemetryClients]) {
        try {
          client.end();
        } catch {}
      }
      telemetryClients.clear();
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

  const models = createFauxByoModels({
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

  const app = await startByoBridgeServer({
    port: 0,
    modelSpec: FAUX_MODEL,
    models,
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
      assert.ok(contentChunks.length >= 2, `Expected multiple streamed SSE chunks, got ${contentChunks.length}`);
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
      assert.ok(joined.includes("healthy"), `Expected tool-grounded answer in SSE, got ${joined}`);
      assert.ok(joined.includes("Everything is healthy."), `Expected complete trailing sentence in SSE, got ${joined}`);
      const stateRes = await fetch(`${app.server.url}/api/state`);
      const state = (await stateRes.json()) as { messages: Array<{ role: string; toolName?: string }> };
      assert.ok(
        state.messages.some((m) => m.role === "tool" && m.toolName === "lookup_status"),
        "lookup_status tool result must commit in durable ledger",
      );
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
      await reader.read(); // read initial role chunk so server enters observe/abort listener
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
        const cfg = (await cfgRes.json()) as { voice: { bargeIns: number; status: string } };
        if (cfg.voice.bargeIns >= 1) {
          bargeIns = cfg.voice.bargeIns;
          break;
        }
        await new Promise((r) => setTimeout(r, 30));
      }
      releaseHold?.();
      assert.equal(bargeIns, 1, "HTTP disconnect must trigger conv.abort() and increment bargeIns");
      return `bargeIns=${bargeIns} (HTTP abort -> conv.abort)`;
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
