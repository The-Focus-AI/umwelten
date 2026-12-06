/**
 * A2A → MCP bridge: wraps an A2A 1.0 agent as a single MCP tool on an
 * official-SDK `McpServer`, holding any A2A bearer token inside the bridge
 * and fetching same-origin `text/html` `ui://` view artifacts as embedded MCP
 * resources (`{ type: "resource", resource: { uri, mimeType: "text/html", text } }`).
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  connectAgent,
  isTask,
  newMessageId,
  sendText,
  terminal,
  textOf,
  waitForTask,
  type AgentCard,
  type Task,
} from "@leocavalcante/pi-a2a/client";
import { z } from "zod";

/** Header values accepted by Node's `Headers` constructor without requiring DOM lib types. */
export type A2AHeadersInit = NonNullable<ConstructorParameters<typeof Headers>[0]>;

/** A `ui://` HTML view fetched from a completed A2A task's artifact URL. */
export interface A2AViewArtifact {
  uri: string;
  mimeType: "text/html";
  text: string;
}

/** Options for {@linkcode fetchA2AViewArtifacts}. */
export interface FetchA2AViewArtifactsOptions {
  /** Base URL of the A2A agent; only URL artifacts matching its origin are fetched. */
  agentUrl: string;
  /** Optional bearer token sent only when fetching artifacts on `agentUrl`'s origin. */
  bearerToken?: string;
  /** Optional extra headers (static or dynamic) for same-origin artifact fetches. */
  headers?: A2AHeadersInit | (() => A2AHeadersInit | Promise<A2AHeadersInit>);
  /** Optional fetch implementation override (defaults to `globalThis.fetch`). */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

/** Options for {@linkcode createA2AToMcpBridge}. */
export interface A2AToMcpBridgeOptions {
  /** Base URL of the A2A agent (its agent card is fetched on connect). */
  agentUrl: string;
  /** Optional bearer token held by the bridge for A2A and same-origin view fetches. */
  bearerToken?: string;
  /** Optional extra headers (static or dynamic) sent to the A2A agent. */
  headers?: A2AHeadersInit | (() => A2AHeadersInit | Promise<A2AHeadersInit>);
  /** Allow plain `http://` on loopback hosts (`127.0.0.1`, `localhost`, `[::1]`). */
  allowHttpLoopback?: boolean;
  /** Override the exposed MCP tool name (default: `ask_<sanitized card.name>`). */
  toolName?: string;
  /** HTTP mount path for MCP requests (default: `"/mcp"`). */
  path?: string;
  /** Optional MCP server name (default: `<card.name>-bridge`). */
  serverName?: string;
  /** Optional MCP server version (default: `card.version || "1.0.0"`). */
  serverVersion?: string;
  /** Optional timeout (ms) forwarded to `connectAgent`. */
  timeoutMs?: number;
  /** Optional fetch implementation override forwarded to `connectAgent` and view fetches. */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
}

/** Running or mountable A2A → MCP bridge instance. */
export interface A2AToMcpBridge {
  /** Name of the single MCP tool exposed by this bridge. */
  readonly toolName: string;
  /** Agent card fetched from the upstream A2A agent. */
  readonly card: AgentCard;
  /** Normalized HTTP path served by `handle()` and `listen()`. */
  readonly path: string;
  /**
   * Handle an incoming Node HTTP request when its pathname matches {@linkcode path}.
   * Returns `false` (without writing to `res`) for unrelated paths so callers can
   * mount it on an existing HTTP server.
   */
  handle(req: IncomingMessage, res: ServerResponse, pathname?: string): Promise<boolean>;
  /** Start a standalone Node HTTP server and return its MCP endpoint URL. */
  listen(port?: number, hostname?: string): Promise<string>;
  /** Close the MCP handler and any standalone HTTP server started by `listen()`. */
  close(): Promise<void>;
}

async function resolveAgentHeaders(
  bearerToken?: string,
  extra?: A2AHeadersInit | (() => A2AHeadersInit | Promise<A2AHeadersInit>),
): Promise<Record<string, string>> {
  const resolved = typeof extra === "function" ? await extra() : extra;
  const headers = new Headers(resolved);
  if (bearerToken) {
    headers.set("authorization", `Bearer ${bearerToken}`);
  }
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function redactSecrets(text: string, bearerToken?: string): string {
  let out = text.replace(/https?:\/\/[^\s"'<>]*\/a2a\/ui\/[^\s"'<>]*/g, "[redacted-a2a-ui-url]");
  out = out.replace(/\/a2a\/ui\/[^\s"'<>]*/g, "[redacted-a2a-ui-url]");
  if (bearerToken) {
    out = out.split(bearerToken).join("[redacted-token]");
  }
  return out;
}

function normalizePath(path: string | undefined): string {
  const trimmed = (path ?? "/mcp").trim() || "/mcp";
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

/**
 * Fetch same-origin `text/html` URL artifacts from a completed A2A `Task` and
 * return them as `{ uri, mimeType: "text/html", text }` payloads keyed by their
 * `ui://` URI. Cross-origin URLs, non-HTML parts, and non-`ui://` URIs are
 * skipped; redirects are refused (`redirect: "error"`).
 */
export async function fetchA2AViewArtifacts(
  task: Task,
  options: FetchA2AViewArtifactsOptions,
): Promise<A2AViewArtifact[]> {
  const agentOrigin = new URL(options.agentUrl).origin;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const views: A2AViewArtifact[] = [];

  for (const artifact of task.artifacts ?? []) {
    for (const part of artifact.parts ?? []) {
      if (part.content?.$case !== "url" || !part.mediaType?.startsWith("text/html")) continue;

      let url: URL;
      try {
        url = new URL(part.content.value);
      } catch {
        continue;
      }

      // Never send credentials to or fetch view artifacts from non-agent origins.
      if (url.origin !== agentOrigin) continue;

      const uri = typeof part.metadata?.uri === "string" ? part.metadata.uri : artifact.name;
      if (!uri || !uri.startsWith("ui://")) continue;

      const headers = await resolveAgentHeaders(options.bearerToken, options.headers);
      let res: Response;
      try {
        res = await fetchImpl(url, { headers, redirect: "error" });
      } catch {
        throw new Error(`view artifact ${artifact.artifactId} fetch failed`);
      }
      if (!res.ok) {
        throw new Error(`view artifact ${artifact.artifactId} → HTTP ${res.status}`);
      }
      views.push({
        uri,
        mimeType: "text/html",
        text: await res.text(),
      });
    }
  }

  return views;
}

/**
 * Connect to an A2A 1.0 agent, inspect its card, and create an MCP server bridge
 * exposing one `ask_<agent>` tool (or `options.toolName`). The A2A bearer token
 * stays inside the bridge and is never exposed to MCP clients.
 */
export async function createA2AToMcpBridge(options: A2AToMcpBridgeOptions): Promise<A2AToMcpBridge> {
  const hasHeaders = Boolean(options.bearerToken || options.headers);
  const agent = await connectAgent(options.agentUrl, {
    allowHttpLoopback: options.allowHttpLoopback,
    timeoutMs: options.timeoutMs,
    fetch: options.fetch,
    ...(hasHeaders ? { headers: () => resolveAgentHeaders(options.bearerToken, options.headers) } : {}),
  });

  const card = await agent.getAgentCard();
  const toolName = options.toolName ?? `ask_${card.name.replace(/[^a-zA-Z0-9]+/g, "_")}`;
  const path = normalizePath(options.path);
  const serverName = options.serverName ?? `${card.name}-bridge`;
  const serverVersion = options.serverVersion ?? (card.version || "1.0.0");
  const description = card.description
    ? `Ask the ${card.name} agent. ${card.description}`
    : `Ask the ${card.name} agent.`;

  const mcpHandler = createMcpHandler(async () => {
    const server = new McpServer({ name: serverName, version: serverVersion });
    server.registerTool(
      toolName,
      {
        description,
        inputSchema: z.object({ message: z.string().describe("What to ask the agent") }),
      },
      async ({ message }) => {
        try {
          const sent = await sendText(agent, message, { messageId: newMessageId() });
          const task = isTask(sent) ? (terminal(sent) ? sent : await waitForTask(agent, sent.id)) : undefined;
          if (!task) {
            return { content: [{ type: "text" as const, text: textOf(sent) }] };
          }
          const views = await fetchA2AViewArtifacts(task, {
            agentUrl: options.agentUrl,
            bearerToken: options.bearerToken,
            headers: options.headers,
            fetch: options.fetch,
          });
          return {
            content: [
              { type: "text" as const, text: textOf(task) },
              ...views.map((resource) => ({
                type: "resource" as const,
                resource,
              })),
            ],
          };
        } catch (error) {
          const raw = error instanceof Error ? error.message : String(error);
          throw new Error(redactSecrets(raw, options.bearerToken), { cause: error });
        }
      },
    );
    return server;
  });

  const nodeHandler = toNodeHandler(mcpHandler);
  let httpServer: Server | undefined;

  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname?: string,
  ): Promise<boolean> => {
    const reqPath = pathname ?? new URL(req.url ?? "/", "http://localhost").pathname;
    const normalized = reqPath.startsWith("/") ? reqPath : `/${reqPath}`;
    if (normalized !== path) return false;
    await nodeHandler(req, res);
    return true;
  };

  return {
    toolName,
    card,
    path,
    handle,
    async listen(port = 0, hostname = "127.0.0.1"): Promise<string> {
      if (httpServer) {
        throw new Error("A2A-to-MCP bridge is already listening");
      }
      const server = createServer((req, res) => {
        void (async () => {
          try {
            if (!(await handle(req, res)) && !res.headersSent) {
              res.writeHead(404).end();
            }
          } catch {
            if (!res.headersSent) {
              res.writeHead(500).end();
            }
          }
        })();
      });
      httpServer = server;
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(port, hostname, () => {
            server.off("error", reject);
            resolve();
          });
        });
      } catch (error) {
        httpServer = undefined;
        throw error;
      }
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      const hostForUrl = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname;
      return `http://${hostForUrl}:${actualPort}${path}`;
    },
    async close(): Promise<void> {
      await mcpHandler.close();
      const server = httpServer;
      httpServer = undefined;
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    },
  };
}
