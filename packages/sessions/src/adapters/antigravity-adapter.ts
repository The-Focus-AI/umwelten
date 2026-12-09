/**
 * Antigravity session adapter
 *
 * Reads local Antigravity conversation transcripts from:
 *   ~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript.jsonl
 */

import { access, readFile, readdir, stat } from "node:fs/promises";
import { constants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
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

const SOURCE: SessionSource = "antigravity";

export interface AntigravityAdapterOptions {
  baseDir?: string;
}

interface AntigravityToolCall {
  name?: string;
  args?: Record<string, unknown> | string;
}

interface AntigravityStep {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  thinking?: string;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  tool_calls?: AntigravityToolCall[];
  error?: unknown;
}

interface CachedMetadata {
  mtimeMs: number;
  size: number;
  entry: NormalizedSessionEntry;
}

function cleanUserInput(raw: string): string {
  const reqMatch = raw.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  const extracted = reqMatch ? reqMatch[1] : raw;
  return extracted
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "")
    .trim();
}

const PATH_ARG_KEYS = ["Path", "path", "TargetFile", "SearchPath", "DirectoryPath", "Cwd", "cwd", "AbsolutePath"];

function extractToolPaths(steps: AntigravityStep[]): string[] {
  const paths: string[] = [];
  for (const step of steps) {
    if (!Array.isArray(step.tool_calls)) continue;
    for (const tc of step.tool_calls) {
      if (!tc?.args || typeof tc.args !== "object") continue;
      const args = tc.args as Record<string, unknown>;
      for (const k of PATH_ARG_KEYS) {
        const v = args[k];
        if (typeof v === "string" && v.startsWith("/") && !v.includes("/.gemini/antigravity/")) {
          paths.push(v);
        }
      }
    }
  }
  return paths;
}

function commonDirectoryAncestor(paths: string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const dirs = paths.map((p) => {
    // Strip filename-like leaf when it has an extension or looks like a file
    const resolved = resolve(p);
    const dir = /\.[a-z0-9]{1,8}$/i.test(resolved) ? dirname(resolved) : resolved;
    return dir.split("/").filter(Boolean);
  });
  let common = dirs[0]!;
  for (let i = 1; i < dirs.length; i++) {
    const cur = dirs[i]!;
    let j = 0;
    while (j < common.length && j < cur.length && common[j] === cur[j]) {
      j++;
    }
    common = common.slice(0, j);
    if (common.length === 0) break;
  }
  if (common.length <= 2 && common[0] === "Users") {
    // Don't collapse unrelated files all the way down to /Users/name
    const first = dirs[0]!;
    if (first.length >= 4) return "/" + first.slice(0, 4).join("/");
  }
  return common.length > 0 ? "/" + common.join("/") : undefined;
}

export class AntigravityAdapter implements SessionAdapter {
  readonly source: SessionSource = SOURCE;
  readonly displayName = "Antigravity";

  private baseDir: string;
  private metadataCache = new Map<string, CachedMetadata>();
  private gitRootCache = new Map<string, string | null>();

  constructor(options?: AntigravityAdapterOptions) {
    this.baseDir =
      options?.baseDir ||
      process.env.ANTIGRAVITY_BRAIN_DIR ||
      join(homedir(), ".gemini", "antigravity", "brain");
  }

  getSourceLocation(): string {
    return this.baseDir;
  }

  private transcriptPath(conversationId: string): string {
    return join(this.baseDir, conversationId, ".system_generated", "logs", "transcript.jsonl");
  }

  private resolveProjectFromPaths(steps: AntigravityStep[]): string | undefined {
    const paths = extractToolPaths(steps);
    const ancestor = commonDirectoryAncestor(paths);
    if (!ancestor) return undefined;
    // Walk up from ancestor to find git repo root (cached)
    let cur = ancestor;
    for (let depth = 0; depth < 6; depth++) {
      if (cur === "/" || cur === homedir()) break;
      const cached = this.gitRootCache.get(cur);
      if (cached !== undefined) {
        if (cached) return cached;
      } else {
        const hasGit = existsSync(join(cur, ".git"));
        this.gitRootCache.set(cur, hasGit ? cur : null);
        if (hasGit) return cur;
      }
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return ancestor;
  }

  private async listTranscriptCandidates(): Promise<
    Array<{ conversationId: string; filePath: string; mtimeMs: number; size: number; birthtimeMs: number }>
  > {
    let entries;
    try {
      entries = await readdir(this.baseDir, { withFileTypes: true });
    } catch {
      return [];
    }

    const candidates: Array<{
      conversationId: string;
      filePath: string;
      mtimeMs: number;
      size: number;
      birthtimeMs: number;
    }> = [];

    await Promise.all(
      entries
        .filter((e) => e.isDirectory())
        .map(async (e) => {
          const filePath = this.transcriptPath(e.name);
          try {
            const st = await stat(filePath);
            if (st.size > 0) {
              candidates.push({
                conversationId: e.name,
                filePath,
                mtimeMs: st.mtimeMs,
                size: st.size,
                birthtimeMs: st.birthtimeMs || st.mtimeMs,
              });
            }
          } catch {
            // No transcript.jsonl in this brain directory
          }
        }),
    );

    candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return candidates;
  }

  private parseSteps(raw: string): AntigravityStep[] {
    const steps: AntigravityStep[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        steps.push(JSON.parse(line) as AntigravityStep);
      } catch {
        // Skip malformed line
      }
    }
    return steps;
  }

