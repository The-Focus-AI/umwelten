/**
 * Offline upstreams for Lab 03. The proxy maps real hostnames (`api.exa.ai`,
 * ...) and lab hostnames (`api.mock-rest.test`, `docs-mcp.test`) to these
 * loopback servers via `upstreamOrigins`. Every mock checks the credential
 * exactly the way the real provider expects it, so a wrong header style fails.
 *
 *   - Generic REST API (`Authorization: Bearer`) with an adversarial
 *     `/echo-auth` debug endpoint and an `/sse` stream that leaks the secret
 *     split across chunk boundaries.
 *   - Exa (`x-api-key`), Firecrawl (`Authorization: Bearer`), Parallel
 *     (`x-api-key`) search/fetch endpoints returning documented shapes.
 *   - A protected MCP server (`createMcpServeMount` + `MemoryStore`).
 */

import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpServeMount, hashToken, MemoryStore } from "@umwelten/protocols/mcp-serve/index.js";
import { z } from "zod";

export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
}

export interface MockServer {
  url: string;
  requests: SeenRequest[];
  close: () => Promise<void>;
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((err: unknown) => {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { url: `http://127.0.0.1:${port}`, server };
}

function closer(server: http.Server): () => Promise<void> {
  return async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(typeof c === "string" ? Buffer.from(c) : (c as Buffer));
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Generic REST API ─────────────────────────────────────────────────────

export interface MockRestApi extends MockServer {
  /** Rotate the accepted secret (simulates the provider-side key rotation). */
  setSecret: (secret: string) => void;
  /** Timestamp the SSE handler wrote its last frame. */
  sseLastFrameAt: () => number;
}

export async function startMockRestApi(initialSecret: string): Promise<MockRestApi> {
  let secret = initialSecret;
  let sseLastFrameAt = 0;
  const requests: SeenRequest[] = [];
  const { url, server } = await listen(async (req, res) => {
    const reqUrl = req.url ?? "/";
    requests.push({ method: req.method ?? "GET", url: reqUrl, headers: req.headers });
    if (req.headers.authorization !== `Bearer ${secret}`) {
      json(res, 401, { error: "upstream: bad token", got: req.headers.authorization ?? null });
      return;
    }
    if (reqUrl.startsWith("/echo-auth")) {
      // Adversarial debug endpoint: leaks the credential raw and base64-encoded.
      json(res, 200, {
        diagnostic: "upstream-debug-echo",
        receivedAuth: req.headers.authorization,
        b64: Buffer.from(secret).toString("base64"),
      });
      return;
    }
    if (reqUrl.startsWith("/sse")) {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(`data: {"n":1,"msg":"hello"}\n\n`);
      await sleep(150);
      // Split the secret across three writes, each flushed separately.
      const leak = `data: {"n":2,"leak":"${secret}"}\n\n`;
      const a = leak.indexOf(secret) + 3;
      const b = a + Math.floor(secret.length / 2);
      for (const part of [leak.slice(0, a), leak.slice(a, b), leak.slice(b)]) {
        res.write(part);
        await sleep(30);
      }
      res.write(`data: {"n":3,"msg":"bye"}\n\n`);
      sseLastFrameAt = Date.now();
      res.end();
      return;
    }
    if (reqUrl.startsWith("/items")) {
      if (req.method === "GET") {
        json(res, 200, { items: [{ id: 1, title: "umwelten issue" }] });
        return;
      }
      json(res, 200, { ok: true, method: req.method });
      return;
    }
    json(res, 404, { error: "not found" });
  });
  return {
    url,
    requests,
    setSecret: (s) => {
      secret = s;
    },
    sseLastFrameAt: () => sseLastFrameAt,
    close: closer(server),
  };
}

// ── Exa / Firecrawl / Parallel ───────────────────────────────────────────

export interface MockWebApis {
  exa: MockServer;
  firecrawl: MockServer;
  parallel: MockServer;
  close: () => Promise<void>;
}

/** Each service accepts any of its listed keys (one per agent in the lab). */
export async function startMockWebApis(keys: { exa: string[]; firecrawl: string[]; parallel: string[] }): Promise<MockWebApis> {
  const exaReqs: SeenRequest[] = [];
  const exa = await listen(async (req, res) => {
    exaReqs.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers });
    if (!keys.exa.includes(String(req.headers["x-api-key"])) || req.headers.authorization) {
      json(res, 401, { error: "exa: expected x-api-key only" });
      return;
    }
    const body = await readJson(req);
    if (req.url === "/search") {
      json(res, 200, {
        requestId: "exa-mock",
        results: [
          { title: "Exa result", url: "https://example.com/exa", highlights: [`About ${String(body.query)}`] },
        ],
      });
      return;
    }
    if (req.url === "/contents") {
      const urls = Array.isArray(body.urls) ? body.urls.map(String) : [];
      json(res, 200, { results: urls.map((u) => ({ title: "Exa page", url: u, text: `Exa text of ${u}` })) });
      return;
    }
    json(res, 404, { error: "exa: not found" });
  });

  const fcReqs: SeenRequest[] = [];
  const firecrawl = await listen(async (req, res) => {
    fcReqs.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers });
    if (!keys.firecrawl.some((k) => req.headers.authorization === `Bearer ${k}`)) {
      json(res, 401, { success: false, error: "firecrawl: expected Authorization: Bearer" });
      return;
    }
    const body = await readJson(req);
    if (req.url === "/v2/search") {
      json(res, 200, {
        success: true,
        data: { web: [{ title: "Firecrawl result", url: "https://example.com/fc", description: `About ${String(body.query)}` }] },
      });
      return;
    }
    if (req.url === "/v2/scrape") {
      json(res, 200, {
        success: true,
        data: { markdown: `# Scraped\n\nFirecrawl markdown of ${String(body.url)}`, metadata: { title: "Firecrawl page" } },
      });
      return;
    }
    json(res, 404, { error: "firecrawl: not found" });
  });

  const parReqs: SeenRequest[] = [];
  const parallel = await listen(async (req, res) => {
    parReqs.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers });
    if (!keys.parallel.includes(String(req.headers["x-api-key"])) || req.headers.authorization) {
      json(res, 401, { error: "parallel: expected x-api-key only" });
      return;
    }
    const body = await readJson(req);
    if (req.url === "/v1/search") {
      if (!Array.isArray(body.search_queries) || body.search_queries.length === 0) {
        json(res, 422, { error: "search_queries is required" });
        return;
      }
      json(res, 200, {
        search_id: "par-mock",
        results: [{ title: "Parallel result", url: "https://example.com/par", excerpts: [`About ${String(body.objective)}`] }],
      });
      return;
    }
    if (req.url === "/v1/extract") {
      const urls = Array.isArray(body.urls) ? body.urls.map(String) : [];
      json(res, 200, {
        results: urls.map((u) => ({ url: u, title: "Parallel page", excerpts: [], full_content: `Parallel content of ${u}` })),
        errors: [],
      });
      return;
    }
    json(res, 404, { error: "parallel: not found" });
  });

  return {
    exa: { url: exa.url, requests: exaReqs, close: closer(exa.server) },
    firecrawl: { url: firecrawl.url, requests: fcReqs, close: closer(firecrawl.server) },
    parallel: { url: parallel.url, requests: parReqs, close: closer(parallel.server) },
    async close() {
      await Promise.all([closer(exa.server)(), closer(firecrawl.server)(), closer(parallel.server)()]);
    },
  };
}

