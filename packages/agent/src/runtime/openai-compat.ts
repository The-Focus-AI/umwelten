import type { IncomingMessage, ServerResponse } from "node:http";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  LiveDoc,
  type Conversation,
  type EntryId,
  type ToolSlot,
} from "@earendil-works/pi-durable";
import type { DurableAgent } from "../durable/durable-agent.js";
import { hasRunningTool, observeLiveGeneration } from "./live.js";

const DEFAULT_PATH = "/api/v1/chat/completions";
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface OpenAiClientDisconnectContext {
  conv: Conversation;
  emittedChars: number;
  hasRunningTool: boolean;
}

export interface OpenAiCompletionsHandlerOptions {
  getAgent: () => DurableAgent;
  defaultModel: string;
  path?: string;
  ctx?: Context;
  resolveConversation?: (
    req: IncomingMessage,
    body: Record<string, unknown>,
  ) => Promise<Conversation>;
  onRequestStart?: (info: {
    conv: Conversation;
    stream: boolean;
    prompt: string;
    model: string;
    body: Record<string, unknown>;
  }) => Promise<void> | void;
  onTextDelta?: (info: {
    conv: Conversation;
    delta: string;
    fullText: string;
    taskId: string;
    ttftMs?: number;
    emittedChars: number;
  }) => void;
  onTools?: (info: {
    conv: Conversation;
    tools: ToolSlot[];
    taskId: string;
  }) => void;
  onClientDisconnect?: (
    ctx: OpenAiClientDisconnectContext,
  ) => Promise<void> | void;
  onComplete?: (info: {
    conv: Conversation;
    stream: boolean;
    chars: number;
    answerEntryId?: EntryId;
  }) => Promise<void> | void;
}

export type OpenAiCompletionsHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  pathname?: string,
) => Promise<boolean>;

async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  let body = "";
  let totalBytes = 0;
  for await (const chunk of req) {
    const str = typeof chunk === "string" ? chunk : (chunk as Buffer).toString("utf8");
    totalBytes += Buffer.byteLength(str, "utf8");
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error("Request body too large");
    }
    body += str;
  }
  return body.trim() ? (JSON.parse(body) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

function extractLastUserPrompt(body: Record<string, unknown>): string {
  const messages = Array.isArray(body.messages)
    ? (body.messages as Array<{ role?: unknown; content?: unknown }>)
    : [];
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (!lastUser) return "";
  if (typeof lastUser.content === "string") return lastUser.content;
  if (Array.isArray(lastUser.content)) {
    return lastUser.content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text?: unknown }).text ?? "")
          : "",
      )
      .join(" ");
  }
  return "";
}

/**
 * Create an HTTP handler implementing OpenAI-compatible `POST /api/v1/chat/completions`
 * (streaming SSE `chat.completion.chunk` + non-streaming `chat.completion`) backed by
 * a `DurableAgent` and `observeLiveGeneration`.
 *
 * Designed to mount directly as `serveAgent({ extraApiHandler })` or in standalone HTTP
 * servers. When `onClientDisconnect` is omitted, disconnects abort only when no durable
 * tool is actively executing (`!hasRunningTool`).
 */
export function createOpenAiCompletionsHandler(
  options: OpenAiCompletionsHandlerOptions,
): OpenAiCompletionsHandler {
  const targetPath = options.path ?? DEFAULT_PATH;
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;

  return async (req, res, pathname) => {
    const resolvedPath =
      pathname ?? new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (req.method !== "POST" || resolvedPath !== targetPath) {
      return false;
    }

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendJson(res, 400, {
        error: {
          message: err instanceof Error ? err.message : "Invalid JSON body",
        },
      });
      return true;
    }

    const prompt = extractLastUserPrompt(body);
    if (!prompt.trim()) {
      sendJson(res, 400, {
        error: { message: "messages must contain a user prompt" },
      });
      return true;
    }

    const streamMode = body.stream === true;
    const reqModel =
      typeof body.model === "string" && body.model
        ? body.model
        : options.defaultModel;
    const completionId = `chatcmpl-${Date.now()}`;
    const created = Math.floor(Date.now() / 1000);
    const agent = options.getAgent();
    const conv = options.resolveConversation
      ? await options.resolveConversation(req, body)
      : await agent.root(ctx);
    const startedAt = Date.now();

    await options.onRequestStart?.({
      conv,
      stream: streamMode,
      prompt,
      model: reqModel,
      body,
    });

    if (!streamMode) {
      const result = await agent.ask(prompt, { conversation: conv, ctx });
      await options.onComplete?.({
        conv,
        stream: false,
        chars: result.text.length,
        answerEntryId: result.answerEntryId,
      });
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
    let runActive = false;
    let latestTools: ToolSlot[] = [];

    const writeChunk = (
      delta: Record<string, unknown>,
      finishReason: string | null = null,
    ) => {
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
      agent.harness,
      conv.id,
      {
        onRunStart() {
          runActive = true;
        },
        onTextDelta(delta, fullText, taskId) {
          let ttftMs: number | undefined;
          if (!ttftLogged) {
            ttftLogged = true;
            ttftMs = Date.now() - startedAt;
          }
          emittedChars += delta.length;
          writeChunk({ content: delta });
          options.onTextDelta?.({
            conv,
            delta,
            fullText,
            taskId,
            ttftMs,
            emittedChars,
          });
        },
        onTools(tools, taskId) {
          latestTools = tools;
          options.onTools?.({ conv, tools, taskId });
        },
        onRunEnd() {
          runActive = false;
          latestTools = [];
        },
      },
      ctx,
    );

    res.on("close", () => {
      if (completed || abortedByClient) return;
      abortedByClient = true;
      liveSub.detach();

      void (async () => {
        const live = await agent.harness
          .snapshot(LiveDoc, conv.id, ctx)
          .catch(() => undefined);
        const toolRunning =
          live !== undefined
            ? hasRunningTool(live)
            : runActive && hasRunningTool({ tools: latestTools });
        if (options.onClientDisconnect) {
          await options.onClientDisconnect({
            conv,
            emittedChars,
            hasRunningTool: toolRunning,
          });
        } else if (!toolRunning) {
          await conv.abort(ctx);
        }
      })().catch(() => {});
    });

    try {
      const sub = await conv.submit(
        { type: "input", content: prompt, whenBusy: "followUp" },
        ctx,
      );
      await sub.wait(ctx);
      await conv.waitForIdle(ctx);
      // Flush microtask callbacks scheduled by observeLiveGeneration on the final commit.
      await new Promise<void>((resolveTick) => queueMicrotask(resolveTick));
      if (!abortedByClient) {
        writeChunk({}, "stop");
        completed = true;
        res.write("data: [DONE]\n\n");
        res.end();
        await options.onComplete?.({
          conv,
          stream: true,
          chars: emittedChars,
        });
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
  };
}
