import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AntigravityAdapter } from "./antigravity-adapter.js";

describe("AntigravityAdapter", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-ag-adapter-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("discovers Antigravity transcripts, strips XML wrappers, infers projectPath, and parses full session", async () => {
    const convId = "abc12345-dead-beef-cafe-000000000001";
    const logDir = join(rootDir, convId, ".system_generated", "logs");
    await mkdir(logDir, { recursive: true });

    const lines = [
      JSON.stringify({
        step_index: 0,
        source: "user",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-09-01T10:00:00.000Z",
        content: "<USER_REQUEST>\nFix left rail session discovery\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nignored\n</ADDITIONAL_METADATA>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "planner",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-09-01T10:00:10.000Z",
        model: "gemini-3.5-pro",
        input_tokens: 100,
        output_tokens: 40,
        cache_read_tokens: 25,
        content: "Reading the adapter files now.",
        tool_calls: [
          {
            name: "read_file",
            args: { Path: "/Users/dev/The-Focus-AI/umwelten/packages/sessions/src/index.ts" },
          },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: "system",
        type: "CHECKPOINT",
        status: "DONE",
        created_at: "2026-09-01T10:00:11.000Z",
      }),
      JSON.stringify({
        step_index: 3,
        source: "planner",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-09-01T10:00:20.000Z",
        model: "gemini-3.5-pro",
        input_tokens: 150,
        output_tokens: 60,
        content: "Fixed and verified.",
      }),
    ].join("\n");

    await writeFile(join(logDir, "transcript.jsonl"), lines, "utf-8");

    const adapter = new AntigravityAdapter({ baseDir: rootDir });
    const discovered = await adapter.discoverSessions();
    expect(discovered.sessions).toHaveLength(1);

    const entry = discovered.sessions[0]!;
    expect(entry.id).toBe(`antigravity:${convId}`);
    expect(entry.source).toBe("antigravity");
    expect(entry.firstPrompt).toBe("Fix left rail session discovery");
    expect(entry.projectPath).toBe("/Users/dev/The-Focus-AI/umwelten/packages/sessions/src");
    expect(entry.location).toBe("local");
    expect(entry.metrics?.totalTokens).toBe(375);

    const byProject = await adapter.discoverSessions({
      projectPath: "/Users/dev/The-Focus-AI/umwelten",
    });
    expect(byProject.sessions).toHaveLength(1);

    const full = await adapter.getSession(`antigravity:${convId}`);
    expect(full).not.toBeNull();
    expect(full!.messages).toHaveLength(4); // user, assistant, tool, assistant (CHECKPOINT skipped)
    expect(full!.messages[0]!.content).toBe("Fix left rail session discovery");
    expect(full!.messages[2]!.role).toBe("tool");
    expect(full!.messages[2]!.tool?.name).toBe("read_file");
  });
});
