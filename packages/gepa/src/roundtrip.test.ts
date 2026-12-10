import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { DurableAgent } from "@umwelten/agent";
import {
  createRoundTripEvaluator,
  diagnoseRoundTripFailures,
  exportThreadCheckpoint,
  optimizeWithGepa,
  type GepaTask,
  type RoundTripCheckpoint,
} from "./index.js";

describe("GEPA round-trip checkpoint export, failure diagnosis & skill evolution", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-gepa-roundtrip-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("exports a DurableAgent SQLite thread (including forks) + git diff via PiDurableSessionAdapter", async () => {
    const repoDir = join(rootDir, "app-repo");
    const agentWorkDir = join(rootDir, "agent-state");
    await mkdir(repoDir, { recursive: true });
    execFileSync("git", ["-C", repoDir, "init", "--initial-branch=main"]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@local"]);

    await writeFile(join(repoDir, "server.ts"), "// initial\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "v0"]);
    const baseSha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();

    await writeFile(
      join(repoDir, "server.ts"),
      "export const status = 302;\n",
      "utf8",
    );
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "v1"]);

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage("Implemented link shortener with 302 redirect."),
      fauxAssistantMessage("On this fork: keep 302, never 301."),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);

    const agent = await DurableAgent.open({
      id: "author-agent",
      workDir: agentWorkDir,
      models,
      model: { provider: "faux", modelId: "faux-1" },
    });
    const turn1 = await agent.ask("Build link shortener with 302 redirect.");
    const forkConv = await agent.fork(turn1.answerEntryId!);
    await agent.ask("Double check: should redirect be 302 or 301?", {
      conversation: forkConv,
    });
    const sqlitePath = agent.sqlitePath!;
    await agent.close();

    const outDir = join(rootDir, "checkpoint-v1");
    const exported = await exportThreadCheckpoint({
      repoDir,
      sqlitePath,
      conversationId: String(forkConv.id),
      fromRef: baseSha,
      toRef: "HEAD",
      outDir,
    });

    expect(exported.conversationId).toBe(String(forkConv.id));
    expect(exported.messageCount).toBe(4);
    expect(exported.diffBytes).toBeGreaterThan(0);

    const sessionJsonl = await readFile(exported.sessionPath, "utf8");
    const diffText = await readFile(exported.diffPath, "utf8");
    expect(sessionJsonl).toContain("Double check: should redirect be 302 or 301?");
    expect(diffText).toContain("export const status = 302;");
  });

  it("separates Spec Loss (shared across all builders) from Builder Gap (subset failure)", () => {
    const diag = diagnoseRoundTripFailures([
      {
        modelLabel: "sonnet",
        passed: false,
        failedTestIds: ["redirect-302"],
      },
      {
        modelLabel: "deepseek-flash",
        passed: false,
        failedTestIds: ["redirect-302", "auth-401"],
      },
    ]);

    expect(diag.specLoss).toEqual(["redirect-302"]);
    expect(diag.builderGap).toEqual({
      "deepseek-flash": ["auth-401"],
    });
  });

  it("evolves a spec-distill skill via round-trip cold-rebuild failure traces", async () => {
    const cpDir = join(rootDir, "cp-links");
    const inputsDir = join(cpDir, "inputs");
    const scaffoldDir = join(cpDir, "scaffold");
    const hiddenDir = join(cpDir, "hidden-tests");
    await mkdir(inputsDir, { recursive: true });
    await mkdir(scaffoldDir, { recursive: true });
    await mkdir(hiddenDir, { recursive: true });

    const task: GepaTask<RoundTripCheckpoint> = {
      id: "links-v1",
      input: {
        id: "links-v1",
        inputsDir,
        scaffoldDir,
        hiddenTestsDir: hiddenDir,
        visibleTestCommand: "true",
        hiddenTestCommand: "true",
      },
    };

    const evaluator = createRoundTripEvaluator({
      runDistill: async ({ candidate, workDir }) => {
        const docsDir = join(workDir, "docs");
        await mkdir(docsDir, { recursive: true });
        const skill = candidate.skill_md ?? "";
        const capturesCodes = skill.includes("CAPTURE_HTTP_STATUS");
        const bundle = capturesCodes
          ? "SPEC: GET /:code MUST return HTTP 302."
          : "SPEC: GET /:code redirects to target URL.";
        await writeFile(join(docsDir, "SPEC.md"), bundle, "utf8");
        return {
          docsDir,
          specBundleText: bundle,
          valid: true,
          trace: {
            source: "coding-session",
            summary: `Distilled spec (${bundle.length} chars)`,
            steps: [],
            failures: [],
            costUsd: 0.01,
          },
          costUsd: 0.01,
        };
      },
      runRebuild: async ({ specBundleText }) => {
        const has302 = specBundleText.includes("302");
        return [
          {
            modelLabel: "builder-a",
            passed: has302,
            score: has302 ? 1 : 0,
            maxScore: 1,
            failedTestIds: has302 ? [] : ["redirect-status-302"],
            trace: {
              source: "coding-session",
              summary: has302 ? "PASS 1/1" : "FAIL 0/1",
              steps: [],
              failures: has302
                ? []
                : [
                    {
                      id: "redirect-status-302",
                      kind: "test",
                      message: "GET /:code expected HTTP 302, got 301 (spec omitted status code)",
                      expected: "302",
                      actual: "301",
                    },
                  ],
              costUsd: 0.02,
            },
            costUsd: 0.02,
          },
        ];
      },
    });

    const gepaRes = await optimizeWithGepa({
      seed: { skill_md: "# spec-distill\nSummarize behaviors from the session." },
      trainset: [task],
      valset: [task],
      minibatchSize: 1,
      maxIterations: 2,
      evaluator,
      reflector: async ({ currentText, examples }) => {
        const sawStatusFailure = examples.some((e) =>
          e.trace.failures.some((f) => f.message.includes("302")),
        );
        return {
          updatedText: sawStatusFailure
            ? `${currentText}\nCAPTURE_HTTP_STATUS: Always preserve exact HTTP status codes as rules.`
            : currentText,
          diagnosis: "Cold rebuild returned 301 because spec omitted HTTP status code.",
          rationale: "Require explicit capture of HTTP status codes in specs.",
          costUsd: 0.005,
        };
      },
    });

    expect(gepaRes.bestCandidate.valMean).toBe(1);
    expect(gepaRes.bestCandidate.candidate.skill_md).toContain("CAPTURE_HTTP_STATUS");
  });
});