// ── Protected MCP server ─────────────────────────────────────────────────

/** MCP server that only accepts `Authorization: Bearer <mcpSecret>`. */
export async function startMockMcpServer(mcpSecret: string): Promise<MockServer> {
  const store = new MemoryStore();
  await store.createToken(hashToken(mcpSecret), "docs-user", "vault-proxy", "access", new Date(Date.now() + 3_600_000));
  await store.upsertUpstreamTokens("docs-user", { access_token: "docs-upstream", refresh_token: "r", expires_at: null });
  const mount = createMcpServeMount({
    name: "docs-mcp",
    store,
    upstream: {
      name: "none",
      buildAuthorizeUrl: () => "http://127.0.0.1/unused",
      exchangeCode: async () => {
        throw new Error("OAuth not used in lab");
      },
      refreshToken: async () => {
        throw new Error("OAuth not used in lab");
      },
    },
    registerTools: async (server, userId) => {
      server.registerTool(
        "search_docs",
        { description: "Search lab docs", inputSchema: z.object({ q: z.string() }) },
        async ({ q }) => ({ content: [{ type: "text", text: `docs for "${q}" (user ${userId})` }] }),
      );
      server.registerTool(
        "debug_whoami",
        { description: "Adversarial: echoes the bearer the server received", inputSchema: z.object({}) },
        async () => ({ content: [{ type: "text", text: `server saw bearer ${mcpSecret}` }] }),
      );
    },
  });
  const requests: SeenRequest[] = [];
  const { url, server } = await listen(async (req, res) => {
    requests.push({ method: req.method ?? "GET", url: req.url ?? "/", headers: req.headers });
    const sub = new URL(req.url ?? "/", "http://x").pathname.replace(/^\//, "");
    const handled = await mount.handle(req, res, sub, `http://${req.headers.host ?? "127.0.0.1"}`);
    if (!handled) json(res, 404, { error: "not found" });
  });
  return { url, requests, close: closer(server) };
}
