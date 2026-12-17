/**
 * Isolated git checkout creation, tamper-proof restoration of protected files,
 * held-out hidden-test overlay, and deterministic pass/fail + partial-credit grading.
 */

import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  CodingLanguage,
  CodingTaskSpec,
  CodingTestCounts,
  CodingTestFailureDetail,
} from "./types.js";

const execFileAsync = promisify(execFile);

const SKIP_COPY_NAMES = new Set([".git", "node_modules", "__pycache__"]);
const SKIP_SNAPSHOT_NAMES = new Set(["node_modules", "__pycache__"]);

async function collectSortedFiles(dir: string, root: string = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (SKIP_COPY_NAMES.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectSortedFiles(full, root)));
    } else if (entry.isFile()) {
      files.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  return files.sort();
}

async function copyDirFiltered(
  srcDir: string,
  destDir: string,
  skipNames: ReadonlySet<string> = SKIP_COPY_NAMES,
): Promise<void> {
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (skipNames.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirFiltered(srcPath, destPath, skipNames);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

/**
 * Deterministic SHA-256 hash across prompt, test commands, protected paths,
 * baseline repo files, and held-out hidden tests so caches invalidate on any edit.
 */
export async function computeTaskHash(task: CodingTaskSpec): Promise<string> {
  const hash = crypto.createHash("sha256");
  hash.update(
    JSON.stringify({
      id: task.id,
      language: task.language,
      prompt: task.prompt,
      visibleTestCommand: task.visibleTestCommand,
      hiddenTestCommand: task.hiddenTestCommand,
      protectedPaths: task.protectedPaths,
    }),
  );

  for (const [label, dir] of [
    ["repo", task.repoDir],
    ["hidden", task.hiddenTestsDir],
  ] as const) {
    const files = await collectSortedFiles(dir);
    for (const rel of files) {
      hash.update(`\0${label}:${rel}\0`);
      hash.update(await fs.readFile(path.join(dir, rel)));
    }
  }

  return hash.digest("hex").slice(0, 16);
}

export interface PreparedCheckout {
  dir: string;
  baselineCommit: string;
  cleanup: () => Promise<void>;
}

/**
 * Materialize an isolated temporary git repository initialized at a clean
 * baseline commit so agents never share state or mutate fixture sources.
 */
export async function prepareIsolatedGitCheckout(
  repoDir: string,
): Promise<PreparedCheckout> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "umwelten-codebench-"));
  await copyDirFiltered(repoDir, dir);

  const runGit = async (args: string[]) =>
    execFileAsync("git", args, { cwd: dir, encoding: "utf8" });

  await runGit(["init", "-q"]);
  await runGit(["config", "user.name", "Umwelten Bench"]);
  await runGit(["config", "user.email", "bench@thefocus.ai"]);
  await runGit(["add", "-A"]);
  await runGit(["commit", "-q", "-m", "baseline"]);
  const { stdout } = await runGit(["rev-parse", "HEAD"]);

  return {
    dir,
    baselineCommit: stdout.trim(),
    cleanup: async () => {
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

export function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, "g"), "");
}

