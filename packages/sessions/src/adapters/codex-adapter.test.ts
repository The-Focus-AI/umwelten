import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexAdapter } from "./codex-adapter.js";

describe("CodexAdapter", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-codex-adapter-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("parses legacy v1 and v2 rollout JSONL formats including function_call outputs", async () => {
    const v1Dir = join(rootDir, "2025", "11", "22");
    const v2Dir = join(rootDir, "2026", "04", "10");
    await mkdir(v1Dir, { recursive: true });
    await mkdir(v2Dir, { recursive: true });

    const v1Lines = [
      JSON.stringify({
        id: "v1-session-id",
        timestamp: "2025-11-22T11:24:17.000Z",
        git: { branch: "main" },
      }),
      JSON.stringify({ record_type: "state" }),
      JSON.stringify({
        type: "message",
        id: "m1",
        role: "user",
        content: [{ type: "input_text", text: "Summarize recent changes" }],
      }),
      JSON.stringify({
        type: "function_call",
        id: "fc1",
        call_id: "call_1",
        name: "shell",
        arguments: JSON.stringify({ cmd: ["git", "status"] }),
      }),
      JSON.stringify({
        type: "function_call_output",
        call_id: "call_1",
        output: "clean working tree",
      }),
      JSON.stringify({
        type: "message",
        id: "m2",
        role: "assistant",
        content: [{ type: "output_text", text: "Working tree is clean." }],
      }),
    ].join("\n");

    const v2Lines = [
      JSON.stringify({
        timestamp: "2026-04-10T09:00:00.000Z",
        type: "session_meta",
        payload: {
          id: "v2-session-id",
          cwd: "/Users/dev/The-Focus-AI/umwelten",
          git: { branch: "feat/codex" },
          timestamp: "2026-04-10T09:00:00.000Z",
        },
      }),
      JSON.stringify({
        timestamp: "2026-04-10T09:00:01.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: "<environment_context><cwd>/Users/dev/The-Focus-AI/umwelten</cwd></environment_context>",
        },
      }),
      JSON.stringify({
        timestamp: "2026-04-10T09:00:02.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "Run the typecheck" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-04-10T09:00:05.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Typecheck passed." }],
        },
      }),
    ].join("\n");

    await writeFile(join(v1Dir, "rollout-v1.jsonl"), v1Lines, "utf-8");
    await writeFile(join(v2Dir, "rollout-v2.jsonl"), v2Lines, "utf-8");

    const adapter = new CodexAdapter({ baseDir: rootDir });
    const all = await adapter.discoverSessions();
    expect(all.sessions).toHaveLength(2);

    const v2Entry = all.sessions.find((s) => s.sourceId === "v2-session-id");
    expect(v2Entry?.firstPrompt).toBe("Run the typecheck");
    expect(v2Entry?.projectPath).toBe("/Users/dev/The-Focus-AI/umwelten");
    expect(v2Entry?.gitBranch).toBe("feat/codex");

    const v1Session = await adapter.getSession("codex:v1-session-id");
    expect(v1Session).not.toBeNull();
    expect(v1Session!.messages).toHaveLength(3); // user, tool (with paired output), assistant
    expect(v1Session!.messages[1]!.tool?.name).toBe("shell");
    expect(v1Session!.messages[1]!.tool?.output).toBe("clean working tree");
    expect(v1Session!.messages[2]!.content).toBe("Working tree is clean.");
  });
});
