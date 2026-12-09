/**
 * OpenAI Codex CLI session adapter
 *
 * Reads local Codex rollout transcripts from:
 *   ~/.codex/sessions/YYYY/MM/DD/rollout-<utc>-<id>.jsonl
 *
 * Supports both legacy v1 rollout entries (top-level header, message, function_call)
 * and v2 envelope entries (session_meta, response_item, event_msg).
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

const SOURCE: SessionSource = "codex";

export interface CodexAdapterOptions {
  baseDir?: string;
}

interface CodexContentPart {
  type?: string;
  text?: string;
}

interface ParsedCodexFile {
  sessionId: string;
  projectPath?: string;
  gitBranch?: string;
  created: string;
  modified: string;
  firstPrompt: string;
  messages: NormalizedMessage[];
  metrics: SessionMetrics;
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object") continue;
    const part = item as CodexContentPart;
    if (typeof part.text === "string" && part.text.trim()) {
      parts.push(part.text.trim());
    }
  }
  return parts.join("\n").trim();
}

function isBoilerplatePrompt(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith("<environment_context>") ||
    trimmed.startsWith("<user_instructions>") ||
    trimmed.startsWith("# AGENTS.md instructions")
  );
}

function parseJsonObjectSafe(raw: unknown): Record<string, unknown> | undefined {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      return { value: parsed };
    } catch {
      return raw.trim() ? { raw } : undefined;
    }
  }
  return undefined;
}

function extractCwdFromText(text: string): string | undefined {
  const match = text.match(/<cwd>\s*([^\n<]+?)\s*<\/cwd>/i);
  if (match?.[1]?.trim()) return match[1].trim();
  return undefined;
}

export class CodexAdapter implements SessionAdapter {
  readonly source: SessionSource = SOURCE;
  readonly displayName = "Codex CLI";

  private baseDir: string;
  private idToPath = new Map<string, string>();

  constructor(options?: CodexAdapterOptions) {
    const codexHome = process.env.CODEX_HOME || join(homedir(), ".codex");
    this.baseDir = options?.baseDir || join(codexHome, "sessions");
  }

  getSourceLocation(): string {
    return this.baseDir;
  }

  private async collectJsonlFiles(dir: string): Promise<Array<{ filePath: string; mtimeMs: number; birthtimeMs: number }>> {
    const results: Array<{ filePath: string; mtimeMs: number; birthtimeMs: number }> = [];

    const walk = async (curDir: string) => {
      let entries;
      try {
        entries = await readdir(curDir, { withFileTypes: true });
      } catch {
        return;
      }
      await Promise.all(
        entries.map(async (e) => {
          const full = join(curDir, e.name);
          if (e.isDirectory()) {
            await walk(full);
          } else if (e.isFile() && e.name.endsWith(".jsonl")) {
            try {
              const st = await stat(full);
              if (st.size > 0) {
                results.push({
                  filePath: full,
                  mtimeMs: st.mtimeMs,
                  birthtimeMs: st.birthtimeMs || st.mtimeMs,
                });
              }
            } catch {
              // ignore unreadable file
            }
          }
        }),
      );
    };

    await walk(dir);
    results.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return results;
  }

  private async parseFile(
    filePath: string,
    fallbackBirthtimeMs: number,
    fallbackMtimeMs: number,
  ): Promise<ParsedCodexFile | null> {
    let raw: string;
    try {
      raw = await readFile(filePath, "utf-8");
    } catch {
      return null;
    }

    const lines = raw.split("\n").filter((l) => l.trim().length > 0);
    if (lines.length === 0) return null;

    let sessionId = basename(filePath, ".jsonl");
    let projectPath: string | undefined;
    let gitBranch: string | undefined;
    let created = "";
    let modified = "";

    const messages: NormalizedMessage[] = [];
    const fallbackEvents: NormalizedMessage[] = [];
    const toolByCallId = new Map<string, NormalizedMessage>();
    let firstNonBoilerplatePrompt = "";
    let firstAnyPrompt = "";

    for (let i = 0; i < lines.length; i++) {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(lines[i]!) as Record<string, unknown>;
      } catch {
        continue;
      }

      const outerTs = typeof obj.timestamp === "string" ? obj.timestamp : undefined;
      if (outerTs) {
        if (!created) created = outerTs;
        modified = outerTs;
      }

      // v1 header line (no `type`, has `id` + `timestamp`/`instructions`)
      if (i === 0 && !obj.type && typeof obj.id === "string") {
        sessionId = obj.id;
        const git = obj.git as { branch?: string } | undefined;
        if (git?.branch) gitBranch = git.branch;
        if (typeof obj.cwd === "string") projectPath = obj.cwd;
        continue;
      }

      // v2 session_meta
      if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
        const payload = obj.payload as Record<string, unknown>;
        if (typeof payload.id === "string") sessionId = payload.id;
        if (typeof payload.cwd === "string") projectPath = payload.cwd;
        if (typeof payload.timestamp === "string") {
          if (!created) created = payload.timestamp;
          modified = payload.timestamp;
        }
        const git = payload.git as { branch?: string } | undefined;
        if (git?.branch) gitBranch = git.branch;
        continue;
      }

      // v2 event_msg fallback
      if (obj.type === "event_msg" && obj.payload && typeof obj.payload === "object") {
        const p = obj.payload as Record<string, unknown>;
        const text = typeof p.message === "string" ? p.message.trim() : typeof p.text === "string" ? p.text.trim() : "";
        if (text && (p.type === "user_message" || p.type === "agent_message")) {
          const role = p.type === "user_message" ? "user" : "assistant";
          fallbackEvents.push({
            id: `cx-ev-${fallbackEvents.length}`,
            role,
            content: text,
            timestamp: outerTs,
          });
          if (role === "user") {
            if (!firstAnyPrompt) firstAnyPrompt = text;
            if (!firstNonBoilerplatePrompt && !isBoilerplatePrompt(text)) {
              firstNonBoilerplatePrompt = text;
            }
          }
        }
        continue;
      }

      // Unwrap v2 response_item or treat v1 item directly
      const item =
        obj.type === "response_item" && obj.payload && typeof obj.payload === "object"
          ? (obj.payload as Record<string, unknown>)
          : obj;

      const itemType = item.type;
      if (itemType === "message") {
        const roleRaw = item.role;
        const role: "user" | "assistant" | "system" =
          roleRaw === "user" ? "user" : roleRaw === "assistant" ? "assistant" : "system";
        const text = extractMessageText(item.content);
        if (!text) continue;

        if (!projectPath) {
          const detectedCwd = extractCwdFromText(text);
          if (detectedCwd) projectPath = detectedCwd;
        }

        if (role === "user") {
          if (!firstAnyPrompt) firstAnyPrompt = text;
          if (!firstNonBoilerplatePrompt && !isBoilerplatePrompt(text)) {
            firstNonBoilerplatePrompt = text;
          }
        }

        messages.push({
          id: typeof item.id === "string" ? item.id : `cx-msg-${messages.length}`,
          role,
          content: text,
          timestamp: outerTs,
        });
      } else if (itemType === "function_call" || itemType === "custom_tool_call") {
        const name = typeof item.name === "string" ? item.name : "tool";
        const callId = typeof item.call_id === "string" ? item.call_id : undefined;
        const input = parseJsonObjectSafe(item.arguments ?? item.input);
        const toolMsg: NormalizedMessage = {
          id: callId || (typeof item.id === "string" ? item.id : `cx-tool-${messages.length}`),
          role: "tool",
          content: `Tool: ${name}`,
          timestamp: outerTs,
          tool: {
            name,
            ...(input ? { input } : {}),
          },
        };
        if (callId) toolByCallId.set(callId, toolMsg);
        messages.push(toolMsg);
      } else if (itemType === "function_call_output" || itemType === "custom_tool_call_output") {
        const callId = typeof item.call_id === "string" ? item.call_id : undefined;
        const output =
          typeof item.output === "string"
            ? item.output
            : item.output !== undefined
              ? JSON.stringify(item.output)
              : "";
        const prior = callId ? toolByCallId.get(callId) : undefined;
        if (prior?.tool) {
          prior.tool.output = output;
        } else {
          messages.push({
            id: callId ? `${callId}-out` : `cx-out-${messages.length}`,
            role: "tool",
            content: output || "Tool output",
            timestamp: outerTs,
            tool: {
              name: "tool_output",
              output,
            },
          });
        }
      }
    }

    const finalMessages = messages.length > 0 ? messages : fallbackEvents;
    const nonBoilerplateMsgs = finalMessages.filter(
      (m) => !(m.role === "user" && isBoilerplatePrompt(m.content) && finalMessages.some((o) => o.role === "user" && !isBoilerplatePrompt(o.content))),
    );

    const userMessages = nonBoilerplateMsgs.filter((m) => m.role === "user").length;
    const assistantMessages = nonBoilerplateMsgs.filter((m) => m.role === "assistant").length;
    const toolCalls = nonBoilerplateMsgs.filter((m) => m.role === "tool").length;

    const fallbackCreated = new Date(fallbackBirthtimeMs).toISOString();
    const fallbackModified = new Date(fallbackMtimeMs).toISOString();

    this.idToPath.set(sessionId, filePath);

    return {
      sessionId,
      projectPath,
      gitBranch,
      created: created || fallbackCreated,
      modified: modified || fallbackModified,
      firstPrompt: (firstNonBoilerplatePrompt || firstAnyPrompt || `(codex ${sessionId.slice(0, 8)})`).slice(0, 500),
      messages: nonBoilerplateMsgs,
      metrics: {
        userMessages,
        assistantMessages,
        toolCalls,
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
    const files = await this.collectJsonlFiles(this.baseDir);
    const projects = new Set<string>();
    for (const f of files) {
      const parsed = await this.parseFile(f.filePath, f.birthtimeMs, f.mtimeMs);
      if (parsed?.projectPath) projects.add(parsed.projectPath);
    }
    return Array.from(projects);
  }

  async discoverSessions(options?: SessionDiscoveryOptions): Promise<SessionDiscoveryResult> {
    const files = await this.collectJsonlFiles(this.baseDir);
    const parsedAll = await Promise.all(
      files.map((f) => this.parseFile(f.filePath, f.birthtimeMs, f.mtimeMs).then((p) => ({ p, f }))),
    );

    let entries: NormalizedSessionEntry[] = [];
    for (const { p, f } of parsedAll) {
      if (!p) continue;
      entries.push({
        id: `codex:${p.sessionId}`,
        source: SOURCE,
        sourceId: p.sessionId,
        ...(p.projectPath ? { projectPath: p.projectPath } : {}),
        ...(p.gitBranch ? { gitBranch: p.gitBranch } : {}),
        created: p.created,
        modified: p.modified,
        messageCount: p.messages.length,
        firstPrompt: p.firstPrompt,
        location: "local",
        metrics: p.metrics,
        sourceData: { filePath: f.filePath },
      });
    }

    if (options?.projectPath) {
      entries = entries.filter((e) => this.projectMatches(e.projectPath, options.projectPath!));
    }
    if (options?.gitBranch) {
      entries = entries.filter((e) => e.gitBranch === options.gitBranch);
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

  private async resolveSessionFile(sessionId: string): Promise<{ filePath: string; st: { mtimeMs: number; birthtimeMs: number } } | null> {
    const rawId = sessionId.startsWith("codex:") ? sessionId.slice("codex:".length) : sessionId;
    const cached = this.idToPath.get(rawId);
    if (cached) {
      try {
        const st = await stat(cached);
        return { filePath: cached, st: { mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs } };
      } catch {
        this.idToPath.delete(rawId);
      }
    }

    const files = await this.collectJsonlFiles(this.baseDir);
    for (const f of files) {
      if (basename(f.filePath, ".jsonl") === rawId || f.filePath.includes(rawId)) {
        return { filePath: f.filePath, st: { mtimeMs: f.mtimeMs, birthtimeMs: f.birthtimeMs } };
      }
      const parsed = await this.parseFile(f.filePath, f.birthtimeMs, f.mtimeMs);
      if (parsed?.sessionId === rawId) {
        return { filePath: f.filePath, st: { mtimeMs: f.mtimeMs, birthtimeMs: f.birthtimeMs } };
      }
    }
    return null;
  }

  async getSessionEntry(sessionId: string): Promise<NormalizedSessionEntry | null> {
    const resolved = await this.resolveSessionFile(sessionId);
    if (!resolved) return null;
    const parsed = await this.parseFile(resolved.filePath, resolved.st.birthtimeMs, resolved.st.mtimeMs);
    if (!parsed) return null;
    return {
      id: `codex:${parsed.sessionId}`,
      source: SOURCE,
      sourceId: parsed.sessionId,
      ...(parsed.projectPath ? { projectPath: parsed.projectPath } : {}),
      ...(parsed.gitBranch ? { gitBranch: parsed.gitBranch } : {}),
      created: parsed.created,
      modified: parsed.modified,
      messageCount: parsed.messages.length,
      firstPrompt: parsed.firstPrompt,
      location: "local",
      metrics: parsed.metrics,
      sourceData: { filePath: resolved.filePath },
    };
  }

  async getSession(sessionId: string): Promise<NormalizedSession | null> {
    const resolved = await this.resolveSessionFile(sessionId);
    if (!resolved) return null;
    const parsed = await this.parseFile(resolved.filePath, resolved.st.birthtimeMs, resolved.st.mtimeMs);
    if (!parsed) return null;
    return {
      id: `codex:${parsed.sessionId}`,
      source: SOURCE,
      sourceId: parsed.sessionId,
      ...(parsed.projectPath ? { projectPath: parsed.projectPath } : {}),
      ...(parsed.gitBranch ? { gitBranch: parsed.gitBranch } : {}),
      created: parsed.created,
      modified: parsed.modified,
      messages: parsed.messages,
      messageCount: parsed.messages.length,
      firstPrompt: parsed.firstPrompt,
      metrics: parsed.metrics,
      location: "local",
      sourceData: { filePath: resolved.filePath },
    };
  }

  async getMessages(sessionId: string): Promise<NormalizedMessage[]> {
    const session = await this.getSession(sessionId);
    return session?.messages ?? [];
  }
}

export function createCodexAdapter(options?: CodexAdapterOptions): CodexAdapter {
  return new CodexAdapter(options);
}