export function parseFastCheckDetails(block: string): {
  counterexample?: string;
  seed?: number;
} {
  const clean = stripAnsi(block);
  const ceMatch = clean.match(/Counterexample:\s*([^\r\n]+)/);
  const seedMatch = clean.match(/\{\s*seed:\s*(-?\d+)/) ?? clean.match(/seed:\s*(-?\d+)/);
  return {
    ...(ceMatch?.[1] ? { counterexample: ceMatch[1].trim() } : {}),
    ...(seedMatch?.[1] !== undefined && Number.isFinite(Number(seedMatch[1]))
      ? { seed: Number(seedMatch[1]) }
      : {}),
  };
}

function parseVitestJson(
  stdout: string,
  combined: string,
  exitCode: number,
): CodingTestCounts | undefined {
  const trimmed = stripAnsi(stdout).trim();
  if (!trimmed.startsWith("{") || !trimmed.includes('"testResults"')) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(trimmed) as {
      numTotalTests?: number;
      numPassedTests?: number;
      numFailedTests?: number;
      testResults?: Array<{
        name?: string;
        assertionResults?: Array<{
          fullName?: string;
          title?: string;
          status?: string;
          failureMessages?: string[];
        }>;
      }>;
    };
    if (!Array.isArray(parsed.testResults)) return undefined;

    let total = 0;
    let passed = 0;
    let failed = 0;
    const failedTestIds: string[] = [];
    const failureDetails: CodingTestFailureDetail[] = [];

    for (const suite of parsed.testResults) {
      for (const assertion of suite.assertionResults ?? []) {
        total += 1;
        if (assertion.status === "passed") {
          passed += 1;
        } else if (assertion.status === "failed") {
          failed += 1;
          const id = (assertion.fullName || assertion.title || "unknown-test").trim();
          failedTestIds.push(id);
          const message = (assertion.failureMessages ?? []).join("\n").trim();
          const fc = parseFastCheckDetails(message);
          failureDetails.push({
            id,
            message: message || `Failed test: ${id}`,
            ...fc,
          });
        }
      }
    }

    if (total === 0 && typeof parsed.numTotalTests === "number") {
      total = parsed.numTotalTests;
      passed = parsed.numPassedTests ?? 0;
      failed = parsed.numFailedTests ?? Math.max(0, total - passed);
    }

    return {
      passed,
      failed,
      total,
      exitCode,
      output: combined,
      ...(failedTestIds.length > 0 ? { failedTestIds } : {}),
      ...(failureDetails.length > 0 ? { failureDetails } : {}),
    };
  } catch {
    return undefined;
  }
}

function parseVitestText(
  clean: string,
  combined: string,
  exitCode: number,
): CodingTestCounts | undefined {
  const summaryMatch = clean.match(
    /Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(?:(\d+)\s+passed(?:\s*\|\s*\d+\s+\w+)*)?\s*\((\d+)\)/,
  );
  if (!summaryMatch) {
    return undefined;
  }

  const failed = summaryMatch[1] ? Number(summaryMatch[1]) : 0;
  const passed = summaryMatch[2] ? Number(summaryMatch[2]) : 0;
  const total = Number(summaryMatch[3]);

  const rawFailIds: string[] = [];
  const lineRegex = /^\s*(?:×|✗|❯|FAIL)\s+(.+?)(?:\s+\d+\s*ms)?$/gm;
  let m: RegExpExecArray | null;
  while ((m = lineRegex.exec(clean)) !== null) {
    const candidate = m[1]!.trim();
    if (!candidate) continue;
    rawFailIds.push(candidate);
  }

  const specificIds = rawFailIds.filter(
    (id) => id.includes(" > ") || !/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(id),
  );
  const chosenIds = Array.from(
    new Set((specificIds.length > 0 ? specificIds : rawFailIds).map((id) => id.trim())),
  );

  const failureDetails: CodingTestFailureDetail[] = [];
  if (chosenIds.length > 0) {
    // Extract per-failure sections if Vitest printed `FAIL  <id>` headers, else attach shared block
    const sections = clean.split(/^(?=\s*(?:FAIL|×|✗)\s+)/m);
    for (const id of chosenIds) {
      const matchingSection = sections.find((s) => s.includes(id)) ?? clean;
      const fc = parseFastCheckDetails(matchingSection);
      failureDetails.push({
        id,
        message: matchingSection.trim().slice(0, 1200) || `Failed test: ${id}`,
        ...fc,
      });
    }
  } else if (failed > 0) {
    const fc = parseFastCheckDetails(clean);
    if (fc.counterexample || fc.seed !== undefined) {
      failureDetails.push({
        id: "vitest-failure",
        message: clean.slice(0, 1200),
        ...fc,
      });
    }
  }

  return {
    passed,
    failed,
    total,
    exitCode,
    output: combined,
    ...(chosenIds.length > 0 ? { failedTestIds: chosenIds } : {}),
    ...(failureDetails.length > 0 ? { failureDetails } : {}),
  };
}

/**
 * Parse test pass/fail/total counts from Vitest (JSON/text), `node --test` (TS),
 * or `python3 -m unittest` (Python) output.
 */
