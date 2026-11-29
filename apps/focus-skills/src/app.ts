/**
 * The Focus skills MCP server: The-Focus-AI/standards skills (pinned commit,
 * fetched at build time into ./skills) served over the MCP Skills extension
 * by mcp-serve, behind GitHub sign-in, recording every request.
 *
 * `createFocusSkillsHandler` returns a plain Node `(req, res)` handler, so the
 * same code runs under `node:http` locally and as a Vercel Node function.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { createMcpServeMount, getPublicBaseUrl, loadSkills } from "@umwelten/protocols/mcp-serve/index.js";
import { githubOAuthProvider, type GitHubOAuthOptions } from "./github.js";
import { MemoryUsageStore, NeonUsageStore, type UsageStore } from "./usage.js";
import type { McpServeStore } from "@umwelten/protocols/mcp-serve/index.js";

export interface FocusSkillsConfig {
  skillsDir: string;
  github: GitHubOAuthOptions;
  store: McpServeStore & UsageStore;
  /** Fixed public origin (e.g. `https://skills.thefocus.ai`); default: from forwarded headers. */
  baseUrl?: string;
  version?: string;
}

export type NodeHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export async function createFocusSkillsHandler(config: FocusSkillsConfig): Promise<NodeHandler> {
  const skills = await loadSkills(config.skillsDir, {
    onWarning: (w) => console.warn(`[focus-skills] ${w.path}: ${w.message}`),
  });
  const mount = createMcpServeMount({
    name: "focus-skills",
    version: config.version ?? "0.1.0",
    upstream: githubOAuthProvider(config.github),
    store: config.store,
    skills,
    registerTools: async () => {},
    onRequest: (event) => config.store.recordRequest(event),
  });

  return async (req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version",
        });
        res.end();
        return;
      }
      if (path === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, skills: skills.entries.length }));
        return;
      }
      const base = config.baseUrl?.replace(/\/$/, "") ?? getPublicBaseUrl(req);
      if (await mount.handle(req, res, path, base)) return;
      if (path === "/") {
        res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`Focus skills MCP server (${skills.entries.length} skills). Connect an MCP client to ${base}/mcp.\n`);
        return;
      }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (error) {
      console.error("[focus-skills] request failed:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    }
  };
}

/** Config from the environment (see README for the variables). */
export function configFromEnv(skillsDir: string, env = process.env): FocusSkillsConfig {
  const need = (k: string) => {
    const v = env[k]?.trim();
    if (!v) throw new Error(`${k} is required`);
    return v;
  };
  const store = env.DATABASE_URL ? new NeonUsageStore(env.DATABASE_URL) : new MemoryUsageStore();
  return {
    skillsDir,
    store,
    baseUrl: env.BASE_URL?.trim() || undefined,
    github: {
      clientId: need("GITHUB_CLIENT_ID"),
      clientSecret: need("GITHUB_CLIENT_SECRET"),
      ...(env.GITHUB_WEB_BASE ? { webBase: env.GITHUB_WEB_BASE } : {}),
      ...(env.GITHUB_API_BASE ? { apiBase: env.GITHUB_API_BASE } : {}),
    },
  };
}
