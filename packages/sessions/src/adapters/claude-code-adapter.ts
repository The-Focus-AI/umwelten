/**
 * Claude Code session adapter
 *
 * Reads sessions from Claude Code's JSONL storage format.
 * Location: ~/.claude/projects/{encoded-path}/
 */

import { join, basename } from 'node:path';
import { readdir, access, readFile, stat } from 'node:fs/promises';
import { constants } from 'node:fs';

import { claudeProjectsDir } from '../persistence/claude-dir.js';
import type { SessionAdapter } from './adapter.js';
import type {
  SessionSource,
  NormalizedSession,
  NormalizedSessionEntry,
  NormalizedMessage,
  NormalizedTokenUsage,
  SessionMetrics,
  SessionDiscoveryOptions,
  SessionDiscoveryResult,
} from '../types/normalized-types.js';
import type {
  SessionIndexEntry,
  SessionsIndex,
  SessionMessage,
  UserMessageEntry,
  AssistantMessageEntry,
  ContentBlock,
  TokenUsage,
} from '../types/types.js';
import {
  discoverSessionFilesInDir,
  buildSessionEntryFromFile,
  getSessionsFromDirectory,
} from '../persistence/session-store.js';
import {
  parseSessionFile,
  parseSessionFileMetadata,
  extractToolCalls,
  calculateTokenUsage,
  calculateCost,
  extractTextContent,
} from '../persistence/session-parser.js';

/**
 * Claude Code session adapter implementation
 */
export class ClaudeCodeAdapter implements SessionAdapter {
  readonly source: SessionSource = 'claude-code';
  readonly displayName = 'Claude Code';

  private claudeDir: string;

  constructor(claudeDir?: string) {
    // Honors CLAUDE_CONFIG_DIR so in-container reads (habitat images write
    // traces under /data/claude-config) resolve the same dir the writers used.
    this.claudeDir = claudeDir || claudeProjectsDir();
  }

  getSourceLocation(): string {
    return this.claudeDir;
  }

