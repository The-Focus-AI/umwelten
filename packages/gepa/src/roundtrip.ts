/**
 * Round-Trip Spec Distillation & Cold-Rebuild Benchmark Helpers.
 *
 * 1. `exportThreadCheckpoint()` extracts a thread from a `pi-durable` SQLite
 *    store read-only (`PiDurableSessionAdapter`) + `git diff` into a self-contained
 *    checkpoint fixture (`inputs/session.jsonl`, `inputs/change.diff`).
 * 2. `diagnoseRoundTripFailures()` separates Spec Loss (failures shared by all
 *    builder models) from Builder Gap (failures specific to a subset of builders).
 * 3. `createRoundTripEvaluator()` turns a Distill -> Validate/Bundle -> Clean-Room
 *    Rebuild pipeline into a trace-native `GepaEvaluator<RoundTripCheckpoint>`.
 */

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  runCodingTaskSession,
  type CodingDifficulty,
  type CodingLanguage,
  type CodingSessionRecord,
  type CodingTaskSpec,
} from "@umwelten/evaluation";
import type { ModelSpec } from "@umwelten/pi";
import { PiDurableSessionAdapter } from "@umwelten/sessions";
import { mergeExecutionTraces, traceFromCodingRecord } from "./traces.js";
import type {
  Candidate,
  EvalContext,
  EvalOutcome,
  ExecutionTrace,
  GepaEvaluator,
  GepaTask,
  TraceFailure,
} from "./types.js";

const execFileAsync = promisify(execFile);

export interface RoundTripCheckpoint {
  id: string;
  label?: string;
  inputsDir: string;
  previousDocsDir?: string;
  scaffoldDir: string;
  hiddenTestsDir: string;
  visibleTestCommand: string;
  hiddenTestCommand: string;
  protectedPaths?: string[];
  language?: CodingLanguage;
  difficulty?: CodingDifficulty;
  maxDistillTurns?: number;
  maxRebuildTurns?: number;
}

export interface ExportThreadCheckpointOptions {
  repoDir: string;
  sqlitePath: string;
  conversationId?: string;
  fromRef: string;
  toRef?: string;
  hiddenTestsDir?: string;
  scaffoldDir?: string;
  outDir: string;
}

export interface ExportThreadCheckpointResult {
  conversationId: string;
  messageCount: number;
  diffBytes: number;
  sessionPath: string;
  diffPath: string;
  outDir: string;
}

async function copyDir(src: string, dest: string): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

/**
 * Export a conversation thread from `agent.sqlite` (read-only) and a git commit
 * range into a self-contained checkpoint directory for round-trip distillation.
 */
export async function exportThreadCheckpoint(
  options: ExportThreadCheckpointOptions,
): Promise<ExportThreadCheckpointResult> {
  const sqliteFile = path.resolve(options.sqlitePath);
  const adapter = new PiDurableSessionAdapter({ sqliteFiles: [sqliteFile] });
  const discovered = await adapter.discoverSessions();
  if (discovered.sessions.length === 0) {
    throw new Error(`No pi-durable conversations found in "${sqliteFile}".`);
  }

  let targetEntry = discovered.sessions[0]!;
  if (options.conversationId !== undefined) {
    const match = discovered.sessions.find(
      (s) =>
        s.id === options.conversationId ||
        String(s.sourceData?.conversationId) === String(options.conversationId),
    );
    if (!match) {
      throw new Error(
        `Conversation "${options.conversationId}" not found in "${sqliteFile}".`,
      );
    }
    targetEntry = match;
  }

  const session = await adapter.getSession(targetEntry.id);
  if (!session) {
    throw new Error(`Failed to load session "${targetEntry.id}".`);
  }

  const resolvedConvId = String(
    session.sourceData?.conversationId ?? targetEntry.id,
  );

  const outDir = path.resolve(options.outDir);
  const inputsDir = path.join(outDir, "inputs");
  await fs.mkdir(inputsDir, { recursive: true });

  const sessionPath = path.join(inputsDir, "session.jsonl");
  const jsonl =
    session.messages.map((m) => JSON.stringify(m)).join("\n") +
    (session.messages.length > 0 ? "\n" : "");
  await fs.writeFile(sessionPath, jsonl, "utf8");

  const toRef = options.toRef ?? "HEAD";
  const { stdout: diffStdout } = await execFileAsync(
    "git",
    ["-C", path.resolve(options.repoDir), "diff", `${options.fromRef}..${toRef}`],
    { maxBuffer: 32 * 1024 * 1024 },
  );
  const diffPath = path.join(inputsDir, "change.diff");
  await fs.writeFile(diffPath, diffStdout, "utf8");

  if (options.hiddenTestsDir) {
    await copyDir(
      path.resolve(options.hiddenTestsDir),
      path.join(outDir, "hidden-tests"),
    );
  }
  if (options.scaffoldDir) {
    await copyDir(
      path.resolve(options.scaffoldDir),
      path.join(outDir, "scaffold"),
    );
  }

  return {
    conversationId: resolvedConvId,
    messageCount: session.messages.length,
    diffBytes: Buffer.byteLength(diffStdout, "utf8"),
    sessionPath,
    diffPath,
    outDir,
  };
}

