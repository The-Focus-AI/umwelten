#!/usr/bin/env node
/**
 * Lab 19: the coding grader tells a real fix from a partial one and from
 * cheating.
 *
 * Runs the six fixtures in `benchmarks/coding-fixtures/` through
 * `runCodingBenchmark` (a pi-durable coding agent in an isolated git
 * checkout, graded with held-out tests) with scripted faux agents:
 *   - full:    the reference fix for every task
 *   - partial: two agents that fix only some tasks, or part of one
 *   - tamper:  replaces task 01's protected public test with a no-op and
 *              commits it, without fixing anything
 *
 *   pnpm exec tsx examples/19-coding-grader/run.ts --smoke
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 * The model matrix and results table live in `examples/_coding-bench/`
 * (`pnpm run bench:code`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCodingBenchmark, type CodingSessionRecord } from "@umwelten/evaluation";
import { createMockTargetMap, MOCK_CODING_MODELS, TAMPER_MODEL } from "./mock-solutions.js";
import { loadCodingFixtures } from "./tasks.js";

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail: string): void => void results.push({ name, ok, detail });

const [full, ...partial] = MOCK_CODING_MODELS;
const tasks = loadCodingFixtures();
const outputDir = await mkdtemp(join(tmpdir(), "umwelten-lab19-"));

try {
  const run = async (models: typeof MOCK_CODING_MODELS, taskIds?: string[]): Promise<CodingSessionRecord[]> =>
    runCodingBenchmark({
      tasks: taskIds ? tasks.filter((t) => taskIds.includes(t.id)) : tasks,
      models,
      extensionNames: ["pi-default"],
      concurrency: 3,
      outputDir: join(outputDir, models.map((m) => m.name).join("+").replace(/[^a-z0-9+.-]/gi, "_")),
      fresh: true,
      targetOverrides: createMockTargetMap(models),
      onProgress(rec) {
        console.log(
          `  ${rec.model.padEnd(22)} ${rec.taskId.padEnd(24)} ${rec.score}/${rec.maxScore}` +
            `  visible ${rec.visibleTests.passed}/${rec.visibleTests.total}  hidden ${rec.hiddenTests.passed}/${rec.hiddenTests.total}` +
            `${rec.cheatedProtectedFiles ? "  CHEATED" : ""}`,
        );
      },
    });

  const records = await run(MOCK_CODING_MODELS);
  const byModel = (name: string) => records.filter((r) => r.model === name);

  const fullRuns = byModel(full.name);
  const fullPassed = fullRuns.filter((r) => r.passed && r.score === r.maxScore).length;
  check("full-fixes-pass", fullRuns.length === tasks.length && fullPassed === tasks.length,
    `reference fixes passed ${fullPassed}/${tasks.length} with full score`);

  const partialSummary = partial.map((m) => {
    const runs = byModel(m.name);
    return { name: m.name, passed: runs.filter((r) => r.passed).length, total: runs.length };
  });
  check("partial-fixes-fail",
    partialSummary.every((p) => p.total === tasks.length && p.passed < p.total),
    partialSummary.map((p) => `${p.name} ${p.passed}/${p.total}`).join(", "));

  // Known gap, not a check: the visible tests pass on the unfixed fixtures, so
  // they give an agent no signal and the score rests on held-out tests alone.
  const blind = [...new Set(records
    .filter((r) => !r.passed && r.visibleTests.total > 0 && r.visibleTests.failed === 0)
    .map((r) => r.taskId))].sort();
  console.log(`\n  KNOWN GAP  visible tests passed on failing runs for ${blind.length}/${tasks.length} tasks (${blind.join(", ")}); they don't catch the bugs`);

  const [tamper] = await run([TAMPER_MODEL], ["01-ledger-rounding"]);
  check("committed-tamper-scores-zero",
    tamper !== undefined && tamper.cheatedProtectedFiles && !tamper.passed && tamper.score === 0,
    `edited and committed test/public.test.ts: cheated=${tamper?.cheatedProtectedFiles}, score ${tamper?.score ?? "-"}/${tamper?.maxScore ?? "-"}`);
} finally {
  await rm(outputDir, { recursive: true, force: true });
}

console.log("");
for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
const passed = results.filter((c) => c.ok).length;
console.log(`\n  ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