  private projectDirFor(projectPath: string): string {
    const encodedPath = projectPath.replace(/\//g, '-');
    return join(this.claudeDir, encodedPath);
  }

  private decodeDirName(dirName: string): string {
    return dirName.replace(/^-/, '/').replace(/-/g, '/');
  }

  private async listProjectDirs(): Promise<
    Array<{ dirName: string; dirPath: string; fallbackProjectPath: string; jsonlFiles: string[] }>
  > {
    try {
      const entries = await readdir(this.claudeDir, { withFileTypes: true });
      const dirs = await Promise.all(
        entries
          .filter((e) => e.isDirectory())
          .map(async (e) => {
            const dirPath = join(this.claudeDir, e.name);
            const jsonlFiles = await discoverSessionFilesInDir(dirPath);
            return {
              dirName: e.name,
              dirPath,
              fallbackProjectPath: this.decodeDirName(e.name),
              jsonlFiles,
            };
          }),
      );
      return dirs.filter((d) => d.jsonlFiles.length > 0);
    } catch {
      return [];
    }
  }

  private async resolveDirProjectPath(dir: {
    dirPath: string;
    fallbackProjectPath: string;
    jsonlFiles: string[];
  }): Promise<string> {
    try {
      const content = await readFile(join(dir.dirPath, 'sessions-index.json'), 'utf-8');
      const index = JSON.parse(content) as SessionsIndex;
      if (index.originalPath) return index.originalPath;
      const firstProj = index.entries?.find((e) => e.projectPath)?.projectPath;
      if (firstProj) return firstProj;
    } catch {
      // No index, inspect first live jsonl for cwd
    }
    if (dir.jsonlFiles[0]) {
      const meta = await parseSessionFileMetadata(dir.jsonlFiles[0]);
      if (meta?.cwd) return meta.cwd;
    }
    return dir.fallbackProjectPath;
  }

  async canHandle(projectPath: string): Promise<boolean> {
    const files = await discoverSessionFilesInDir(this.projectDirFor(projectPath));
    return files.length > 0;
  }

  async discoverProjects(): Promise<string[]> {
    const dirs = await this.listProjectDirs();
    return Promise.all(dirs.map((d) => this.resolveDirProjectPath(d)));
  }

  async discoverSessions(options?: SessionDiscoveryOptions): Promise<SessionDiscoveryResult> {
    const projectPath = options?.projectPath;
    let entries: SessionIndexEntry[];
    let totalAvailableOverride: number | undefined;

    if (projectPath) {
      const dirPath = this.projectDirFor(projectPath);
      const files = await discoverSessionFilesInDir(dirPath);
      if (files.length === 0) {
        return {
          sessions: [],
          source: this.source,
          totalCount: 0,
          hasMore: false,
        };
      }
      entries = await getSessionsFromDirectory(dirPath, projectPath);
    } else {
      const dirs = await this.listProjectDirs();
      const canFastTopSlice =
        Boolean(options?.limit && options.limit > 0) &&
        !options?.gitBranch &&
        !options?.since &&
        !options?.until &&
        options?.includeSidechains === undefined &&
        (!options?.sortBy || options.sortBy === 'modified') &&
        (!options?.sortOrder || options.sortOrder === 'desc');

      if (canFastTopSlice) {
        const fileCandidates: Array<{ filePath: string; fallbackProjectPath: string; mtimeMs: number }> = [];
        await Promise.all(
          dirs.flatMap((d) =>
            d.jsonlFiles.map(async (filePath) => {
              try {
                const st = await stat(filePath);
                fileCandidates.push({
                  filePath,
                  fallbackProjectPath: d.fallbackProjectPath,
                  mtimeMs: st.mtimeMs,
                });
              } catch {
                // Skip unreadable file
              }
            }),
          ),
        );
        fileCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
        totalAvailableOverride = fileCandidates.length;
        const cap = Math.max((options?.limit ?? 60) * 2, 120);
        const topFiles = fileCandidates.slice(0, cap);
        const built = await Promise.all(
          topFiles.map((c) => buildSessionEntryFromFile(c.filePath, c.fallbackProjectPath)),
        );
        entries = built.filter((e): e is SessionIndexEntry => e !== null);
      } else {
        const perDir = await Promise.all(
          dirs.map((d) => getSessionsFromDirectory(d.dirPath, d.fallbackProjectPath)),
        );
        entries = perDir.flat();
      }
    }

    // Enrich firstPrompt for entries that have empty firstPrompt but have a file (e.g. from index)
    await Promise.all(
      entries.map(async (e) => {
        if (
          (e.firstPrompt === '' || e.firstPrompt === '(no prompt)') &&
          e.fullPath
        ) {
          const meta = await parseSessionFileMetadata(e.fullPath, e.fileMtime);
          if (meta?.firstPrompt && meta.firstPrompt !== '(no prompt)') {
            e.firstPrompt = meta.firstPrompt;
          }
          if (meta?.cwd && !e.projectPath) {
            e.projectPath = meta.cwd;
          }
        }
      })
    );

    // Apply filters
    if (options?.gitBranch) {
      entries = entries.filter(e => e.gitBranch === options.gitBranch);
    }

    if (options?.since) {
      entries = entries.filter(e => new Date(e.created) >= options.since!);
    }

    if (options?.until) {
      entries = entries.filter(e => new Date(e.created) <= options.until!);
    }

    if (options?.includeSidechains === false) {
      entries = entries.filter(e => !e.isSidechain);
    }

    // Sort
    const sortBy = options?.sortBy || 'modified';
    const sortOrder = options?.sortOrder || 'desc';
    entries.sort((a, b) => {
      let comparison = 0;
      switch (sortBy) {
        case 'created':
          comparison = new Date(a.created).getTime() - new Date(b.created).getTime();
          break;
        case 'modified':
          comparison = new Date(a.modified).getTime() - new Date(b.modified).getTime();
          break;
        case 'messageCount':
          comparison = a.messageCount - b.messageCount;
          break;
      }
      return sortOrder === 'desc' ? -comparison : comparison;
    });

    const totalCount = totalAvailableOverride ?? entries.length;

    // Apply limit
    if (options?.limit && options.limit > 0) {
      entries = entries.slice(0, options.limit);
    }

    // Convert to normalized entries
    const sessions = entries.map(e => this.toNormalizedEntry(e));

    return {
      sessions,
      source: this.source,
      totalCount,
      hasMore: totalCount > sessions.length,
    };
  }

  private async findSessionFileById(
    originalId: string,
  ): Promise<{ filePath: string; fallbackProjectPath: string; dirPath: string } | null> {
    const dirs = await this.listProjectDirs();
    for (const d of dirs) {
      for (const filePath of d.jsonlFiles) {
        const stem = basename(filePath, '.jsonl');
        if (stem === originalId || stem.startsWith(originalId)) {
          try {
            await access(filePath, constants.R_OK);
            return {
              filePath,
              fallbackProjectPath: d.fallbackProjectPath,
              dirPath: d.dirPath,
            };
          } catch {
            // Unreadable, skip
          }
        }
      }
    }
    return null;
  }

  async getSessionEntry(sessionId: string): Promise<NormalizedSessionEntry | null> {
    // sessionId format: claude-code:{originalId}
    const originalId = sessionId.startsWith('claude-code:')
      ? sessionId.slice('claude-code:'.length)
      : sessionId;

    const found = await this.findSessionFileById(originalId);
    if (!found) return null;

    const entry = await buildSessionEntryFromFile(found.filePath, found.fallbackProjectPath);
    return entry ? this.toNormalizedEntry(entry) : null;
  }

  async getSession(sessionId: string): Promise<NormalizedSession | null> {
    const originalId = sessionId.startsWith('claude-code:')
      ? sessionId.slice('claude-code:'.length)
      : sessionId;

    const found = await this.findSessionFileById(originalId);
    if (!found) return null;

    const entry = await buildSessionEntryFromFile(found.filePath, found.fallbackProjectPath);
    if (!entry?.fullPath) return null;

    try {
      const messages = await parseSessionFile(entry.fullPath);
      return this.toNormalizedSession(entry, messages);
    } catch {
      return null;
    }
  }

  async getMessages(sessionId: string): Promise<NormalizedMessage[]> {
    const session = await this.getSession(sessionId);
    return session?.messages || [];
  }

  async hasSessionsForProject(projectPath: string): Promise<boolean> {
    return this.canHandle(projectPath);
  }

  // ---- Private conversion methods ----

  private toNormalizedEntry(entry: SessionIndexEntry): NormalizedSessionEntry {
    return {
      id: `claude-code:${entry.sessionId}`,
      source: this.source,
      sourceId: entry.sessionId,
      projectPath: entry.projectPath,
      gitBranch: entry.gitBranch,
      created: entry.created,
      modified: entry.modified,
      messageCount: entry.messageCount,
      firstPrompt: entry.firstPrompt,
      isSidechain: entry.isSidechain,
      location: 'local',
      sourceData: { fullPath: entry.fullPath, fileMtime: entry.fileMtime },
    };
  }

  private toNormalizedSession(
    entry: SessionIndexEntry,
    rawMessages: SessionMessage[]
  ): NormalizedSession {
    // Convert messages
    const messages = this.convertMessages(rawMessages);

    // Calculate metrics
    const toolCalls = extractToolCalls(rawMessages);
    const tokenUsage = calculateTokenUsage(rawMessages);
    const estimatedCost = calculateCost(tokenUsage);

    const userMessages = messages.filter(m => m.role === 'user').length;
    const assistantMessages = messages.filter(m => m.role === 'assistant').length;

    const metrics: SessionMetrics = {
      userMessages,
      assistantMessages,
      toolCalls: toolCalls.length,
      totalTokens:
        tokenUsage.input_tokens +
        tokenUsage.output_tokens +
        (tokenUsage.cache_read_input_tokens || 0) +
        (tokenUsage.cache_creation_input_tokens || 0),
      inputTokens: tokenUsage.input_tokens,
      outputTokens: tokenUsage.output_tokens,
      cacheReadTokens: tokenUsage.cache_read_input_tokens,
      cacheWriteTokens: tokenUsage.cache_creation_input_tokens,
      estimatedCost,
    };

    // Calculate duration from first to last message
    let duration: number | undefined;
    const timestamps = messages
      .filter(m => m.timestamp)
      .map(m => new Date(m.timestamp!).getTime());
    if (timestamps.length >= 2) {
      duration = Math.max(...timestamps) - Math.min(...timestamps);
    }

    return {
      id: `claude-code:${entry.sessionId}`,
      source: this.source,
      sourceId: entry.sessionId,
      projectPath: entry.projectPath,
      gitBranch: entry.gitBranch,
      created: entry.created,
      modified: entry.modified,
      duration,
      messages,
      messageCount: entry.messageCount,
      firstPrompt: entry.firstPrompt,
      metrics,
      isSidechain: entry.isSidechain,
      location: 'local',
      sourceData: {
        fullPath: entry.fullPath,
        fileMtime: entry.fileMtime,
      },
    };
  }

  private convertMessages(rawMessages: SessionMessage[]): NormalizedMessage[] {
    const normalized: NormalizedMessage[] = [];

    for (const msg of rawMessages) {
      if (msg.type === 'user') {
        const userMsg = msg as UserMessageEntry;
        const content = this.extractContent(userMsg.message.content);

        // Skip tool result messages (they're handled separately)
        if (this.isToolResultMessage(userMsg.message.content)) {
          continue;
        }

        normalized.push({
          id: userMsg.uuid || `user-${normalized.length}`,
          role: 'user',
          content,
          timestamp: userMsg.timestamp,
          sourceData: { type: 'user', uuid: userMsg.uuid },
        });
      } else if (msg.type === 'assistant') {
        const assistantMsg = msg as AssistantMessageEntry;
        const content = this.extractContent(assistantMsg.message.content);

        // Extract token usage
        const tokens = this.convertTokenUsage(assistantMsg.message.usage);

        // Check for tool calls
        const toolCalls = this.extractToolCallsFromContent(assistantMsg.message.content);

        if (toolCalls.length > 0) {
          // Add text content first (if any)
          if (content.trim()) {
            normalized.push({
              id: assistantMsg.uuid || `assistant-${normalized.length}`,
              role: 'assistant',
              content,
              timestamp: assistantMsg.timestamp,
              tokens,
              model: assistantMsg.message.model,
              sourceData: { type: 'assistant', uuid: assistantMsg.uuid },
            });
          }

          // Add tool calls as separate messages
          for (const toolCall of toolCalls) {
            normalized.push({
              id: toolCall.id,
              role: 'tool',
              content: `Tool: ${toolCall.name}`,
              timestamp: assistantMsg.timestamp,
              tool: {
                name: toolCall.name,
                input: toolCall.input,
              },
              sourceData: { type: 'tool_use', toolUseId: toolCall.id },
            });
          }
        } else {
          normalized.push({
            id: assistantMsg.uuid || `assistant-${normalized.length}`,
            role: 'assistant',
            content,
            timestamp: assistantMsg.timestamp,
            tokens,
            model: assistantMsg.message.model,
            sourceData: { type: 'assistant', uuid: assistantMsg.uuid },
          });
        }
      }
    }

    return normalized;
  }

  private extractContent(content: string | ContentBlock[]): string {
    const texts = extractTextContent(content);
    return texts.join('\n');
  }

  private isToolResultMessage(content: string | ContentBlock[]): boolean {
    if (typeof content === 'string') return false;
    return content.some(block => block.type === 'tool_result');
  }

  private extractToolCallsFromContent(
    content: string | ContentBlock[]
  ): Array<{ id: string; name: string; input: Record<string, unknown> }> {
    if (typeof content === 'string') return [];

    return content
      .filter(block => block.type === 'tool_use')
      .map(block => {
        const toolUse = block as { id: string; name: string; input: Record<string, unknown> };
        return {
          id: toolUse.id,
          name: toolUse.name,
          input: toolUse.input,
        };
      });
  }

  private convertTokenUsage(usage?: TokenUsage): NormalizedTokenUsage | undefined {
    if (!usage) return undefined;

    return {
      input: usage.input_tokens,
      output: usage.output_tokens,
      cacheRead: usage.cache_read_input_tokens,
      cacheWrite: usage.cache_creation_input_tokens,
      total:
        usage.input_tokens +
        usage.output_tokens +
        (usage.cache_read_input_tokens || 0) +
        (usage.cache_creation_input_tokens || 0),
    };
  }
}

/**
 * Factory function for creating ClaudeCodeAdapter
 */
export function createClaudeCodeAdapter(): ClaudeCodeAdapter {
  return new ClaudeCodeAdapter();
}
