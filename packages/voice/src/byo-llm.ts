import type { IncomingMessage, ServerResponse } from "node:http";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Extension } from "@earendil-works/pi-durable";
import {
  createOpenAiCompletionsHandler,
  type DurableAgent,
} from "@umwelten/agent";
import { handleVoiceBargeIn } from "./barge-in.js";
import {
  createVoiceExtension,
  readVoiceDoc,
  updateVoiceDoc,
} from "./doc.js";
import { voicePanelDir } from "./shell.js";

export interface ByoLlmVoiceBridgeOptions {
  getAgent: () => DurableAgent;
  defaultModel: string;
  prototype?: string;
  completionsPath?: string;
  eventsPath?: string;
  configsPath?: string;
  getPublicUrl?: () => string;
  ctx?: Context;
}

export interface ByoLlmVoiceBridge {
  extension: Extension;
  extraApiHandler: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ) => Promise<boolean>;
  shellCustomDir: string;
  close: () => void;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

/**
 * Create a Managed Bidirectional Voice Edge -> `DurableAgent` BYO-LLM bridge
 * exposing OpenAI-compatible `POST /api/v1/chat/completions`, telemetry SSE
 * `/api/voice-edge/events`, vendor config inspection `/api/voice-edge/configs`,
 * and tool-safe HTTP disconnect handling via `handleVoiceBargeIn`.
 */
export function createByoLlmVoiceBridge(
  options: ByoLlmVoiceBridgeOptions,
): ByoLlmVoiceBridge {
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;
  const prototype = options.prototype ?? "voice-byo-llm-bridge";
  const completionsPath = options.completionsPath ?? "/api/v1/chat/completions";
  const eventsPath = options.eventsPath ?? "/api/voice-edge/events";
  const configsPath = options.configsPath ?? "/api/voice-edge/configs";
  const telemetryClients = new Set<ServerResponse>();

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

  const openAiHandler = createOpenAiCompletionsHandler({
    getAgent: options.getAgent,
    defaultModel: options.defaultModel,
    path: completionsPath,
    ctx,
    async onRequestStart({ conv, stream, prompt }) {
      await updateVoiceDoc(
        conv,
        (doc) => {
          doc.prototype = prototype;
          doc.status = "thinking";
          doc.turns += 1;
        },
        ctx,
      );
      emitTelemetry({ kind: "request_start", stream, prompt });
    },
    onTextDelta({ delta, ttftMs }) {
      if (ttftMs !== undefined) {
        emitTelemetry({ kind: "ttft", ms: ttftMs });
      }
      emitTelemetry({ kind: "chunk", delta });
    },
    onTools({ tools }) {
      for (const t of tools) {
        emitTelemetry({ kind: "tool", name: t.name, status: t.status });
      }
    },
    async onClientDisconnect({ conv, emittedChars, hasRunningTool }) {
      emitTelemetry({ kind: "client_abort", emittedChars, hasRunningTool });
      await handleVoiceBargeIn({
        harness: options.getAgent().harness,
        conv,
        prototype,
        emittedChars,
        reason: "edge_disconnect_abort",
        hasRunningTool,
        ctx,
      });
    },
    async onComplete({ conv, stream, chars }) {
      await updateVoiceDoc(
        conv,
        (d) => {
          d.status = "idle";
        },
        ctx,
      );
      emitTelemetry({ kind: "request_done", stream, chars });
    },
  });

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (req.method === "GET" && pathname === eventsPath) {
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

    if (req.method === "GET" && pathname === configsPath) {
      const agent = options.getAgent();
      const conv = await agent.root(ctx);
      const doc = await readVoiceDoc(agent.harness, conv.id, ctx);
      const origin =
        options.getPublicUrl?.() ??
        (req.headers.host ? `http://${req.headers.host}` : "http://127.0.0.1");
      const endpoint = `${origin.replace(/\/$/, "")}${completionsPath}`;
      sendJson(res, 200, {
        endpoint,
        conversationId: conv.id,
        voice: doc,
        configs: {
          elevenlabs: {
            platform: "ElevenLabs Agents (Custom LLM)",
            llm: {
              url: endpoint,
              model_id: options.defaultModel,
              headers: { "x-conversation-id": String(conv.id) },
            },
          },
          deepgram: {
            platform:
              "Deepgram Voice Agent API (wss://agent.deepgram.com/v1/agent/converse)",
            type: "Settings",
            agent: {
              listen: { provider: { type: "deepgram", model: "flux-general-en" } },
              speak: {
                provider: { type: "deepgram", model: "aura-2-asteria-en" },
              },
              think: {
                provider: { type: "custom", url: endpoint },
              },
            },
          },
          vapi: {
            platform: "Vapi Custom LLM",
            model: {
              provider: "custom-llm",
              url: endpoint,
              model: options.defaultModel,
            },
          },
        },
      });
      return true;
    }

    return openAiHandler(req, res, pathname);
  };

  return {
    extension: createVoiceExtension(),
    extraApiHandler,
    shellCustomDir: voicePanelDir("byo-edge"),
    close() {
      for (const client of [...telemetryClients]) {
        try {
          client.end();
        } catch {}
      }
      telemetryClients.clear();
    },
  };
}
