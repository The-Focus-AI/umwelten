/**
 * Gemini CLI session adapter
 *
 * Reads local Gemini CLI sessions from:
 *   ~/.gemini/tmp/<project-dir>/chats/session-*.{json,jsonl}
 */

import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { SessionAdapter } from "./adapter.js";
import type {
  NormalizedMessage,
  NormalizedSession,
  NormalizedSessionEntry,
  SessionDiscoveryOptions,
  SessionDiscoveryResult,
  SessionMetrics,
  SessionSource,
} from "../types/normalized-types.js";

const SOURCE: SessionSource = "gemini-cli";

export interface GeminiCliAdapterOptions {
  baseDir?: string;
}

interface GeminiToolCallRaw {
  name?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  status?: string;
}

interface GeminiMessageRaw {
  id?: string;
  type?: string;
  role?: string;
  content?: string | Array<{ text?: string }>;
  timestamp?: string;
  model?: string;
  toolCalls?: GeminiToolCallRaw[];
  tokens?: {
    input?: number;
    output?: number;
    cached?: number;
    total?: number;
  };
}

interface GeminiSessionFile {
  sessionId?: string;
  startTime?: string;
  lastUpdated?: string;
  messages?: GeminiMessageRaw[];
}

function extractGeminiContent(content: GeminiMessageRaw["content"]): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((p) => (p && typeof p.text === "string" ? p.text : ""))
    .join("\n")
    .trim();
}

export class GeminiCliAdapter implements SessionAdapter {
  readonly source: SessionSource = SOURCE;
  readonly displayName = "Gemini CLI";

  private baseDir: string;

  constructor(options?: GeminiCliAdapterOptions) {
    this.baseDir = options?.baseDir || join(homedir(), ".gemini", "tmp");
  }

  getSourceLocation(): string {
    return this.baseDir;
  }

  private async readProjectRoot(projectDirPath: string): Promise<string | undefined> {
    try {
      const content = await readFile(join(projectDirPath, ".project_root"), "utf-8");
      const trimmed = content.trim();
      return trimmed || undefined;
    } catch {
      return undefined;
    }
  }