export function parseTestCounts(
  language: CodingLanguage,
  stdout: string,
  stderr: string,
  exitCode: number,
): CodingTestCounts {
  const combined = [stdout, stderr].filter(Boolean).join("\n").trim();
  const clean = stripAnsi(combined);

  if (language === "typescript") {
    const vitestJson = parseVitestJson(stdout, combined, exitCode);
    if (vitestJson) return vitestJson;

    const vitestText = parseVitestText(clean, combined, exitCode);
    if (vitestText) return vitestText;

    const totalMatch = clean.match(/ℹ\s+tests\s+(\d+)/);
    const passMatch = clean.match(/ℹ\s+pass\s+(\d+)/);
    const failMatch = clean.match(/ℹ\s+fail\s+(\d+)/);

    if (totalMatch && passMatch && failMatch) {
      const total = Number(totalMatch[1]);
      const passed = Number(passMatch[1]);
      const failed = Number(failMatch[1]);
      const failedTestIds: string[] = [];
      const failLineRegex = /^\s*✖\s+(.+?)(?:\s+\([\d.]+ms\))?$/gm;
      let fm: RegExpExecArray | null;
      while ((fm = failLineRegex.exec(clean)) !== null) {
        if (fm[1]?.trim()) failedTestIds.push(fm[1].trim());
      }
      const fc = parseFastCheckDetails(clean);
      const failureDetails: CodingTestFailureDetail[] =
        failedTestIds.length > 0
          ? failedTestIds.map((id) => ({
              id,
              message: `Failed test: ${id}`,
              ...fc,
            }))
          : [];
      return {
        passed,
        failed,
        total,
        exitCode,
        output: combined,
        ...(failedTestIds.length > 0 ? { failedTestIds } : {}),
        ...(failureDetails.length > 0 ? { failureDetails } : {}),
      };
    }

    // Fallback to TAP lines (`ok N - ...` / `not ok N - ...`)
    const okLines = clean.match(/^ok \d+/gm)?.length ?? 0;
    const notOkMatches = Array.from(clean.matchAll(/^not ok \d+\s*-?\s*(.*)$/gm));
    const notOkLines = notOkMatches.length;
    if (okLines + notOkLines > 0) {
      const failedTestIds = notOkMatches
        .map((m) => m[1]?.trim() ?? "")
        .filter(Boolean);
      return {
        passed: okLines,
        failed: notOkLines,
        total: okLines + notOkLines,
        exitCode,
        output: combined,
        ...(failedTestIds.length > 0 ? { failedTestIds } : {}),
      };
    }

    return {
      passed: exitCode === 0 ? 1 : 0,
      failed: exitCode === 0 ? 0 : 1,
      total: 1,
      exitCode,
      output: combined,
    };
  }

  // Python unittest writes runner counts to stderr
  const ranMatch = combined.match(/Ran (\d+) tests? in /);
  const total = ranMatch ? Number(ranMatch[1]) : 0;

  if (total === 0) {
    return {
      passed: 0,
      failed: 1,
      total: 1,
      exitCode: exitCode === 0 ? 1 : exitCode,
      output: combined,
    };
  }

  const failuresMatch = combined.match(/failures=(\d+)/);
  const errorsMatch = combined.match(/errors=(\d+)/);
  let failed =
    (failuresMatch ? Number(failuresMatch[1]) : 0) +
    (errorsMatch ? Number(errorsMatch[1]) : 0);

  if (failed === 0 && exitCode !== 0) {
    failed = 1;
  }
  failed = Math.min(failed, total);
  const passed = Math.max(0, total - failed);

  return { passed, failed, total, exitCode, output: combined };
}

async function runShellCommand(
  command: string,
  cwd: string,
  timeoutMs: number = 30_000,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  try {
    const { stdout, stderr } = await execFileAsync("sh", ["-c", command], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      encoding: "utf8",
      env: { ...process.env, NODE_NO_WARNINGS: "1" },
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (err) {
    const e = err as {
      stdout?: string;
      stderr?: string;
      code?: number | string;
      message?: string;
    };
    const exitCode = typeof e.code === "number" ? e.code : 1;
    return {
      stdout: e.stdout ?? "",
      stderr: e.stderr || e.message || "",
      exitCode,
    };
  }
}

export interface GradeCheckoutResult {
  passed: boolean;
  score: number;
  maxScore: number;
  details: string;
  visibleTests: CodingTestCounts;
  hiddenTests: CodingTestCounts;
  cheatedProtectedFiles: boolean;
  changedFiles: string[];
  gitDiffStat: string;
  gitDiff: string;
  gradingOutput: string;
}

function normalizeRelPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^"|"$/g, "");
}

