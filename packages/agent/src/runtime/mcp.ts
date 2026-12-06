import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Conversation, ConversationId } from "@earendil-works/pi-durable";
import type { ExecutableTool } from "@umwelten/pi";
import {
  McpServer,
  createMcpHandler,
  loadSkills,
  toNodeHandler,
  type McpHttpHandler,
  type SkillsExtension,
} from "@umwelten/protocols";
import { z } from "zod";
import type { DurableAgent } from "../durable/durable-agent.js";
import {
  extractUIResources,
  stripUIResources,
  uiResourceToMcpContent,
} from "../ui-resources.js";

export interface AgentMcpServerOptions {
  /** HTTP pathname to mount the MCP endpoint at (default `"/mcp"`). */
  path?: string;
  /** Server name advertised on MCP `initialize` (defaults to Agent id/name). */
  name?: string;
  /** Server version advertised on MCP `initialize` (default `"0.1.0"`). */
  version?: string;
  /** Optional MCP server instructions shown to connecting clients. */
  instructions?: string;
  /** Expose an `ask` tool backed by `agent.ask(...)` (default `true`). */
  exposeAsk?: boolean;
  /** Tool names from `params.tools` to exclude from the `/mcp` surface. */
  excludeTools?: readonly string[];
  /** Extra tools exposed only on `/mcp`. */
  tools?: Record<string, ExecutableTool>;
}

export interface AgentMcpSurface {
  readonly path: string;
  handle: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    url: URL,
  ) => Promise<boolean>;
  close: () => Promise<void>;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function verifyBearerHeader(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return false;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return false;
  return timingSafeEqual(sha256Digest(token), sha256Digest(expectedToken));
}

function isAuthorized(
  req: IncomingMessage,
  options: { bearerToken?: string; allowUnauthenticatedLoopback: boolean },
): boolean {
  if (options.bearerToken && verifyBearerHeader(req, options.bearerToken)) {
    return true;
  }
  if (
    options.allowUnauthenticatedLoopback &&
    isLoopbackAddress(req.socket?.remoteAddress) &&
    !req.headers["x-forwarded-for"]
  ) {
    return true;
  }
  return false;
}

function sendUnauthorized(res: ServerResponse, opts?: { head?: boolean }): void {
  const body = JSON.stringify({ error: "Authentication required." });
  const headers: Record<string, string | number> = {
    "WWW-Authenticate": "Bearer",
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  };
  if (opts?.head) {
    headers["Content-Length"] = Buffer.byteLength(body);
  }
  res.writeHead(401, headers);
  res.end(opts?.head ? undefined : body);
}

function isZodSchema(value: unknown): value is z.ZodType {
  return (
    typeof value === "object" &&
    value !== null &&
    ("_zod" in value || "_def" in value)
  );
}

function formatToolText(stripped: unknown): string {
  if (typeof stripped === "string") return stripped;
  if (stripped === undefined) return "ok";
  try {
    return JSON.stringify(stripped, null, 2);
  } catch {
    return String(stripped);
  }
}

