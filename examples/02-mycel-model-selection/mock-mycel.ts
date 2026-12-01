/**
 * Offline stand-in for hosted Mycel (`https://mycel.thefocus.ai`).
 *
 * It serves the two routes the selection lab uses, with the same wire shapes:
 * - `GET /v1/models`: a catalog with pricing, capabilities and guarantees.
 * - `POST /v1/chat/completions`: OpenAI-style SSE streaming with tool calls.
 *
 * The "model" is scripted: it calls `lookup_section` for every section number
 * in the user's message and quotes tool results back.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { CatalogEntry } from "./catalog.js";

export const MOCK_API_KEY = "mycel-lab02-offline-key";

/** Prices are chosen so the cheapest prompt price is not the cheapest model for the task. */
export const MOCK_CATALOG: CatalogEntry[] = [
  { id: "anthropic/opus-like", pricing: { prompt: 4.2, completion: 21 }, capabilities: ["chat", "streaming", "tool-calling"], guarantees: [] },
  { id: "lab/cheap-prompt", pricing: { prompt: 0.1, completion: 2.0 }, capabilities: ["chat", "streaming", "tool-calling"], guarantees: [] },
  { id: "lab/balanced", pricing: { prompt: 0.15, completion: 0.5 }, capabilities: ["chat", "streaming", "tool-calling"], guarantees: [] },
  { id: "lab/chat-only", pricing: { prompt: 0.05, completion: 0.1 }, capabilities: ["chat", "streaming"], guarantees: [] },
  { id: "lab/decisions", pricing: { prompt: 0, completion: 0 }, capabilities: ["decisions"], guarantees: [] },
  { id: "default", pricing: { prompt: 0.15, completion: 0.5 }, capabilities: ["chat", "streaming", "tool-calling"], guarantees: [] },
];

export interface MockRequestRecord {
  model: string;
  authorized: boolean;
  endUser: string | undefined;
}

export interface MockMycel {
  url: string;
  requests: MockRequestRecord[];
  close(): Promise<void>;
}

interface ChatMessage {
  role: string;
  content?: unknown;
}

interface ChatBody {
  model?: string;
  messages?: ChatMessage[];
}

const tokensOf = (text: string): number => Math.ceil(text.length / 4);

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (p && typeof p === "object" && "text" in p && typeof p.text === "string" ? p.text : ""))
    .join("");
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

type Reply = { kind: "text"; text: string } | { kind: "tools"; calls: Array<{ name: string; args: Record<string, unknown> }> };

function scriptedReply(messages: ChatMessage[]): Reply {
  const last = messages.at(-1);
  if (!last) return { kind: "text", text: "(empty conversation)" };
  if (last.role === "tool") {
    const results: string[] = [];
    for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--) results.unshift(textOf(messages[i].content));
    return { kind: "text", text: `From the handbook: ${results.join("; ")}.` };
  }
  const userText = textOf(last.content);
  const sections = [...userText.matchAll(/section\s+(\d+)/gi)].map((m) => Number(m[1]));
  if (sections.length > 0) {
    return { kind: "tools", calls: sections.map((section) => ({ name: "lookup_section", args: { section } })) };
  }
  return { kind: "text", text: `(offline mock) You said: ${userText}` };
}

export async function startMockMycel(): Promise<MockMycel> {
  const requests: MockRequestRecord[] = [];
  let callSeq = 0;

  const chat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = JSON.parse(await readBody(req)) as ChatBody;
    const authorized = req.headers.authorization === `Bearer ${MOCK_API_KEY}`;
    const endUser = typeof req.headers["x-mycel-end-user"] === "string" ? req.headers["x-mycel-end-user"] : undefined;
    const model = body.model ?? "";
    requests.push({ model, authorized, endUser });
    if (!authorized || !MOCK_CATALOG.some((m) => m.id === model)) {
      res.writeHead(authorized ? 404 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: authorized ? "model_not_found" : "unauthorized" }));
      return;
    }
    const messages = body.messages ?? [];
    const promptTokens = tokensOf(JSON.stringify(messages));

    res.writeHead(200, { "content-type": "text/event-stream", "x-mycel-request-id": `mock-${requests.length}` });
    const id = `chatcmpl-mock-${requests.length}`;
    const send = (choices: unknown[], extra: Record<string, unknown> = {}): void => {
      res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model, choices, ...extra })}\n\n`);
    };
    const reply = scriptedReply(messages);
    let completionText = "";
    if (reply.kind === "text") {
      completionText = reply.text;
      send([{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }]);
      for (const piece of reply.text.match(/.{1,24}/gs) ?? []) send([{ index: 0, delta: { content: piece }, finish_reason: null }]);
      send([{ index: 0, delta: {}, finish_reason: "stop" }]);
    } else {
      send([
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: reply.calls.map((c, index) => {
              const args = JSON.stringify(c.args);
              completionText += c.name + args;
              return { index, id: `call_${++callSeq}`, type: "function", function: { name: c.name, arguments: args } };
            }),
          },
          finish_reason: null,
        },
      ]);
      send([{ index: 0, delta: {}, finish_reason: "tool_calls" }]);
    }
    const completionTokens = tokensOf(completionText);
    send([], { usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens } });
    res.end("data: [DONE]\n\n");
  };

  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/v1/models") {
      if (req.headers.authorization !== `Bearer ${MOCK_API_KEY}`) {
        res.writeHead(401).end();
        return;
      }
      const data = MOCK_CATALOG.map((m) => ({ ...m, object: "model", owned_by: "exchange", status: "available", operation_pricing: {} }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data }));
      return;
    }
    if (req.method === "POST" && path === "/v1/chat/completions") {
      chat(req, res).catch((err: unknown) => {
        if (!res.headersSent) res.writeHead(500);
        res.end(String(err));
      });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