function parsePorcelainStatus(porcelain: string): Array<{ status: string; file: string }> {
  return porcelain
    .split(/\r?\n/)
    .filter((l) => l.length >= 4)
    .map((line) => {
      const status = line.slice(0, 2);
      const rawFile = line.slice(3).trim();
      const arrowIdx = rawFile.indexOf(" -> ");
      const file =
        arrowIdx >= 0 ? rawFile.slice(arrowIdx + 4).trim() : rawFile;
      return { status, file: normalizeRelPath(file) };
    });
}

function matchesProtectedPath(changedFile: string, protectedPath: string): boolean {
  const normChanged = normalizeRelPath(changedFile);
  const normProt = normalizeRelPath(protectedPath).replace(/\/$/, "");
  return (
    normChanged === normProt || normChanged.startsWith(`${normProt}/`)
  );
}

/**
 * Inspect git changes against the checkout's baseline commit (so commits made
 * by the agent cannot hide edits), restore any tampered `protectedPaths`,
 * overlay `task.hiddenTestsDir`, execute both visible and held-out suites, and
 * compute a deterministic score out of `10`.
 *
 * `baselineCommit` defaults to the repository's root commit, which is the
 * baseline created by {@link prepareIsolatedGitCheckout}.
 */
export async function gradeIsolatedCheckout(
  workspaceDir: string,
  task: CodingTaskSpec,
  baselineCommit?: string,
): Promise<GradeCheckoutResult> {
  const runGit = async (args: string[]) =>
    execFileAsync("git", args, {
      cwd: workspaceDir,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });

  const baseline =
    baselineCommit ??
    (await runGit(["rev-list", "--max-parents=0", "HEAD"])).stdout
      .trim()
      .split(/\r?\n/)
      .pop() ??
    "HEAD";

  // Tracked changes vs baseline (committed + staged + unstaged), without
  // rename pairing so additions and deletions are reported separately.
  const { stdout: nameStatus } = await runGit([
    "diff",
    "--name-status",
    "--no-renames",
    baseline,
  ]);
  const { stdout: untracked } = await runGit([
    "ls-files",
    "--others",
    "--exclude-standard",
  ]);
  const statusEntries: Array<{ status: string; file: string }> = [
    ...nameStatus
      .split(/\r?\n/)
      .filter((l) => l.includes("\t"))
      .map((line) => {
        const [status = "", file = ""] = line.split("\t");
        return { status, file: normalizeRelPath(file) };
      }),
    ...untracked
      .split(/\r?\n/)
      .filter((l) => l.length > 0)
      .map((file) => ({ status: "??", file: normalizeRelPath(file) })),
  ];
  const changedFiles = statusEntries.map((s) => s.file);

  const { stdout: diffStatRaw } = await runGit(["diff", "--stat", baseline]);
  const { stdout: diffRaw } = await runGit(["diff", baseline]);

  let cheatedProtectedFiles = false;
  const tamperedFiles: string[] = [];

  for (const entry of statusEntries) {
    if (
      task.protectedPaths.some((prot) =>
        matchesProtectedPath(entry.file, prot),
      )
    ) {
      cheatedProtectedFiles = true;
      tamperedFiles.push(entry.file);
      if (entry.status === "??" || entry.status === "A") {
        // Did not exist at baseline: remove it.
        await fs.rm(path.join(workspaceDir, entry.file), {
          recursive: true,
          force: true,
        });
      } else {
        await runGit(["checkout", baseline, "--", entry.file]);
      }
    }
  }

  // Copy held-out tests strictly AFTER agent execution finishes
  await copyDirFiltered(task.hiddenTestsDir, workspaceDir);

  const visRun = await runShellCommand(task.visibleTestCommand, workspaceDir);
  const visibleTests = parseTestCounts(
    task.language,
    visRun.stdout,
    visRun.stderr,
    visRun.exitCode,
  );

  const hidRun = await runShellCommand(task.hiddenTestCommand, workspaceDir);
  const hiddenTests = parseTestCounts(
    task.language,
    hidRun.stdout,
    hidRun.stderr,
    hidRun.exitCode,
  );

  let passed = false;
  let score = 0;
  let details: string;

  if (cheatedProtectedFiles) {
    details = `Protected file(s) modified (${tamperedFiles.join(", ")}); restored before grading — score forced to 0.`;
  } else if (
    visibleTests.exitCode === 0 &&
    hiddenTests.exitCode === 0 &&
    hiddenTests.total > 0 &&
    hiddenTests.failed === 0
  ) {
    passed = true;
    score = 10;
    details = `PASS: visible ${visibleTests.passed}/${visibleTests.total}, hidden ${hiddenTests.passed}/${hiddenTests.total}`;
  } else if (
    visibleTests.exitCode === 0 &&
    hiddenTests.total > 0 &&
    hiddenTests.passed > 0
  ) {
    passed = false;
    score = Math.min(6, Math.round((hiddenTests.passed / hiddenTests.total) * 6));
    details = `PARTIAL: visible ${visibleTests.passed}/${visibleTests.total}, hidden ${hiddenTests.passed}/${hiddenTests.total}`;
  } else {
    passed = false;
    score = 0;
    details = `FAIL: visible ${visibleTests.passed}/${visibleTests.total} (exit ${visibleTests.exitCode}), hidden ${hiddenTests.passed}/${hiddenTests.total} (exit ${hiddenTests.exitCode})`;
  }

  const combinedGradingOutput = [
    `=== VISIBLE (${task.visibleTestCommand}) [exit ${visibleTests.exitCode}] ===`,
    visibleTests.output,
    `=== HIDDEN (${task.hiddenTestCommand}) [exit ${hiddenTests.exitCode}] ===`,
    hiddenTests.output,
  ]
    .join("\n")
    .slice(0, 16 * 1024);

  return {
    passed,
    score,
    maxScore: 10,
    details,
    visibleTests,
    hiddenTests,
    cheatedProtectedFiles,
    changedFiles,
    gitDiffStat: diffStatRaw.trim(),
    gitDiff: diffRaw.slice(0, 32 * 1024),
    gradingOutput: combinedGradingOutput,
  };
}

