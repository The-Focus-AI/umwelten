/**
 * Offline stand-in for hosted Mycel (`https://mycel.thefocus.ai`).
 *
 * It serves the two routes the lab agent uses, with the same wire shapes:
 * - `GET /v1/models`: a catalog with pricing, capabilities and guarantees.
 * - `POST /v1/chat/completions`: OpenAI-style SSE streaming with tool calls.
 *
 * Prompt caching is emulated the way hosted Mycel's OpenRouter-style upstream
 * behaves: a prefix is cached only at an explicit `cache_control` breakpoint
 * (system text, last tool, last message), only when it is at least
 * MIN_CACHEABLE_TOKENS long, and a later request reads the longest cached
 * prefix it repeats exactly. Requests without breakpoints never hit the cache.
 *
 * The "model" is scripted: it calls `lookup_section` for every section number
 * in the user's message, quotes tool results back, and combines codewords it
 * has seen when asked to.
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { CatalogEntry } from "./catalog.js";

export const MOCK_API_KEY = "mycel-lab02-offline-key";
const MIN_CACHEABLE_TOKENS = 1024;

/** Prices are chosen so the cheapest prompt price is not the cheapest model for a long-prompt task. */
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
  breakpoints: number;
  promptTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
}

export interface MockMycel {
  url: string;
  requests: MockRequestRecord[];
  close(): Promise<void>;
}

interface ChatMessage {
  role: string;
  content?: unknown;
  tool_calls?: unknown;
  tool_call_id?: string;
}

interface ChatBody {
  model?: string;
  messages?: ChatMessage[];
  tools?: unknown[];
}

const tokensOf = (text: string): number => Math.ceil(text.length / 4);

/**
 * Remove `cache_control` markers so two requests compare by content only. pi
 * turns a string message into a one-part text array to carry a breakpoint, so
 * both forms normalize to the string, as they do upstream.
 */
function stripCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripCacheControl);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (k !== "cache_control") out[k] = stripCacheControl(v);
    if (Array.isArray(out.content) && out.content.length === 1) {
      const only = out.content[0] as Record<string, unknown>;
      if (only.type === "text" && typeof only.text === "string") out.content = only.text;
    }
    return out;
  }
  return value;
}

function hasCacheControl(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasCacheControl);
  if (value && typeof value === "object") {
    return "cache_control" in value || Object.values(value).some(hasCacheControl);
  }
  return false;
}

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
  if (/combine/i.test(userText)) {
    const seen = messages
      .filter((m) => m.role === "tool")
      .flatMap((m) => [...textOf(m.content).matchAll(/codeword: ([a-z]+-[a-z]+)/g)].map((x) => x[1]));
    return { kind: "text", text: `Combined phrase: ${seen.join(" + ")}.` };
  }
  return { kind: "text", text: `(offline mock) You said: ${userText}` };
}

export async function startMockMycel(): Promise<MockMycel> {
  const cachedPrefixes = new Map<string, number>();
  const requests: MockRequestRecord[] = [];
  let callSeq = 0;

  const chat = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const body = JSON.parse(await readBody(req)) as ChatBody;
    const authorized = req.headers.authorization === `Bearer ${MOCK_API_KEY}`;
    const endUser = typeof req.headers["x-mycel-end-user"] === "string" ? req.headers["x-mycel-end-user"] : undefined;
    const model = body.model ?? "";
    if (!authorized || !MOCK_CATALOG.some((m) => m.id === model)) {
      requests.push({ model, authorized, endUser, breakpoints: 0, promptTokens: 0, cachedTokens: 0, cacheWriteTokens: 0 });
      res.writeHead(authorized ? 404 : 401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: authorized ? "model_not_found" : "unauthorized" }));
      return;
    }
    const messages = body.messages ?? [];

    // Anthropic-style prefix order: tools first, then messages in order.
    const segments: unknown[] = [body.tools ?? [], ...messages];
    const breakpointIdx = segments.flatMap((seg, i) =>
      i === 0 ? (hasCacheControl(body.tools?.at(-1)) ? [0] : []) : hasCacheControl(seg) ? [i] : [],
    );
    const prefixes: Array<{ key: string; tokens: number }> = [];
    let chars = 0;
    for (let i = 0; i < segments.length; i++) {
      const json = JSON.stringify(stripCacheControl(segments[i]));
      chars += json.length;
      prefixes.push({
        key: createHash("sha256").update(JSON.stringify(stripCacheControl(segments.slice(0, i + 1)))).digest("hex"),
        tokens: Math.ceil(chars / 4),
      });
    }
    const promptTokens = prefixes.at(-1)?.tokens ?? 0;
    let cachedTokens = 0;
    for (const bp of breakpointIdx) {
      for (let j = bp; j >= 0; j--) {
        const hit = cachedPrefixes.get(prefixes[j].key);
        if (hit !== undefined) {
          cachedTokens = Math.max(cachedTokens, hit);
          break;
        }
      }
    }
    let cacheWriteTokens = 0;
    for (const bp of breakpointIdx) {
      const p = prefixes[bp];
      if (p.tokens >= MIN_CACHEABLE_TOKENS && !cachedPrefixes.has(p.key)) {
        cachedPrefixes.set(p.key, p.tokens);
        cacheWriteTokens = Math.max(cacheWriteTokens, p.tokens - cachedTokens);
      }
    }
    requests.push({ model, authorized, endUser, breakpoints: breakpointIdx.length, promptTokens, cachedTokens, cacheWriteTokens });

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
    send([], {
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        prompt_tokens_details: { cached_tokens: cachedTokens, cache_write_tokens: cacheWriteTokens },
      },
    });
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
