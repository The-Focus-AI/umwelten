/**
 * Session adapters — unified read-only access to sessions across Pi JSONL v3,
 * Pi Durable SQLite (`habitat.sqlite`), Claude Code, Cursor, Antigravity,
 * Codex CLI, OpenCode, and Gemini CLI.
 */

export * from "./adapter.js";
export * from "./antigravity-adapter.js";
export * from "./claude-code-adapter.js";
export * from "./codex-adapter.js";
export * from "./cursor-adapter.js";
export * from "./gemini-cli-adapter.js";
export * from "./opencode-adapter.js";
export * from "./pi-adapter.js";
export * from "./pi-durable-adapter.js";

import { adapterRegistry } from "./adapter.js";
import { createAntigravityAdapter } from "./antigravity-adapter.js";
import { createClaudeCodeAdapter } from "./claude-code-adapter.js";
import { createCodexAdapter } from "./codex-adapter.js";
import { createCursorAdapter } from "./cursor-adapter.js";
import { createGeminiCliAdapter } from "./gemini-cli-adapter.js";
import { createOpenCodeAdapter } from "./opencode-adapter.js";
import { PiSessionAdapter } from "./pi-adapter.js";
import { createPiDurableSessionAdapter } from "./pi-durable-adapter.js";

export function initializeAdapters(): void {
  adapterRegistry.registerFactory("antigravity", createAntigravityAdapter);
  adapterRegistry.registerFactory("claude-code", createClaudeCodeAdapter);
  adapterRegistry.registerFactory("codex", createCodexAdapter);
  adapterRegistry.registerFactory("cursor", createCursorAdapter);
  adapterRegistry.registerFactory("gemini-cli", createGeminiCliAdapter);
  adapterRegistry.registerFactory("opencode", createOpenCodeAdapter);
  adapterRegistry.register(new PiSessionAdapter());
  adapterRegistry.registerFactory("pi-durable", createPiDurableSessionAdapter);
}

export function getAdapterRegistry() {
  if (adapterRegistry.getSources().length === 0) {
    initializeAdapters();
  }
  return adapterRegistry;
}