  private async getOrBuildEntry(cand: {
    conversationId: string;
    filePath: string;
    mtimeMs: number;
    size: number;
    birthtimeMs: number;
  }): Promise<NormalizedSessionEntry | null> {
    const cached = this.metadataCache.get(cand.filePath);
    if (cached && cached.mtimeMs === cand.mtimeMs && cached.size === cand.size) {
      return cached.entry;
    }

    let raw: string;
    try {
      raw = await readFile(cand.filePath, "utf-8");
    } catch {
      return null;
    }

    const steps = this.parseSteps(raw);
    let firstPrompt = "";
    let created = "";
    let modified = "";
    let messageCount = 0;
    let userMessages = 0;
    let assistantMessages = 0;
    let toolCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;

    for (const step of steps) {
      if (step.created_at) {
        if (!created) created = step.created_at;
        modified = step.created_at;
      }
      if (step.type === "USER_INPUT") {
        userMessages++;
        messageCount++;
        if (!firstPrompt && typeof step.content === "string") {
          const cleaned = cleanUserInput(step.content);
          if (cleaned) firstPrompt = cleaned.slice(0, 500);
        }
      } else if (step.type === "PLANNER_RESPONSE") {
        assistantMessages++;
        messageCount++;
        if (Array.isArray(step.tool_calls)) {
          toolCalls += step.tool_calls.length;
        }
        inputTokens += step.input_tokens ?? 0;
        outputTokens += step.output_tokens ?? 0;
        cacheReadTokens += step.cache_read_tokens ?? 0;
      }
    }

    if (messageCount === 0) return null;

    const fallbackCreated = new Date(cand.birthtimeMs).toISOString();
    const fallbackModified = new Date(cand.mtimeMs).toISOString();
    const projectPath = this.resolveProjectFromPaths(steps);

    const entry: NormalizedSessionEntry = {
      id: `antigravity:${cand.conversationId}`,
      source: SOURCE,
      sourceId: cand.conversationId,
      ...(projectPath ? { projectPath } : {}),
      created: created || fallbackCreated,
      modified: modified || fallbackModified,
      messageCount,
      firstPrompt: firstPrompt || `(antigravity ${cand.conversationId.slice(0, 8)})`,
      location: "local",
      metrics: {
        userMessages,
        assistantMessages,
        toolCalls,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        totalTokens: inputTokens + outputTokens + cacheReadTokens,
      },
      sourceData: {
        filePath: cand.filePath,
      },
    };

    this.metadataCache.set(cand.filePath, {
      mtimeMs: cand.mtimeMs,
      size: cand.size,
      entry,
    });

    return entry;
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
    const result = await this.discoverSessions({ projectPath, limit: 1 });
    return result.sessions.length > 0;
  }

  async discoverProjects(): Promise<string[]> {
    const candidates = await this.listTranscriptCandidates();
    const projects = new Set<string>();
    for (const c of candidates.slice(0, 200)) {
      const entry = await this.getOrBuildEntry(c);
      if (entry?.projectPath) projects.add(entry.projectPath);
    }
    return Array.from(projects);
  }

  async discoverSessions(options?: SessionDiscoveryOptions): Promise<SessionDiscoveryResult> {
    const candidates = await this.listTranscriptCandidates();
    const scanCap = options?.projectPath
      ? 250
      : options?.limit && options.limit > 0 && !options.since && !options.until
        ? Math.max(options.limit * 2, 120)
        : candidates.length;

    const slice = candidates.slice(0, scanCap);
    const built = await Promise.all(slice.map((c) => this.getOrBuildEntry(c)));
    let entries = built.filter((e): e is NormalizedSessionEntry => e !== null);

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

    const totalCount = options?.projectPath
      ? entries.length
      : Math.max(entries.length, candidates.length);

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
    const convId = sessionId.startsWith("antigravity:")
      ? sessionId.slice("antigravity:".length)
      : sessionId;
    const filePath = this.transcriptPath(convId);
    try {
      await access(filePath, constants.R_OK);
      const st = await stat(filePath);
      return this.getOrBuildEntry({
        conversationId: convId,
        filePath,
        mtimeMs: st.mtimeMs,
        size: st.size,
        birthtimeMs: st.birthtimeMs || st.mtimeMs,
      });
    } catch {
      return null;
    }
  }