export interface BuilderOutcomeSummary {
  modelLabel: string;
  failedTestIds: string[];
  passed: boolean;
}

export interface RoundTripDiagnosis {
  /** Test IDs that failed on EVERY builder model (indicates Spec Loss). */
  specLoss: string[];
  /** Model label -> test IDs that failed only on a subset of builders (Builder Gap). */
  builderGap: Record<string, string[]>;
}

/**
 * Partition builder test failures into Spec Loss (shared across all builders)
 * vs. Builder Gap (model-specific failures).
 */
export function diagnoseRoundTripFailures(
  builderResults: BuilderOutcomeSummary[],
): RoundTripDiagnosis {
  if (builderResults.length === 0) {
    return { specLoss: [], builderGap: {} };
  }

  const counts = new Map<string, number>();
  for (const res of builderResults) {
    for (const id of new Set(res.failedTestIds)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }

  const totalBuilders = builderResults.length;
  const specLoss = Array.from(counts.entries())
    .filter(([, count]) => count === totalBuilders)
    .map(([id]) => id)
    .sort();
  const specLossSet = new Set(specLoss);

  const builderGap: Record<string, string[]> = {};
  for (const res of builderResults) {
    const gaps = Array.from(new Set(res.failedTestIds))
      .filter((id) => !specLossSet.has(id))
      .sort();
    if (gaps.length > 0) {
      builderGap[res.modelLabel] = gaps;
    }
  }

  return { specLoss, builderGap };
}

export interface DistillRunResult {
  docsDir: string;
  specBundleText: string;
  valid: boolean;
  validationErrors?: string[];
  trace: ExecutionTrace;
  costUsd?: number;
}

export interface RebuildRunResult {
  modelLabel: string;
  passed: boolean;
  score: number;
  maxScore: number;
  failedTestIds: string[];
  trace: ExecutionTrace;
  costUsd?: number;
}

export interface RoundTripEvaluatorOptions {
  /** Component key in `Candidate` holding the skill/prompt text (default `"skill_md"`). */
  skillKey?: string;
  extractorModel?: ModelSpec;
  builderModels?: ModelSpec[];
  checkSpecsScriptPath?: string;
  outputDir?: string;
  /** Optional custom Distill runner (used for custom harnesses or offline tests). */
  runDistill?: (params: {
    candidate: Candidate;
    checkpoint: RoundTripCheckpoint;
    workDir: string;
    ctx: EvalContext;
  }) => Promise<DistillRunResult>;
  /** Optional custom Rebuild runner (used for custom harnesses or offline tests). */
  runRebuild?: (params: {
    docsDir: string;
    specBundleText: string;
    checkpoint: RoundTripCheckpoint;
    builderModel?: ModelSpec;
    workDir: string;
    ctx: EvalContext;
  }) => Promise<RebuildRunResult[]>;
}

async function runDefaultDistill(params: {
  skillText: string;
  checkpoint: RoundTripCheckpoint;
  workDir: string;
  extractorModel: ModelSpec;
  checkSpecsScriptPath: string;
}): Promise<DistillRunResult> {
  const distillRepo = path.join(params.workDir, "distill-repo");
  const hiddenStub = path.join(params.workDir, "distill-hidden-stub");
  await fs.mkdir(distillRepo, { recursive: true });
  await fs.mkdir(hiddenStub, { recursive: true });

  await copyDir(params.checkpoint.inputsDir, path.join(distillRepo, "inputs"));
  if (params.checkpoint.previousDocsDir) {
    await copyDir(
      params.checkpoint.previousDocsDir,
      path.join(distillRepo, "docs"),
    );
  }
  const skillDir = path.join(distillRepo, ".agents", "skills", "spec-distill");
  await fs.mkdir(skillDir, { recursive: true });
  await fs.writeFile(path.join(skillDir, "SKILL.md"), params.skillText, "utf8");

  const scriptAbs = path.resolve(params.checkSpecsScriptPath);
  await execFileAsync(process.execPath, [
    "--experimental-strip-types",
    scriptAbs,
    "init",
    "--root",
    distillRepo,
  ]);

  const safeCheckpointId = params.checkpoint.id.replace(/[^a-zA-Z0-9._-]+/g, "-");
  const task: CodingTaskSpec = {
    id: `${safeCheckpointId}-distill`,
    title: `Distill specs for ${params.checkpoint.id}`,
    difficulty: params.checkpoint.difficulty ?? "medium",
    language: params.checkpoint.language ?? "typescript",
    repoDir: distillRepo,
    hiddenTestsDir: hiddenStub,
    prompt: [
      "Read `.agents/skills/spec-distill/SKILL.md` and follow it strictly.",
      "Distill specifications from `inputs/` (and any existing `docs/`) into `docs/`.",
      "Do not ask interactive questions; record unresolved ambiguities under `## Open Callouts`.",
      `When finished, validate with: node --experimental-strip-types ${scriptAbs} validate --root .`,
    ].join("\n"),
    visibleTestCommand: `node --experimental-strip-types ${scriptAbs} validate --root .`,
    hiddenTestCommand: `node --experimental-strip-types ${scriptAbs} validate --root .`,
    protectedPaths: ["inputs/**", ".agents/**"],
    maxTurns: params.checkpoint.maxDistillTurns ?? 20,
  };

  const record: CodingSessionRecord = await runCodingTaskSession({
    task,
    spec: params.extractorModel,
    outputDir: path.join(params.workDir, "distill-runs"),
    fresh: true,
    keepWorkspace: true,
  });

  // Note: runCodingTaskSession creates an isolated checkout under tmpdir; extract
  // modified `docs/` back via git diff / checking record.gitDiff or validate.
  let valid = record.passed;
  let validationErrors: string[] | undefined;
  let specBundleText = "";
  const docsOut = path.join(params.workDir, "distilled-docs");
  await fs.mkdir(docsOut, { recursive: true });

  // Apply distilled docs diff if available or fall back to checking distillRepo.
  try {
    const { stdout: bundleOut } = await execFileAsync(process.execPath, [
      "--experimental-strip-types",
      scriptAbs,
      "bundle",
      "--root",
      distillRepo,
    ]);
    specBundleText = bundleOut;
  } catch (err) {
    valid = false;
    validationErrors = [err instanceof Error ? err.message : String(err)];
  }
  await copyDir(path.join(distillRepo, "docs"), docsOut).catch(() => undefined);

  return {
    docsDir: docsOut,
    specBundleText,
    valid,
    validationErrors,
    trace: traceFromCodingRecord(record),
    costUsd: record.costUsd,
  };
}

async function runDefaultRebuild(params: {
  docsDir: string;
  specBundleText: string;
  checkpoint: RoundTripCheckpoint;
  builderModels: ModelSpec[];
  workDir: string;
}): Promise<RebuildRunResult[]> {
  const results: RebuildRunResult[] = [];
  for (const model of params.builderModels) {
    const modelLabel = `${model.provider}:${model.name}`;
    const rebuildRepo = path.join(
      params.workDir,
      `rebuild-${modelLabel.replace(/[^a-zA-Z0-9._-]+/g, "-")}`,
    );
    await copyDir(params.checkpoint.scaffoldDir, rebuildRepo);
    await copyDir(params.docsDir, path.join(rebuildRepo, "docs"));
    await fs.writeFile(
      path.join(rebuildRepo, "SPEC_BUNDLE.md"),
      params.specBundleText,
      "utf8",
    );

    const safeCheckpointId = params.checkpoint.id.replace(/[^a-zA-Z0-9._-]+/g, "-");
    const task: CodingTaskSpec = {
      id: `${safeCheckpointId}-rebuild-${model.name.replace(/[^a-zA-Z0-9._-]+/g, "-")}`,
      title: `Cold rebuild for ${params.checkpoint.id}`,
      difficulty: params.checkpoint.difficulty ?? "medium",
      language: params.checkpoint.language ?? "typescript",
      repoDir: rebuildRepo,
      hiddenTestsDir: params.checkpoint.hiddenTestsDir,
      prompt: [
        "Build the application from scratch inside this repository so that it satisfies `SPEC_BUNDLE.md` and `docs/` completely.",
        "Do NOT modify `docs/` or `SPEC_BUNDLE.md`.",
      ].join("\n"),
      visibleTestCommand: params.checkpoint.visibleTestCommand,
      hiddenTestCommand: params.checkpoint.hiddenTestCommand,
      protectedPaths: [
        "docs/**",
        "SPEC_BUNDLE.md",
        ...(params.checkpoint.protectedPaths ?? []),
      ],
      maxTurns: params.checkpoint.maxRebuildTurns ?? 25,
    };

    const record = await runCodingTaskSession({
      task,
      spec: model,
      outputDir: path.join(params.workDir, "rebuild-runs"),
      fresh: true,
    });

    const failedTestIds = record.passed
      ? []
      : [`${params.checkpoint.id}:hidden(${record.hiddenTests.failed}/${record.hiddenTests.total})`];

    results.push({
      modelLabel,
      passed: record.passed,
      score: record.maxScore > 0 ? record.score / record.maxScore : 0,
      maxScore: 1,
      failedTestIds,
      trace: traceFromCodingRecord(record),
      costUsd: record.costUsd,
    });
  }
  return results;
}

/**
 * Create a trace-native `GepaEvaluator<RoundTripCheckpoint>` for optimizing
 * spec-distillation skills or prompts via Distill -> Bundle -> Cold-Rebuild.
 */
export function createRoundTripEvaluator(
  options: RoundTripEvaluatorOptions = {},
): GepaEvaluator<RoundTripCheckpoint> {
  const skillKey = options.skillKey ?? "skill_md";
  const checkSpecsScriptPath =
    options.checkSpecsScriptPath ??
    ".agents/skills/spec-verify/scripts/check-specs.ts";

  return async (
    candidate: Candidate,
    task: GepaTask<RoundTripCheckpoint>,
    ctx: EvalContext,
  ): Promise<EvalOutcome> => {
    const checkpoint = task.input;
    const baseWork = options.outputDir
      ? path.join(options.outputDir, "eval-tmp")
      : os.tmpdir();
    await fs.mkdir(baseWork, { recursive: true });
    const safeTaskId = task.id.replace(/[^a-zA-Z0-9._-]+/g, "-");
    const workDir = await fs.mkdtemp(
      path.join(baseWork, `${ctx.candidateId}-${safeTaskId}-`),
    );

    try {
      const distillResult = options.runDistill
        ? await options.runDistill({
            candidate,
            checkpoint,
            workDir,
            ctx,
          })
        : await runDefaultDistill({
            skillText: candidate[skillKey] ?? "",
            checkpoint,
            workDir,
            extractorModel: options.extractorModel ?? {
              provider: "mycel",
              name: "deepseek/deepseek-v4.1-flash",
            },
            checkSpecsScriptPath,
          });

      if (!distillResult.valid) {
        const extraFailures: TraceFailure[] = (
          distillResult.validationErrors ?? ["Distilled specs failed validation"]
        ).map((msg, idx) => ({
          id: `spec-validate-${idx + 1}`,
          kind: "invariant",
          message: msg,
          diagnosis: "spec_loss",
        }));
        const trace: ExecutionTrace = {
          ...distillResult.trace,
          source: "roundtrip",
          summary: `Round-trip ${checkpoint.id}: DISTILL INVALID (${extraFailures.length} validation errors)`,
          failures: [...distillResult.trace.failures, ...extraFailures],
        };
        return {
          score: 0,
          trace,
          costUsd: distillResult.costUsd,
          subscores: { specValid: 0, rebuildMean: 0 },
        };
      }

      const rebuildResults = options.runRebuild
        ? await options.runRebuild({
            docsDir: distillResult.docsDir,
            specBundleText: distillResult.specBundleText,
            checkpoint,
            workDir,
            ctx,
          })
        : await runDefaultRebuild({
            docsDir: distillResult.docsDir,
            specBundleText: distillResult.specBundleText,
            checkpoint,
            builderModels: options.builderModels ?? [
              { provider: "mycel", name: "anthropic/claude-sonnet-4-6" },
            ],
            workDir,
          });

      const normalizedScores = rebuildResults.map((r) =>
        r.maxScore > 0 ? r.score / r.maxScore : 0,
      );
      const rebuildMean =
        normalizedScores.length > 0
          ? normalizedScores.reduce((a, b) => a + b, 0) /
            normalizedScores.length
          : 0;

      const diagnosis = diagnoseRoundTripFailures(
        rebuildResults.map((r) => ({
          modelLabel: r.modelLabel,
          failedTestIds: r.failedTestIds,
          passed: r.passed,
        })),
      );

      const merged = mergeExecutionTraces(
        [
          { label: "distill", trace: distillResult.trace },
          ...rebuildResults.map((r) => ({
            label: `rebuild:${r.modelLabel}`,
            trace: r.trace,
          })),
        ],
        {
          source: "roundtrip",
          summary: `Round-trip ${checkpoint.id}: rebuildMean=${rebuildMean.toFixed(3)}, specLoss=${diagnosis.specLoss.length}, builderGapModels=${Object.keys(diagnosis.builderGap).length}`,
        },
      );

      for (const testId of diagnosis.specLoss) {
        merged.failures.push({
          id: `spec-loss:${testId}`,
          kind: "spec_loss",
          message: `All ${rebuildResults.length} builder(s) failed "${testId}" — distilled spec omitted or blurred this requirement.`,
          diagnosis: "spec_loss",
        });
      }
      for (const [modelLabel, testIds] of Object.entries(diagnosis.builderGap)) {
        for (const testId of testIds) {
          merged.failures.push({
            id: `builder-gap:${modelLabel}:${testId}`,
            kind: "builder_gap",
            message: `Builder "${modelLabel}" failed "${testId}" while another builder passed.`,
            diagnosis: "builder_gap",
          });
        }
      }

      const totalCost =
        (distillResult.costUsd ?? 0) +
        rebuildResults.reduce((acc, r) => acc + (r.costUsd ?? 0), 0);

      return {
        score: rebuildMean,
        trace: merged,
        costUsd: totalCost,
        subscores: {
          specValid: 1,
          rebuildMean,
          specLossCount: diagnosis.specLoss.length,
        },
      };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
