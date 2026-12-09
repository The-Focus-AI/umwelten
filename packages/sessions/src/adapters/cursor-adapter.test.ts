import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CursorAdapter } from "./cursor-adapter.js";

describe("CursorAdapter", () => {
  let rootDir: string;
  let workspaceStorageDir: string;
  let globalStorageDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-cursor-adapter-"));
    workspaceStorageDir = join(rootDir, "workspaceStorage");
    globalStorageDir = join(rootDir, "globalStorage");
    await mkdir(workspaceStorageDir, { recursive: true });
    await mkdir(globalStorageDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("uses state.vscdb mtime for legacy prompt-only workspaces instead of Date.now()", async () => {
    const wsDir = join(workspaceStorageDir, "hash-legacy-1");
    await mkdir(wsDir, { recursive: true });
    await writeFile(
      join(wsDir, "workspace.json"),
      JSON.stringify({ folder: "file:///Users/dev/The-Focus-AI/legacy-app" }),
      "utf-8",
    );

    const dbPath = join(wsDir, "state.vscdb");
    const db = new Database(dbPath);
    db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
      "aiService.prompts",
      JSON.stringify([{ text: "Old legacy prompt", commandType: 4 }]),
    );
    db.close();

    const oldDate = new Date("2025-06-01T12:34:56.000Z");
    await utimes(dbPath, oldDate, oldDate);

    const adapter = new CursorAdapter(workspaceStorageDir);
    const res = await adapter.discoverSessions();
    expect(res.sessions).toHaveLength(1);
    expect(res.sessions[0]!.id).toBe("cursor:hash-legacy-1");
    expect(res.sessions[0]!.modified.startsWith("2025-06-01")).toBe(true);
    expect(res.sessions[0]!.created.startsWith("2025-06-01")).toBe(true);
    expect(res.sessions[0]!.location).toBe("local");

    const full = await adapter.getSession("cursor:hash-legacy-1");
    expect(full).not.toBeNull();
    expect(full!.modified.startsWith("2025-06-01")).toBe(true);
  });

  it("filters out empty ghost composers while keeping composers with messages in globalStorage", async () => {
    const globalDbPath = join(globalStorageDir, "state.vscdb");
    const globalDb = new Database(globalDbPath);
    globalDb.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)");
    globalDb.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
      "composerData:comp-real",
      JSON.stringify({
        fullConversationHeadersOnly: [
          { bubbleId: "b1", type: 1 },
          { bubbleId: "b2", type: 2 },
        ],
      }),
    );
    globalDb.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
      "bubbleId:comp-real:b1",
      JSON.stringify({
        richText: JSON.stringify({ root: { children: [{ text: "Real composer prompt" }] } }),
      }),
    );
    globalDb.prepare("INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)").run(
      "composerData:comp-ghost",
      JSON.stringify({ fullConversationHeadersOnly: [] }),
    );
    globalDb.close();

    const wsDir = join(workspaceStorageDir, "hash-modern-1");
    await mkdir(wsDir, { recursive: true });
    await writeFile(
      join(wsDir, "workspace.json"),
      JSON.stringify({ folder: "file:///Users/dev/The-Focus-AI/umwelten" }),
      "utf-8",
    );

    const dbPath = join(wsDir, "state.vscdb");
    const db = new Database(dbPath);
    db.exec("CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value BLOB)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(
      "composer.composerData",
      JSON.stringify({
        allComposers: [
          { composerId: "comp-ghost", createdAt: 1700000000000, updatedAt: 1700000005000 },
          { composerId: "comp-real", createdAt: 1750000000000, updatedAt: 1750000005000 },
        ],
      }),
    );
    db.close();

    const adapter = new CursorAdapter(workspaceStorageDir);
    const res = await adapter.discoverSessions();
    expect(res.sessions).toHaveLength(1);
    expect(res.sessions[0]!.sourceId).toBe("comp-real");
    expect(res.sessions[0]!.firstPrompt).toBe("Real composer prompt");
    expect(res.sessions[0]!.messageCount).toBe(2);
  });
});
