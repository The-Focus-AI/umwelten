import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GeminiCliAdapter } from "./gemini-cli-adapter.js";

describe("GeminiCliAdapter", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-gemini-cli-adapter-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("discovers chats JSON files with .project_root and parses full messages and toolCalls", async () => {
    const projHash = "umwelten-hash-01";
    const chatsDir = join(rootDir, projHash, "chats");
    await mkdir(chatsDir, { recursive: true });
    await writeFile(join(rootDir, projHash, ".project_root"), "/Users/dev/The-Focus-AI/umwelten\n", "utf-8");

    const sessionPayload = {
      sessionId: "gem-sess-1",
      startTime: "2026-09-02T14:00:00.000Z",
      lastUpdated: "2026-09-02T14:01:00.000Z",
      messages: [
        {
          id: "u1",
          type: "user",
          timestamp: "2026-09-02T14:00:00.000Z",
          content: [{ text: "Explain the build graph" }],
        },
        {
          id: "g1",
          type: "gemini",
          timestamp: "2026-09-02T14:00:30.000Z",
          model: "gemini-2.5-pro",
          content: "Inspecting workspace packages.",
          tokens: { input: 50, output: 20, cached: 5, total: 75 },
          toolCalls: [
            {
              name: "list_dir",
              args: { path: "packages" },
              result: ["sessions", "substrate"],
            },
          ],
        },
      ],
    };

    await writeFile(
      join(chatsDir, "session-2026-09-02T14-00-gem-sess-1.json"),
      JSON.stringify(sessionPayload),
      "utf-8",
    );

    const adapter = new GeminiCliAdapter({ baseDir: rootDir });
    const discovered = await adapter.discoverSessions();
    expect(discovered.sessions).toHaveLength(1);

    const entry = discovered.sessions[0]!;
    expect(entry.id).toBe(`gemini-cli:${projHash}:gem-sess-1`);
    expect(entry.projectPath).toBe("/Users/dev/The-Focus-AI/umwelten");
    expect(entry.firstPrompt).toBe("Explain the build graph");
    expect(entry.location).toBe("local");

    const filtered = await adapter.discoverSessions({
      projectPath: "/Users/dev/The-Focus-AI/umwelten",
    });
    expect(filtered.sessions).toHaveLength(1);

    const full = await adapter.getSession(entry.id);
    expect(full).not.toBeNull();
    expect(full!.messages).toHaveLength(3); // user, assistant, tool
    expect(full!.messages[2]!.tool?.name).toBe("list_dir");
  });
});
