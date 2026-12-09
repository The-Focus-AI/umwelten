/**
 * OpenCode session adapter
 *
 * Reads local OpenCode SQLite sessions from:
 *   ~/.local/share/opencode/opencode.db (or OPENCODE_DB env var)
 */

import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import Database from "better-sqlite3";
import type { SessionAdapter } from "./adapter.js";
import type {
  NormalizedMessage,
  NormalizedSession,
  NormalizedSessionEntry,
  NormalizedTokenUsage,
  SessionDiscoveryOptions,
  SessionDiscoveryResult,
  SessionMetrics,
  SessionSource,
} from "../types/normalized-types.js";

const SOURCE: SessionSource = "opencode";

export interface OpenCodeAdapterOptions {
  dbPath?: string;
}

interface SessionRow {
  id: string;
  directory: string | null;
  title: string | null;
  time_created: number;
  time_updated: number;
  time_archived: number | null;
  model: string | null;
  cost: number | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  message_count?: number;
}

interface MessageRow {
  id: string;
  time_created: number;
  data: string;
}

interface PartRow {
  id: string;
  message_id: string;
  time_created: number;
  data: string;
}

function epochToIso(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts)) return new Date(0).toISOString();
  // Support both millisecond (> 1e12) and second (< 1e12) timestamps safely
  const ms = ts > 1e12 ? ts : ts * 1000;
  return new Date(ms).toISOString();
}

