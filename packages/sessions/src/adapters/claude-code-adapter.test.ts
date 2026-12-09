import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeCodeAdapter } from "./claude-code-adapter.js";

describe("ClaudeCodeAdapter", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-claude-adapter-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("discovers .jsonl sessions without requiring sessions-index.json and preserves hyphenated cwd", async () => {
    const projectPath = "/Users/dev/The-Focus-AI/my-repo";
    const encodedDir = join(rootDir, projectPath.replace(/\//g, "-"));
    await mkdir(encodedDir, { recursive: true });

    const sessionId = "11111111-2222-3333-4444-555555555555";
    const jsonl = [
      JSON.stringify({
        type: "user",
        uuid: "u1",
        timestamp: "2026-08-01T10:00:00.000Z",
        cwd: projectPath,
        gitBranch: "feat/test",
        message: { role: "user", content: "Inspect hyphenated repo" },
      }),
      JSON.stringify({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-08-01T10:00:05.000Z",
        cwd: projectPath,
        message: {
          role: "assistant",
          model: "claude-sonnet-4-5",
          content: [{ type: "text", text: "Inspected cleanly." }],
          usage: { input_tokens: 12, output_tokens: 8 },
        },
      }),
    ].join("\n");

    await writeFile(join(encodedDir, `${sessionId}.jsonl`), jsonl, "utf-8");

    const adapter = new ClaudeCodeAdapter(rootDir);
    expect(await adapter.canHandle(projectPath)).toBe(true);

    const byProject = await adapter.discoverSessions({ projectPath });
    expect(byProject.sessions).toHaveLength(1);
    expect(byProject.sessions[0]!.id).toBe(`claude-code:${sessionId}`);
    expect(byProject.sessions[0]!.projectPath).toBe(projectPath);
    expect(byProject.sessions[0]!.firstPrompt).toBe("Inspect hyphenated repo");
    expect(byProject.sessions[0]!.location).toBe("local");

    const all = await adapter.discoverSessions({ limit: 10 });
    expect(all.sessions).toHaveLength(1);
    expect(all.sessions[0]!.projectPath).toBe(projectPath);

    const full = await adapter.getSession(`claude-code:${sessionId}`);
    expect(full).not.toBeNull();
    expect(full!.messages).toHaveLength(2);
    expect(full!.messages[0]!.content).toBe("Inspect hyphenated repo");
    expect(full!.messages[1]!.content).toBe("Inspected cleanly.");
  });

  it("filters out stale ghosts in sessions-index.json whose .jsonl file no longer exists", async () => {
    const projectPath = "/Users/dev/The-Focus-AI/umwelten";
    const encodedDir = join(rootDir, projectPath.replace(/\//g, "-"));
    await mkdir(encodedDir, { recursive: true });

    const liveId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const ghostId = "99999999-8888-7777-6666-555555555555";
    const livePath = join(encodedDir, `${liveId}.jsonl`);
    const ghostPath = join(encodedDir, `${ghostId}.jsonl`);

    await writeFile(
      livePath,
      JSON.stringify({
        type: "user",
        uuid: "u1",
        timestamp: "2026-08-02T12:00:00.000Z",
        cwd: projectPath,
        message: { role: "user", content: "Live session prompt" },
      }),
      "utf-8",
    );

    await writeFile(
      join(encodedDir, "sessions-index.json"),
      JSON.stringify({
        version: 1,
        originalPath: projectPath,
        entries: [
          {
            sessionId: ghostId,
            fullPath: ghostPath,
            fileMtime: 1000,
            firstPrompt: "Pruned ghost session",
            messageCount: 10,
            created: "2026-01-01T00:00:00.000Z",
            modified: "2026-01-01T01:00:00.000Z",
            gitBranch: "main",
            projectPath,
            isSidechain: false,
          },
          {
            sessionId: liveId,
            fullPath: livePath,
            fileMtime: 2000,
            firstPrompt: "Live session prompt",
            messageCount: 1,
            created: "2026-08-02T12:00:00.000Z",
            modified: "2026-08-02T12:00:00.000Z",
            gitBranch: "main",
            projectPath,
            isSidechain: false,
          },
        ],
      }),
      "utf-8",
    );

    const adapter = new ClaudeCodeAdapter(rootDir);
    const res = await adapter.discoverSessions({ projectPath });
    expect(res.sessions.map((s) => s.sourceId)).toEqual([liveId]);
    expect(await adapter.getSession(`claude-code:${ghostId}`)).toBeNull();
  });
});
