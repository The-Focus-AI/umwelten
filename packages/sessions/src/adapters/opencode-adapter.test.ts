import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCodeAdapter } from "./opencode-adapter.js";

describe("OpenCodeAdapter", () => {
  let rootDir: string;
  let dbPath: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-opencode-adapter-"));
    dbPath = join(rootDir, "opencode.db");

    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE session (
        id TEXT PRIMARY KEY,
        directory TEXT,
        title TEXT,
        time_created INTEGER NOT NULL,
        time_updated INTEGER NOT NULL,
        time_archived INTEGER,
        model TEXT,
        cost REAL,
        tokens_input INTEGER,
        tokens_output INTEGER,
        tokens_cache_read INTEGER,
        tokens_cache_write INTEGER
      );
      CREATE TABLE message (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
      CREATE TABLE part (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        time_created INTEGER NOT NULL,
        data TEXT NOT NULL
      );
    `);

    const now = 1787966648596;
    db.prepare(
      `INSERT INTO session (id, directory, title, time_created, time_updated, time_archived, model, cost, tokens_input, tokens_output, tokens_cache_read, tokens_cache_write)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    ).run("ses_live", "/Users/dev/The-Focus-AI/distro-logic", "Check billing flow", now, now + 5000, "kimi-k3", 0.05, 200, 80, 10, 0);

    db.prepare(
      `INSERT INTO session (id, directory, title, time_created, time_updated, time_archived)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run("ses_arch", "/Users/dev/The-Focus-AI/distro-logic", "Archived one", now - 10000, now - 9000, now - 8000);

    db.prepare("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
      "msg_1",
      "ses_live",
      now + 10,
      JSON.stringify({ role: "user" }),
    );
    db.prepare("INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)").run(
      "msg_2",
      "ses_live",
      now + 1000,
      JSON.stringify({ role: "assistant", modelID: "kimi-k3", tokens: { input: 200, output: 80 } }),
    );

    db.prepare("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_1",
      "msg_1",
      "ses_live",
      now + 15,
      JSON.stringify({ type: "text", text: "Why is billing failing?" }),
    );
    db.prepare("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_2",
      "msg_2",
      "ses_live",
      now + 1100,
      JSON.stringify({ type: "text", text: "Checking stripe webhook handler." }),
    );
    db.prepare("INSERT INTO part (id, message_id, session_id, time_created, data) VALUES (?, ?, ?, ?, ?)").run(
      "prt_3",
      "msg_2",
      "ses_live",
      now + 1200,
      JSON.stringify({
        type: "tool",
        tool: "bash",
        state: { status: "completed", input: { command: "pnpm test" }, output: "all passed" },
      }),
    );

    db.close();
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("discovers non-archived sessions, supports directory filtering, and parses messages and tool parts", async () => {
    const adapter = new OpenCodeAdapter({ dbPath });
    const discovered = await adapter.discoverSessions();
    expect(discovered.sessions).toHaveLength(1);
    expect(discovered.sessions[0]!.id).toBe("opencode:ses_live");
    expect(discovered.sessions[0]!.firstPrompt).toBe("Check billing flow");
    expect(discovered.sessions[0]!.location).toBe("local");

    const filtered = await adapter.discoverSessions({
      projectPath: "/Users/dev/The-Focus-AI/distro-logic",
    });
    expect(filtered.sessions).toHaveLength(1);

    const other = await adapter.discoverSessions({ projectPath: "/Users/dev/other" });
    expect(other.sessions).toHaveLength(0);

    const full = await adapter.getSession("opencode:ses_live");
    expect(full).not.toBeNull();
    expect(full!.messages).toHaveLength(3);
    expect(full!.messages[0]!.content).toBe("Why is billing failing?");
    expect(full!.messages[1]!.content).toBe("Checking stripe webhook handler.");
    expect(full!.messages[2]!.role).toBe("tool");
    expect(full!.messages[2]!.tool?.name).toBe("bash");
    expect(full!.messages[2]!.tool?.output).toBe("all passed");
  });
});