  private async findChatFiles(): Promise<
    Array<{ projectDirName: string; projectPath?: string; filePath: string; mtimeMs: number; birthtimeMs: number }>
  > {
    let dirs;
    try {
      dirs = await readdir(this.baseDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const found: Array<{
      projectDirName: string;
      projectPath?: string;
      filePath: string;
      mtimeMs: number;
      birthtimeMs: number;
    }> = [];

    await Promise.all(
      dirs
        .filter((d) => d.isDirectory())
        .map(async (d) => {
          const projectDirPath = join(this.baseDir, d.name);
          const chatsDir = join(projectDirPath, "chats");
          let chatFiles: string[];
          try {
            chatFiles = (await readdir(chatsDir)).filter(
              (f) => f.startsWith("session-") && (f.endsWith(".json") || f.endsWith(".jsonl")),
            );
          } catch {
            return;
          }
          if (chatFiles.length === 0) return;
          const projectPath = await this.readProjectRoot(projectDirPath);

          await Promise.all(
            chatFiles.map(async (f) => {
              const filePath = join(chatsDir, f);
              try {
                const st = await stat(filePath);
                if (st.size > 0) {
                  found.push({
                    projectDirName: d.name,
                    projectPath,
                    filePath,
                    mtimeMs: st.mtimeMs,
                    birthtimeMs: st.birthtimeMs || st.mtimeMs,
                  });
                }
              } catch {
                // Skip unreadable
              }
            }),
          );
        }),
    );

    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return found;
  }

  private async parseSessionFile(candidate: {
    projectDirName: string;
    projectPath?: string;
    filePath: string;
    mtimeMs: number;
    birthtimeMs: number;
  }): Promise<NormalizedSession | null> {
    let raw: string;
    try {
      raw = await readFile(candidate.filePath, "utf-8");
    } catch {
      return null;
    }

    let rawMessages: GeminiMessageRaw[] = [];
    let sessionId = basename(candidate.filePath).replace(/\.(jsonl|json)$/, "");
    let created = "";
    let modified = "";

    if (candidate.filePath.endsWith(".jsonl")) {
      for (const line of raw.split("\n")) {
        if (!line.trim()) continue;
        try {
          rawMessages.push(JSON.parse(line) as GeminiMessageRaw);
        } catch {
          // Skip malformed line
        }
      }
    } else {
      try {
        const parsed = JSON.parse(raw) as GeminiSessionFile;
        if (parsed.sessionId) sessionId = parsed.sessionId;
        if (parsed.startTime) created = parsed.startTime;
        if (parsed.lastUpdated) modified = parsed.lastUpdated;
        if (Array.isArray(parsed.messages)) {
          rawMessages = parsed.messages;
        }
      } catch {
        return null;
      }
    }

    const messages: NormalizedMessage[] = [];
    let firstPrompt = "";
    let userMessages = 0;
    let assistantMessages = 0;
    let toolCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;

    for (let i = 0; i < rawMessages.length; i++) {
      const m = rawMessages[i]!;
      if (m.timestamp) {
        if (!created) created = m.timestamp;
        modified = m.timestamp;
      }

      const typeLower = (m.type || m.role || "").toLowerCase();
      const role: NormalizedMessage["role"] =
        typeLower === "user"
          ? "user"
          : typeLower === "gemini" || typeLower === "model" || typeLower === "assistant"
            ? "assistant"
            : "system";

      const text = extractGeminiContent(m.content);
      if (text) {
        if (role === "user") {
          userMessages++;
          if (!firstPrompt) firstPrompt = text.slice(0, 500);
        } else if (role === "assistant") {
          assistantMessages++;
        }

        if (m.tokens) {
          inputTokens += m.tokens.input ?? 0;
          outputTokens += m.tokens.output ?? 0;
          cacheReadTokens += m.tokens.cached ?? 0;
        }

        messages.push({
          id: m.id || `gem-${i}`,
          role,
          content: text,
          timestamp: m.timestamp,
          ...(m.model ? { model: m.model } : {}),
          ...(m.tokens
            ? {
                tokens: {
                  input: m.tokens.input,
                  output: m.tokens.output,
                  cacheRead: m.tokens.cached,
                  total: m.tokens.total,
                },
              }
            : {}),
        });
      }

      if (Array.isArray(m.toolCalls)) {
        for (let t = 0; t < m.toolCalls.length; t++) {
          const tc = m.toolCalls[t]!;
          if (!tc?.name) continue;
          toolCalls++;
          messages.push({
            id: `${m.id || `gem-${i}`}-tool-${t}`,
            role: "tool",
            content: `Tool: ${tc.name}`,
            timestamp: m.timestamp,
            tool: {
              name: tc.name,
              ...(tc.args ? { input: tc.args } : {}),
              ...(tc.result !== undefined
                ? { output: typeof tc.result === "string" ? tc.result : JSON.stringify(tc.result) }
                : {}),
              ...(tc.status === "error" ? { isError: true } : {}),
            },
          });
        }
      }
    }

    const fallbackCreated = new Date(candidate.birthtimeMs).toISOString();
    const fallbackModified = new Date(candidate.mtimeMs).toISOString();
    const metrics: SessionMetrics = {
      userMessages,
      assistantMessages,
      toolCalls,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens,
    };

    const fullId = `gemini-cli:${candidate.projectDirName}:${sessionId}`;
    return {
      id: fullId,
      source: SOURCE,
      sourceId: sessionId,
      ...(candidate.projectPath ? { projectPath: candidate.projectPath } : {}),
      created: created || fallbackCreated,
      modified: modified || fallbackModified,
      messages,
      messageCount: messages.length,
      firstPrompt: firstPrompt || `(gemini-cli ${sessionId.slice(0, 8)})`,
      metrics,
      location: "local",
      sourceData: {
        projectDirName: candidate.projectDirName,
        filePath: candidate.filePath,
      },
    };
  }

  private projectMatches(entryPath: string | undefined, requestedPath: string): boolean {
    if (!entryPath) return false;
    const normEntry = resolve(entryPath).replace(/\/$/, "");
    const normReq = resolve(requestedPath).replace(/\/$/, "");
    return normEntry === normReq || normEntry.startsWith(`${normReq}/`);
  }

  async canHandle(projectPath: string): Promise<boolean> {
    return this.hasSessionsForProject(projectPath);
  }

  async hasSessionsForProject(projectPath: string): Promise<boolean> {
    const res = await this.discoverSessions({ projectPath, limit: 1 });
    return res.sessions.length > 0;
  }

  async discoverProjects(): Promise<string[]> {
    const files = await this.findChatFiles();
    const projects = new Set<string>();
    for (const f of files) {
      if (f.projectPath) projects.add(f.projectPath);
    }
    return Array.from(projects);
  }

  async discoverSessions(options?: SessionDiscoveryOptions): Promise<SessionDiscoveryResult> {
    const files = await this.findChatFiles();
    const parsed = await Promise.all(files.map((f) => this.parseSessionFile(f)));

    let entries: NormalizedSessionEntry[] = parsed
      .filter((s): s is NormalizedSession => s !== null)
      .map((s) => ({
        id: s.id,
        source: s.source,
        sourceId: s.sourceId,
        ...(s.projectPath ? { projectPath: s.projectPath } : {}),
        created: s.created,
        modified: s.modified,
        messageCount: s.messageCount,
        firstPrompt: s.firstPrompt,
        metrics: s.metrics,
        location: "local" as const,
        sourceData: s.sourceData,
      }));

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
  }

  async getSessionEntry(sessionId: string): Promise<NormalizedSessionEntry | null> {
    const session = await this.getSession(sessionId);
    if (!session) return null;
    return {
      id: session.id,
      source: session.source,
      sourceId: session.sourceId,
      ...(session.projectPath ? { projectPath: session.projectPath } : {}),
      created: session.created,
      modified: session.modified,
      messageCount: session.messageCount,
      firstPrompt: session.firstPrompt,
      metrics: session.metrics,
      location: "local",
      sourceData: session.sourceData,
    };
  }

  async getSession(sessionId: string): Promise<NormalizedSession | null> {
    const files = await this.findChatFiles();
    for (const f of files) {
      const parsed = await this.parseSessionFile(f);
      if (parsed && (parsed.id === sessionId || parsed.sourceId === sessionId)) {
        return parsed;
      }
    }
    return null;
  }

  async getMessages(sessionId: string): Promise<NormalizedMessage[]> {
    const session = await this.getSession(sessionId);
    return session?.messages ?? [];
  }
}

export function createGeminiCliAdapter(options?: GeminiCliAdapterOptions): GeminiCliAdapter {
  return new GeminiCliAdapter(options);
}
