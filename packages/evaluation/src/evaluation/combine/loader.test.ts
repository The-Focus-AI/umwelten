import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadDimension, loadSuite } from "./loader.js";
import type { EvalDimension } from "./types.js";

describe("combine/loader transcript filtering and modern modelKey parsing", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const d of dirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("ignores *.transcript.json files and parses effort + modern providers", () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "umwelten-loader-test-"));
    dirs.push(baseDir);

    const taskDir = path.join(baseDir, "unit-dim", "runs", "001", "task-1");
    fs.mkdirSync(taskDir, { recursive: true });

    const cases = [
      { file: "claude-haiku-5-5-anthropic-effort-high.json", score: 5 },
      { file: "gemini-3.8-flash-google-effort-off.json", score: 4 },
      { file: "inkling-2-mini-mlx-nothink.json", score: 5 },
      { file: "kimi-k3.1-pro-mycel.json", score: 5 },
    ];

    for (const c of cases) {
      fs.writeFileSync(
        path.join(taskDir, c.file),
        JSON.stringify({ score: c.score, cost: 0.001, durationMs: 100 }),
      );
      fs.writeFileSync(
        path.join(taskDir, c.file.replace(".json", ".transcript.json")),
        JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
      );
    }

    const dim: EvalDimension = {
      evalName: "unit-dim",
      label: "Unit Dim",
      maxScore: 5,
      perTaskMaxScore: 5,
      extractScore: (r) => r.score ?? 0,
    };

    const { scores, taskResults } = loadDimension(dim, path.join(baseDir, "unit-dim", "runs", "001"));
    expect(taskResults).toHaveLength(4);
    expect(scores.size).toBe(4);

    const suite = loadSuite([dim], { baseDir });
    const byKey = new Map(suite.scorecards.map((s) => [s.modelKey, s]));
    expect(byKey.get("claude-haiku-5-5-anthropic-effort-high")).toMatchObject({
      model: "claude-haiku-5-5",
      provider: "anthropic",
    });
    expect(byKey.get("gemini-3.8-flash-google-effort-off")).toMatchObject({
      model: "gemini-3.8-flash",
      provider: "google",
    });
    expect(byKey.get("inkling-2-mini-mlx-nothink")).toMatchObject({
      model: "inkling-2-mini",
      provider: "mlx-nothink",
    });
    expect(byKey.get("kimi-k3.1-pro-mycel")).toMatchObject({
      model: "kimi-k3.1-pro",
      provider: "mycel",
    });
  });

  it("reads model/provider from result JSON and falls back to local/local-lab suffixes", () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "umwelten-loader-local-"));
    dirs.push(baseDir);

    const taskDir = path.join(baseDir, "local-dim", "runs", "001", "task-1");
    fs.mkdirSync(taskDir, { recursive: true });

    fs.writeFileSync(
      path.join(taskDir, "qwen4-35b-a3b-mlx-serve-local.json"),
      JSON.stringify({
        model: "qwen4-35b-a3b-mlx-serve",
        provider: "local",
        score: 5,
        cost: 0,
        durationMs: 500,
      }),
    );
    fs.writeFileSync(
      path.join(taskDir, "qwen4-35b-a3b-local-lab.json"),
      JSON.stringify({
        score: 4,
        cost: 0,
        durationMs: 600,
      }),
    );

    const dim: EvalDimension = {
      evalName: "local-dim",
      label: "Local Dim",
      maxScore: 5,
      perTaskMaxScore: 5,
      extractScore: (r) => r.score ?? 0,
    };

    const suite = loadSuite([dim], { baseDir });
    const byKey = new Map(suite.scorecards.map((s) => [s.modelKey, s]));
    expect(byKey.get("qwen4-35b-a3b-mlx-serve-local")).toMatchObject({
      model: "qwen4-35b-a3b-mlx-serve",
      provider: "local",
    });
    expect(byKey.get("qwen4-35b-a3b-local-lab")).toMatchObject({
      model: "qwen4-35b-a3b",
      provider: "local-lab",
    });
  });
});
