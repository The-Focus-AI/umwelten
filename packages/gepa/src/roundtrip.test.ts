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
  formatTraceForReflection,
  optimizeWithGepa,
  parseHiddenFailuresFromOutput,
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
      id: "links/v1",
      input: {
        id: "links/v1",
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

  it("parses Vitest + fast-check shrunk counterexamples and seeds from hidden grading output", () => {
    const vitestOutput = [
      " FAIL  hidden-tests/properties/links.test.ts > Link shortener PBT > no-dedupe anti-spec",
      "Error: Property failed after 4 tests",
      "{ seed: 184920144, path: \"3:0:1\", endOnFailure: true }",
      "Counterexample: [{\"url\":\"https://a.co/x?q=1\"}]",
      "Shrunk 3 time(s)",
      "",
      " Test Files  1 failed (1)",
      "      Tests  1 failed | 2 passed (3)",
    ].join("\n");

    const parsed = parseHiddenFailuresFromOutput(vitestOutput);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.id).toBe(
      "hidden-tests/properties/links.test.ts > Link shortener PBT > no-dedupe anti-spec",
    );
    expect(parsed[0]!.counterexample).toBe('[{"url":"https://a.co/x?q=1"}]');
    expect(parsed[0]!.seed).toBe(184920144);
  });

  it("propagates shrunk counterexample and seed into spec_loss failure traces for reflection", async () => {
    const cpDir = join(rootDir, "cp-pbt");
    const inputsDir = join(cpDir, "inputs");
    const scaffoldDir = join(cpDir, "scaffold");
    const hiddenDir = join(cpDir, "hidden-tests");
    await mkdir(inputsDir, { recursive: true });
    await mkdir(scaffoldDir, { recursive: true });
    await mkdir(hiddenDir, { recursive: true });

    const evaluator = createRoundTripEvaluator({
      runDistill: async ({ workDir }) => {
        const docsDir = join(workDir, "docs");
        await mkdir(docsDir, { recursive: true });
        await writeFile(join(docsDir, "SPEC.md"), "Minimal spec", "utf8");
        return {
          docsDir,
          specBundleText: "Minimal spec",
          valid: true,
          trace: {
            source: "coding-session",
            summary: "Distilled minimal spec",
            steps: [],
            failures: [],
          },
        };
      },
      runRebuild: async () => [
        {
          modelLabel: "builder-a",
          passed: false,
          score: 0,
          maxScore: 1,
          failedTestIds: ["no-dedupe-anti-spec"],
          trace: {
            source: "coding-session",
            summary: "FAIL 0/1",
            steps: [],
            failures: [
              {
                id: "no-dedupe-anti-spec",
                kind: "test",
                propertyKind: "anti_spec",
                message: "Duplicate URLs returned identical short code",
                counterexample: '[{"url":"https://a.co/x"}]',
                seed: 4242,
              },
            ],
          },
        },
        {
          modelLabel: "builder-b",
          passed: false,
          score: 0,
          maxScore: 1,
          failedTestIds: ["no-dedupe-anti-spec"],
          trace: {
            source: "coding-session",
            summary: "FAIL 0/1",
            steps: [],
            failures: [
              {
                id: "no-dedupe-anti-spec",
                kind: "test",
                propertyKind: "anti_spec",
                message: "Duplicate URLs returned identical short code",
                counterexample: '[{"url":"https://a.co/x"}]',
                seed: 4242,
              },
            ],
          },
        },
      ],
    });

    const outcome = await evaluator(
      { skill_md: "# seed" },
      {
        id: "links/v2",
        input: {
          id: "links/v2",
          inputsDir,
          scaffoldDir,
          hiddenTestsDir: hiddenDir,
          visibleTestCommand: "true",
          hiddenTestCommand: "true",
        },
      },
      { phase: "val", iteration: 0, candidateId: "cand-0" },
    );

    const specLoss = outcome.trace.failures.find(
      (f) => f.id === "spec-loss:no-dedupe-anti-spec",
    );
    expect(specLoss).toBeDefined();
    expect(specLoss?.counterexample).toBe('[{"url":"https://a.co/x"}]');
    expect(specLoss?.seed).toBe(4242);
    expect(specLoss?.propertyKind).toBe("anti_spec");

    const formatted = formatTraceForReflection(outcome.trace);
    expect(formatted).toContain('counterexample: [{"url":"https://a.co/x"}] (seed=4242)');
  });

  it("exports a Pi coding agent .jsonl session + git diff into checkpoint inputs", async () => {
    const repoDir = join(rootDir, "pi-repo");
    await mkdir(repoDir, { recursive: true });
    execFileSync("git", ["-C", repoDir, "init", "--initial-branch=main"]);
    execFileSync("git", ["-C", repoDir, "config", "user.name", "Test"]);
    execFileSync("git", ["-C", repoDir, "config", "user.email", "test@local"]);
    await writeFile(join(repoDir, "app.ts"), "// v0\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "v0"]);
    const baseSha = execFileSync("git", ["-C", repoDir, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim();

    await writeFile(join(repoDir, "app.ts"), "export const port = 8080;\n", "utf8");
    execFileSync("git", ["-C", repoDir, "add", "."]);
    execFileSync("git", ["-C", repoDir, "commit", "-m", "v1"]);

    const piJsonlPath = join(rootDir, "pi-session.jsonl");
    const piLines = [
      JSON.stringify({
        type: "session",
        version: 3,
        id: "pi-sess-1",
        timestamp: "2026-12-15T12:00:00Z",
        cwd: repoDir,
      }),
      JSON.stringify({
        type: "message",
        id: "m1",
        parentId: null,
        timestamp: "2026-12-15T12:00:05Z",
        message: {
          role: "user",
          content: [{ type: "text", text: "Listen on port 8080." }],
          timestamp: 1765800005000,
        },
      }),
      JSON.stringify({
        type: "message",
        id: "m2",
        parentId: "m1",
        timestamp: "2026-12-15T12:00:10Z",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Updated app.ts to export port 8080." }],
          stopReason: "stop",
        },
      }),
    ].join("\n");
    await writeFile(piJsonlPath, `${piLines}\n`, "utf8");

    const outDir = join(rootDir, "pi-cp-v1");
    const exported = await exportThreadCheckpoint({
      repoDir,
      piSessionPath: piJsonlPath,
      fromRef: baseSha,
      toRef: "HEAD",
      outDir,
    });

    expect(exported.messageCount).toBe(2);
    expect(exported.diffBytes).toBeGreaterThan(0);

    const sessionJsonl = await readFile(exported.sessionPath, "utf8");
    const diffText = await readFile(exported.diffPath, "utf8");
    expect(sessionJsonl).toContain("Listen on port 8080.");
    expect(diffText).toContain("export const port = 8080;");
  });
});