function hasMcpSkillFiles(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name === "SKILL.md") return true;
      if (entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md"))) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

async function loadWorkspaceSkills(
  skillsDirs: readonly string[] | undefined,
): Promise<SkillsExtension | undefined> {
  if (!skillsDirs?.length) return undefined;
  for (const dir of skillsDirs) {
    if (!hasMcpSkillFiles(dir)) continue;
    try {
      return await loadSkills(dir);
    } catch {
      // Non-fatal if a directory isn't valid MCP skill layout
    }
  }
  return undefined;
}

export interface CreateAgentMcpHandlerParams {
  getAgent: () => DurableAgent | undefined;
  tools: Record<string, ExecutableTool>;
  skillsDirs?: readonly string[];
  bearerToken?: string;
  allowUnauthenticatedLoopback: boolean;
  defaultName: string;
  defaultInstructions?: string;
  options?: AgentMcpServerOptions;
}

/**
 * Create a Streamable HTTP `/mcp` handler exposing an agent's tools,
 * optional `ask` turn entrypoint, and workspace skills over MCP SDK 2.x.
 */
export async function createAgentMcpHandler(
  params: CreateAgentMcpHandlerParams,
): Promise<AgentMcpSurface> {
  const mcpPath = params.options?.path ?? "/mcp";
  const serverName = params.options?.name ?? params.defaultName;
  const serverVersion = params.options?.version ?? "0.1.0";
  const serverInstructions = params.options?.instructions ?? params.defaultInstructions;
  const exposeAsk = params.options?.exposeAsk !== false;
  const excludedTools = new Set(params.options?.excludeTools ?? []);
  const skillsExt = await loadWorkspaceSkills(params.skillsDirs);

  const sdkHandler: McpHttpHandler = createMcpHandler(
    async () => {
      const mcpServer = new McpServer(
        { name: serverName, version: serverVersion },
        serverInstructions ? { instructions: serverInstructions } : undefined,
      );

      skillsExt?.attach(mcpServer);

      const registeredTools: Record<string, ExecutableTool> = {};
      for (const [toolName, toolDef] of Object.entries(params.tools)) {
        if (!excludedTools.has(toolName)) {
          registeredTools[toolName] = toolDef;
        }
      }
      if (params.options?.tools) {
        Object.assign(registeredTools, params.options.tools);
      }

      if (exposeAsk && !registeredTools.ask) {
        mcpServer.registerTool(
          "ask",
          {
            description: "Send a prompt to this agent and return its response.",
            inputSchema: z.object({
              prompt: z.string().min(1).describe("Prompt or question for the agent."),
              conversationId: z
                .union([z.number().int().nonnegative(), z.string().min(1)])
                .optional()
                .describe("Optional conversation id to continue."),
              requestId: z
                .string()
                .min(1)
                .optional()
                .describe("Optional idempotency requestId."),
            }),
          },
          async (args) => {
            const agent = params.getAgent();
            if (!agent) {
              return {
                isError: true,
                content: [{ type: "text", text: "Agent is not initialized yet." }],
              };
            }
            try {
              let conversation: Conversation | undefined;
              if (args.conversationId !== undefined) {
                const parsedId = Number(args.conversationId);
                if (!Number.isInteger(parsedId) || parsedId < 0) {
                  throw new Error(`Invalid conversationId: ${String(args.conversationId)}`);
                }
                conversation =
                  (await agent.harness.conversation(
                    parsedId as ConversationId,
                    BACKGROUND_CONTEXT,
                  )) ?? undefined;
                if (!conversation) {
                  throw new Error(`Conversation ${parsedId} not found`);
                }
              }
              const result = await agent.ask(args.prompt, {
                ...(conversation ? { conversation } : {}),
                ...(args.requestId ? { requestId: args.requestId } : {}),
              });
              return {
                content: [{ type: "text", text: result.text }],
              };
            } catch (err) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: err instanceof Error ? err.message : String(err),
                  },
                ],
              };
            }
          },
        );
      }

      for (const [toolName, toolDef] of Object.entries(registeredTools)) {
        const inputSchema = isZodSchema(toolDef.inputSchema)
          ? toolDef.inputSchema
          : z.object({}).passthrough();

        mcpServer.registerTool(
          toolName,
          {
            description: toolDef.description,
            inputSchema,
          },
          async (args, extra) => {
            try {
              const abortSignal = extra?.http?.req?.signal;
              const rawResult = await toolDef.execute((args ?? {}) as Record<string, unknown>, {
                toolCallId: randomUUID(),
                ...(abortSignal ? { abortSignal } : {}),
              });
              const uiResources = extractUIResources(rawResult);
              const stripped = stripUIResources(rawResult);
              type McpTextBlock = { type: "text"; text: string };
              type McpResourceBlock =
                | { type: "resource"; resource: { uri: string; text: string; mimeType?: string } }
                | { type: "resource"; resource: { uri: string; blob: string; mimeType?: string } };
              const content: Array<McpTextBlock | McpResourceBlock> = [
                { type: "text", text: formatToolText(stripped) },
              ];
              for (const resource of uiResources) {
                const mcpBlock = uiResourceToMcpContent(resource);
                const r = mcpBlock.resource;
                content.push(
                  r.blob !== undefined
                    ? {
                        type: "resource",
                        resource: {
                          uri: r.uri,
                          blob: r.blob,
                          ...(r.mimeType ? { mimeType: r.mimeType } : {}),
                        },
                      }
                    : {
                        type: "resource",
                        resource: {
                          uri: r.uri,
                          text: r.text ?? "",
                          ...(r.mimeType ? { mimeType: r.mimeType } : {}),
                        },
                      },
                );
              }
              return { content };
            } catch (err) {
              return {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: err instanceof Error ? err.message : String(err),
                  },
                ],
              };
            }
          },
        );
      }

      return mcpServer;
    },
    { onerror: (error) => console.error("Agent MCP request error:", error) },
  );

  const nodeHandler = toNodeHandler(sdkHandler, {
    onerror: (error) => console.error("Agent MCP adapter error:", error),
  });

  return {
    path: mcpPath,
    async handle(req, res, pathname) {
      if (pathname !== mcpPath) return false;

      if (req.method === "DELETE") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Session terminated");
        return true;
      }

      if (
        !isAuthorized(req, {
          bearerToken: params.bearerToken,
          allowUnauthenticatedLoopback: params.allowUnauthenticatedLoopback,
        })
      ) {
        sendUnauthorized(res, { head: req.method === "HEAD" });
        return true;
      }

      if (req.method === "HEAD") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
        });
        res.end();
        return true;
      }

      if (req.method !== "GET" && req.method !== "POST") {
        res.writeHead(405, {
          "Content-Type": "application/json; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          Allow: "GET, HEAD, POST, DELETE",
        });
        res.end(
          JSON.stringify({
            error: "method_not_allowed",
            error_description: "Use GET, HEAD, POST, or DELETE",
          }),
        );
        return true;
      }

      await nodeHandler(req, res);
      return true;
    },
    async close() {
      await sdkHandler.close();
    },
  };
}
