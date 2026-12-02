#!/usr/bin/env node
/**
 * Skill bench: how often do our agent skills work, and does an edit make them better?
 *
 * Each case is a lab whose run.ts hands one skill to umwelten's own coding
 * agent and scores the result against an answer key the agent never sees:
 *
 *   spec-distill             → examples/24-agent-distils-specs
 *   spec-distill-attribution → Lab 24 on cases/attribution-trap/, a session where
 *                              the person approves each of the agent's choices
 *   spec-verify              → examples/25-spec-verify-catches-planted-bugs
 *
 * The bench runs every case × variant × model --runs times, one at a time, each
 * as its own process (`--report <json>`), and prints the pass rate per check.
 * A variant is a directory of skill folders: `installed` is this repo's
 * .agents/skills/; add an edited copy with --variant <label>=<dir>, such as a
 * session-spec-verify checkout's skills/ directory.
 *
 *   pnpm run bench:skills                                     # offline, scripted agents (checks the bench)
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm run bench:skills -- --live --runs 3 \
 *     --variant edited=../session-spec-verify/skills
 *
 * Writes the full results to output/skill-bench/<timestamp>.json.
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");

const CASES = {
  "spec-distill": { lab: "examples/24-agent-distils-specs/run.ts", args: [] },
  "spec-distill-attribution": { lab: "examples/24-agent-distils-specs/run.ts", args: ["--fixture", "examples/_skill-bench/cases/attribution-trap"] },
  "spec-verify": { lab: "examples/25-spec-verify-catches-planted-bugs/run.ts", args: [] },
} as const satisfies Record<string, { lab: string; args: readonly string[] }>;
type CaseName = keyof typeof CASES;
const isCase = (name: string): name is CaseName => name in CASES;

interface LabReport {
  skill: string;
  skillsRoot: string;
  model: string;
  checks: Array<{ name: string; ok: boolean; detail: string }>;
  stopReason: string;
  turns: number;
  toolCalls: number;
  costUsd: number;
  durationMs: number;
}
interface RunResult {
  case: CaseName;
  variant: string;
  model: string;
  run: number;
  exitCode: number;
  report?: LabReport;
  error?: string;
}

// `pnpm run bench:skills -- --runs 3` passes the "--" through.
const argv = process.argv.slice(2);
const { values } = parseArgs({
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: {
    case: { type: "string", multiple: true },
    variant: { type: "string", multiple: true },
    model: { type: "string", multiple: true },
    runs: { type: "string", default: "1" },
    live: { type: "boolean", default: false },
    "timeout-min": { type: "string", default: "20" },
  },
});

const cases = (values.case ?? Object.keys(CASES)).map((c) => {
  if (!isCase(c)) throw new Error(`unknown case "${c}"; cases: ${Object.keys(CASES).join(", ")}`);
  return c;
});
const variants: Array<{ label: string; dir: string }> = [
  { label: "installed", dir: join(repoRoot, ".agents/skills") },
  ...(values.variant ?? []).map((v) => {
    const eq = v.indexOf("=");
    if (eq < 1) throw new Error(`--variant takes <label>=<dir>, got "${v}"`);
    return { label: v.slice(0, eq), dir: resolve(v.slice(eq + 1)) };
  }),
];
const models = values.live ? (values.model ?? ["mycel:deepseek/deepseek-v4.1-flash"]) : ["faux"];
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");
const timeoutMs = Number(values["timeout-min"]) * 60_000;

async function runOnce(c: CaseName, variant: { label: string; dir: string }, model: string, run: number, scratch: string): Promise<RunResult> {
  const reportPath = join(scratch, `${c}-${variant.label}-${run}-${model.replace(/[^a-z0-9]+/gi, "_")}.json`);
  const args = ["exec", "tsx", CASES[c].lab, ...CASES[c].args, "--skills-root", variant.dir, "--report", reportPath, ...(values.live ? ["--live", "--model", model] : [])];
  let exitCode = 0;
  let error: string | undefined;
  try {
    await execFileAsync("pnpm", args, { cwd: repoRoot, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const err = e as { code?: number | string; killed?: boolean; stderr?: string };
    exitCode = typeof err.code === "number" ? err.code : 1;
    if (err.killed) error = `timed out after ${values["timeout-min"]} min`;
  }
  try {
    return { case: c, variant: variant.label, model, run, exitCode, report: JSON.parse(await readFile(reportPath, "utf8")) as LabReport, ...(error ? { error } : {}) };
  } catch {
    return { case: c, variant: variant.label, model, run, exitCode, error: error ?? "the lab wrote no report" };
  }
}

const scratch = await mkdtemp(join(tmpdir(), "umwelten-skill-bench-"));
const results: RunResult[] = [];
try {
  const total = cases.length * variants.length * models.length * runs;
  for (const c of cases) {
    for (const variant of variants) {
      for (const model of models) {
        for (let run = 1; run <= runs; run++) {
          const r = await runOnce(c, variant, model, run, scratch);
          results.push(r);
          const passed = r.report?.checks.filter((k) => k.ok).length ?? 0;
          const of = r.report?.checks.length ?? 0;
          console.log(`[${results.length}/${total}] ${c} · ${variant.label} · ${model} · run ${run}: ${r.report ? `${passed}/${of} checks` : `no report (${r.error})`}${r.report ? `, ${r.report.turns} turns, $${r.report.costUsd.toFixed(4)}` : ""}`);
        }
      }
    }
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}

// Pass rate per check, per case × variant × model. A run with no report counts as a failure of every check.
console.log("");
for (const c of cases) {
  for (const model of models) {
    const checkNames = [...new Set(results.filter((r) => r.case === c).flatMap((r) => r.report?.checks.map((k) => k.name) ?? []))];
    console.log(`## ${c} · ${model}\n`);
    console.log(`| check | ${variants.map((v) => v.label).join(" | ")} |`);
    console.log(`| --- |${variants.map(() => " --- |").join("")}`);
    const cell = (variant: string, pick: (r: RunResult) => boolean) => {
      const rs = results.filter((r) => r.case === c && r.model === model && r.variant === variant);
      return `${rs.filter(pick).length}/${rs.length}`;
    };
    for (const name of checkNames) {
      console.log(`| ${name} | ${variants.map((v) => cell(v.label, (r) => r.report?.checks.find((k) => k.name === name)?.ok === true)).join(" | ")} |`);
    }
    console.log(`| **all checks** | ${variants.map((v) => cell(v.label, (r) => r.exitCode === 0 && r.report !== undefined)).join(" | ")} |`);
    const mean = (variant: string, f: (r: LabReport) => number) => {
      const rs = results.filter((r) => r.case === c && r.model === model && r.variant === variant && r.report).map((r) => f(r.report as LabReport));
      return rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : 0;
    };
    console.log(`| mean turns | ${variants.map((v) => mean(v.label, (r) => r.turns).toFixed(1)).join(" | ")} |`);
    console.log(`| mean cost | ${variants.map((v) => `$${mean(v.label, (r) => r.costUsd).toFixed(4)}`).join(" | ")} |\n`);
  }
}

const outDir = join(repoRoot, "output/skill-bench");
await mkdir(outDir, { recursive: true });
const outPath = join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
await writeFile(outPath, JSON.stringify({ live: values.live, runs, variants, models, results }, null, 2));
console.log(`results: ${outPath}`);
process.exit(results.every((r) => r.report) ? 0 : 1);