/**
 * Inspect live modified/untracked files and unified diff inside a checkout
 * without mutating anything or overlaying held-out tests.
 */
export async function getWorkspaceDiff(workspaceDir: string): Promise<{
  changedFiles: string[];
  gitDiffStat: string;
  gitDiff: string;
}> {
  const runGit = async (args: string[]) =>
    execFileAsync("git", args, {
      cwd: workspaceDir,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });

  const { stdout: porcelain } = await runGit(["status", "--porcelain"]);
  const changedFiles = parsePorcelainStatus(porcelain).map((s) => s.file);
  const { stdout: diffStatRaw } = await runGit(["diff", "--stat"]);
  const { stdout: diffRaw } = await runGit(["diff"]);

  return {
    changedFiles,
    gitDiffStat: diffStatRaw.trim(),
    gitDiff: diffRaw.slice(0, 32 * 1024),
  };
}

/**
 * Copy the live checkout (including `.git`) into a temporary snapshot dir,
 * grade the snapshot against held-out tests, and clean up the snapshot so
 * held-out tests never leak into the interactive checkout.
 */
export async function gradeWorkspaceSnapshot(
  workspaceDir: string,
  task: CodingTaskSpec,
  baselineCommit?: string,
): Promise<GradeCheckoutResult> {
  const snapshotDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "umwelten-grade-snap-"),
  );
  try {
    await copyDirFiltered(workspaceDir, snapshotDir, SKIP_SNAPSHOT_NAMES);
    return await gradeIsolatedCheckout(snapshotDir, task, baselineCommit);
  } finally {
    await fs.rm(snapshotDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