  async getSession(sessionId: string): Promise<NormalizedSession | null> {
    const convId = sessionId.startsWith("antigravity:")
      ? sessionId.slice("antigravity:".length)
      : sessionId;
    const filePath = this.transcriptPath(convId);

    let raw: string;
    let st;
    try {
      st = await stat(filePath);
      raw = await readFile(filePath, "utf-8");
    } catch {
      return null;
    }

    const steps = this.parseSteps(raw);
    const messages: NormalizedMessage[] = [];
    let firstPrompt = "";
    let created = "";
    let modified = "";
    let userMessages = 0;
    let assistantMessages = 0;
    let toolCalls = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      const stepIdx = step.step_index ?? i;
      if (step.created_at) {
        if (!created) created = step.created_at;
        modified = step.created_at;
      }

      if (step.type === "USER_INPUT") {
        const cleaned = typeof step.content === "string" ? cleanUserInput(step.content) : "";
        if (!cleaned) continue;
        userMessages++;
        if (!firstPrompt) firstPrompt = cleaned.slice(0, 500);
        messages.push({
          id: `ag-${stepIdx}`,
          role: "user",
          content: cleaned,
          timestamp: step.created_at,
        });
      } else if (step.type === "PLANNER_RESPONSE") {
        const text = typeof step.content === "string" ? step.content.trim() : "";
        const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
        const tokens =
          step.input_tokens || step.output_tokens || step.cache_read_tokens
            ? {
                input: step.input_tokens,
                output: step.output_tokens,
                cacheRead: step.cache_read_tokens,
                total: (step.input_tokens ?? 0) + (step.output_tokens ?? 0) + (step.cache_read_tokens ?? 0),
              }
            : undefined;

        inputTokens += step.input_tokens ?? 0;
        outputTokens += step.output_tokens ?? 0;
        cacheReadTokens += step.cache_read_tokens ?? 0;

        if (text) {
          assistantMessages++;
          messages.push({
            id: `ag-${stepIdx}`,
            role: "assistant",
            content: text,
            timestamp: step.created_at,
            model: step.model,
            tokens,
          });
        }

        for (let t = 0; t < calls.length; t++) {
          const tc = calls[t]!;
          if (!tc?.name) continue;
          toolCalls++;
          messages.push({
            id: `ag-${stepIdx}-tool-${t}`,
            role: "tool",
            content: `Tool: ${tc.name}`,
            timestamp: step.created_at,
            tool: {
              name: tc.name,
              input:
                tc.args && typeof tc.args === "object"
                  ? tc.args
                  : tc.args !== undefined
                    ? { raw: tc.args }
                    : undefined,
            },
          });
        }
      } else if (step.type === "ERROR_MESSAGE" && typeof step.content === "string" && step.content.trim()) {
        messages.push({
          id: `ag-${stepIdx}-err`,
          role: "system",
          content: step.content.trim(),
          timestamp: step.created_at,
        });
      }
    }

    const fallbackCreated = new Date(st.birthtimeMs || st.mtimeMs).toISOString();
    const fallbackModified = new Date(st.mtimeMs).toISOString();
    const projectPath = this.resolveProjectFromPaths(steps);

    const metrics: SessionMetrics = {
      userMessages,
      assistantMessages,
      toolCalls,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      totalTokens: inputTokens + outputTokens + cacheReadTokens,
    };

    return {
      id: `antigravity:${convId}`,
      source: SOURCE,
      sourceId: convId,
      ...(projectPath ? { projectPath } : {}),
      created: created || fallbackCreated,
      modified: modified || fallbackModified,
      messages,
      messageCount: messages.length,
      firstPrompt: firstPrompt || `(antigravity ${convId.slice(0, 8)})`,
      metrics,
      location: "local",
      sourceData: { filePath },
    };
  }

  async getMessages(sessionId: string): Promise<NormalizedMessage[]> {
    const session = await this.getSession(sessionId);
    return session?.messages ?? [];
  }
}

export function createAntigravityAdapter(options?: AntigravityAdapterOptions): AntigravityAdapter {
  return new AntigravityAdapter(options);
}