function parseJsonSafe<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class OpenCodeAdapter implements SessionAdapter {
  readonly source: SessionSource = SOURCE;
  readonly displayName = "OpenCode";

  private dbPath: string;

  constructor(options?: OpenCodeAdapterOptions) {
    this.dbPath =
      options?.dbPath ||
      process.env.OPENCODE_DB ||
      join(homedir(), ".local", "share", "opencode", "opencode.db");
  }

  getSourceLocation(): string {
    return this.dbPath;
  }

  private async openDb(): Promise<Database.Database | null> {
    try {
      await access(this.dbPath, constants.R_OK);
      return new Database(this.dbPath, { readonly: true });
    } catch {
      return null;
    }
  }

  private normalizePath(p: string): string {
    return resolve(p).replace(/\/$/, "");
  }

  private projectMatches(dir: string | null | undefined, requestedPath: string): boolean {
    if (!dir) return false;
    const normDir = this.normalizePath(dir);
    const normReq = this.normalizePath(requestedPath);
    return normDir === normReq || normDir.startsWith(`${normReq}/`);
  }

  private firstUserTextForSession(db: Database.Database, sessionId: string): string {
    try {
      const msgs = db
        .prepare("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created ASC LIMIT 10")
        .all(sessionId) as Array<{ id: string; data: string }>;
      for (const m of msgs) {
        const md = parseJsonSafe<{ role?: string }>(m.data);
        if (md?.role !== "user") continue;
        const parts = db
          .prepare("SELECT data FROM part WHERE message_id = ? ORDER BY time_created ASC")
          .all(m.id) as Array<{ data: string }>;
        for (const p of parts) {
          const pd = parseJsonSafe<{ type?: string; text?: string }>(p.data);
          if (pd?.type === "text" && pd.text?.trim()) {
            return pd.text.trim().slice(0, 500);
          }
        }
      }
    } catch {
      // Ignore query failures on older schemas
    }
    return "";
  }

  private rowToEntry(db: Database.Database, row: SessionRow): NormalizedSessionEntry {
    const title = row.title?.trim() || this.firstUserTextForSession(db, row.id) || row.id;
    const inputTokens = row.tokens_input ?? 0;
    const outputTokens = row.tokens_output ?? 0;
    const cacheReadTokens = row.tokens_cache_read ?? 0;
    const cacheWriteTokens = row.tokens_cache_write ?? 0;

    return {
      id: `opencode:${row.id}`,
      source: SOURCE,
      sourceId: row.id,
      ...(row.directory ? { projectPath: row.directory } : {}),
      created: epochToIso(row.time_created),
      modified: epochToIso(row.time_updated || row.time_created),
      messageCount: row.message_count ?? 0,
      firstPrompt: title.slice(0, 500),
      location: "local",
      metrics: {
        userMessages: 0,
        assistantMessages: 0,
        toolCalls: 0,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
        ...(row.cost !== null ? { estimatedCost: row.cost } : {}),
      },
      sourceData: {
        dbPath: this.dbPath,
        ...(row.model ? { model: row.model } : {}),
      },
    };
  }

  async canHandle(projectPath: string): Promise<boolean> {
    return this.hasSessionsForProject(projectPath);
  }

  async hasSessionsForProject(projectPath: string): Promise<boolean> {
    const res = await this.discoverSessions({ projectPath, limit: 1 });
    return res.sessions.length > 0;
  }

  async discoverProjects(): Promise<string[]> {
    const db = await this.openDb();
    if (!db) return [];
    try {
      const rows = db
        .prepare("SELECT DISTINCT directory FROM session WHERE time_archived IS NULL AND directory IS NOT NULL")
        .all() as Array<{ directory: string }>;
      return rows.map((r) => r.directory).filter(Boolean);
    } catch {
      return [];
    } finally {
      db.close();
    }
  }

  async discoverSessions(options?: SessionDiscoveryOptions): Promise<SessionDiscoveryResult> {
    const db = await this.openDb();
    if (!db) {
      return { sessions: [], source: SOURCE, totalCount: 0, hasMore: false };
    }

    try {
      const rows = db
        .prepare(
          `SELECT s.id, s.directory, s.title, s.time_created, s.time_updated, s.time_archived,
                  s.model, s.cost, s.tokens_input, s.tokens_output, s.tokens_cache_read, s.tokens_cache_write,
                  (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS message_count
           FROM session s
           WHERE s.time_archived IS NULL
           ORDER BY s.time_updated DESC`,
        )
        .all() as SessionRow[];

      let entries = rows.map((r) => this.rowToEntry(db, r));

      if (options?.projectPath) {
        entries = entries.filter((e) => this.projectMatches(e.projectPath, options.projectPath!));
      }
      if (options?.since) {
        const sinceMs = options.since.getTime();
        entries = entries.filter((e) => new Date(e.created).getTime() >= sinceMs);
      }
      if (options?.until) {
        const untilMs = options.until.getTime();
        entries = entries.filter((e) => new Date(e.created).getTime() <= untilMs);
      }

      const sortBy = options?.sortBy || "modified";
      const sortOrder = options?.sortOrder || "desc";
      entries.sort((a, b) => {
        let cmp: number;
        if (sortBy === "created") {
          cmp = new Date(a.created).getTime() - new Date(b.created).getTime();
        } else if (sortBy === "messageCount") {
          cmp = a.messageCount - b.messageCount;
        } else {
          cmp = new Date(a.modified).getTime() - new Date(b.modified).getTime();
        }
        return sortOrder === "desc" ? -cmp : cmp;
      });

      const totalCount = entries.length;
      if (options?.limit && options.limit > 0) {
        entries = entries.slice(0, options.limit);
      }

      return {
        sessions: entries,
        source: SOURCE,
        totalCount,
        hasMore: totalCount > entries.length,
      };
    } catch {
      return { sessions: [], source: SOURCE, totalCount: 0, hasMore: false };
    } finally {
      db.close();
    }
  }

  async getSessionEntry(sessionId: string): Promise<NormalizedSessionEntry | null> {
    const rawId = sessionId.startsWith("opencode:") ? sessionId.slice("opencode:".length) : sessionId;
    const db = await this.openDb();
    if (!db) return null;
    try {
      const row = db
        .prepare(
          `SELECT s.id, s.directory, s.title, s.time_created, s.time_updated, s.time_archived,
                  s.model, s.cost, s.tokens_input, s.tokens_output, s.tokens_cache_read, s.tokens_cache_write,
                  (SELECT COUNT(*) FROM message m WHERE m.session_id = s.id) AS message_count
           FROM session s
           WHERE s.id = ?`,
        )
        .get(rawId) as SessionRow | undefined;
      return row ? this.rowToEntry(db, row) : null;
    } catch {
      return null;
    } finally {
      db.close();
    }
  }

  async getSession(sessionId: string): Promise<NormalizedSession | null> {
    const rawId = sessionId.startsWith("opencode:") ? sessionId.slice("opencode:".length) : sessionId;
    const db = await this.openDb();
    if (!db) return null;

    try {
      const sessionRow = db
        .prepare(
          `SELECT id, directory, title, time_created, time_updated, time_archived,
                  model, cost, tokens_input, tokens_output, tokens_cache_read, tokens_cache_write
           FROM session
           WHERE id = ?`,
        )
        .get(rawId) as SessionRow | undefined;
      if (!sessionRow) return null;

      const msgRows = db
        .prepare("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC")
        .all(rawId) as MessageRow[];

      const partRows = db
        .prepare("SELECT id, message_id, time_created, data FROM part WHERE session_id = ? ORDER BY time_created ASC")
        .all(rawId) as PartRow[];

      const partsByMessage = new Map<string, PartRow[]>();
      for (const p of partRows) {
        const list = partsByMessage.get(p.message_id) ?? [];
        list.push(p);
        partsByMessage.set(p.message_id, list);
      }

      const messages: NormalizedMessage[] = [];
      let userMessages = 0;
      let assistantMessages = 0;
      let toolCalls = 0;
      let firstUserPrompt = "";

      for (const mRow of msgRows) {
        const mData = parseJsonSafe<{
          role?: string;
          modelID?: string;
          providerID?: string;
          tokens?: { input?: number; output?: number; cache?: { read?: number; write?: number } };
        }>(mRow.data);
        const role = mData?.role === "user" ? "user" : mData?.role === "assistant" ? "assistant" : "system";
        const ts = epochToIso(mRow.time_created);
        const msgParts = partsByMessage.get(mRow.id) ?? [];

        const textChunks: string[] = [];
        const toolParts: Array<{
          id: string;
          tool: string;
          state?: {
            status?: string;
            input?: Record<string, unknown>;
            output?: unknown;
          };
        }> = [];

        for (const pRow of msgParts) {
          const pData = parseJsonSafe<{
            type?: string;
            text?: string;
            tool?: string;
            state?: {
              status?: string;
              input?: Record<string, unknown>;
              output?: unknown;
            };
          }>(pRow.data);
          if (!pData) continue;
          if (pData.type === "text" && typeof pData.text === "string" && pData.text.trim()) {
            textChunks.push(pData.text.trim());
          } else if (pData.type === "tool" && pData.tool) {
            toolParts.push({
              id: pRow.id,
              tool: pData.tool,
              state: pData.state,
            });
          }
        }

        const joinedText = textChunks.join("\n").trim();
        if (joinedText) {
          if (role === "user") {
            userMessages++;
            if (!firstUserPrompt) firstUserPrompt = joinedText;
          } else if (role === "assistant") {
            assistantMessages++;
          }

          let tokens: NormalizedTokenUsage | undefined;
          if (mData?.tokens) {
            const inp = mData.tokens.input ?? 0;
            const out = mData.tokens.output ?? 0;
            const cr = mData.tokens.cache?.read ?? 0;
            const cw = mData.tokens.cache?.write ?? 0;
            tokens = {
              input: inp,
              output: out,
              cacheRead: cr,
              cacheWrite: cw,
              total: inp + out + cr + cw,
            };
          }

          messages.push({
            id: mRow.id,
            role,
            content: joinedText,
            timestamp: ts,
            ...(mData?.modelID ? { model: mData.modelID } : {}),
            ...(tokens ? { tokens } : {}),
          });
        }

        for (const tp of toolParts) {
          toolCalls++;
          const outText =
            typeof tp.state?.output === "string"
              ? tp.state.output
              : tp.state?.output !== undefined
                ? JSON.stringify(tp.state.output)
                : undefined;
          messages.push({
            id: tp.id,
            role: "tool",
            content: `Tool: ${tp.tool}`,
            timestamp: ts,
            tool: {
              name: tp.tool,
              ...(tp.state?.input ? { input: tp.state.input } : {}),
              ...(outText !== undefined ? { output: outText } : {}),
              ...(tp.state?.status === "error" ? { isError: true } : {}),
            },
          });
        }
      }

      const inputTokens = sessionRow.tokens_input ?? 0;
      const outputTokens = sessionRow.tokens_output ?? 0;
      const cacheReadTokens = sessionRow.tokens_cache_read ?? 0;
      const cacheWriteTokens = sessionRow.tokens_cache_write ?? 0;

      const metrics: SessionMetrics = {
        userMessages,
        assistantMessages,
        toolCalls,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
        ...(sessionRow.cost !== null ? { estimatedCost: sessionRow.cost } : {}),
      };

      const title = sessionRow.title?.trim() || firstUserPrompt || sessionRow.id;

      return {
        id: `opencode:${sessionRow.id}`,
        source: SOURCE,
        sourceId: sessionRow.id,
        ...(sessionRow.directory ? { projectPath: sessionRow.directory } : {}),
        created: epochToIso(sessionRow.time_created),
        modified: epochToIso(sessionRow.time_updated || sessionRow.time_created),
        messages,
        messageCount: messages.length,
        firstPrompt: title.slice(0, 500),
        metrics,
        location: "local",
        sourceData: {
          dbPath: this.dbPath,
          ...(sessionRow.model ? { model: sessionRow.model } : {}),
        },
      };
    } catch {
      return null;
    } finally {
      db.close();
    }
  }

  async getMessages(sessionId: string): Promise<NormalizedMessage[]> {
    const session = await this.getSession(sessionId);
    return session?.messages ?? [];
  }
}

export function createOpenCodeAdapter(options?: OpenCodeAdapterOptions): OpenCodeAdapter {
  return new OpenCodeAdapter(options);
}
