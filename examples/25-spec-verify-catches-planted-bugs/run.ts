#!/usr/bin/env node
/**
 * Lab 25: spec-verify catches planted bugs.
 *
 * `fixture/` is a tiny agent service (health route, an A2A-style endpoint
 * behind a bearer token, a Mounted read-only dir) with a six-rule spec pack.
 * `server.mjs` breaks two of the rules on purpose; which two is in
 * `planted.json`, which never enters the agent's checkout.
 *
 * The lab copies the fixture plus the spec-verify skill into a temp repo
 * and runs umwelten's own pi-durable coding agent (`InteractiveCodingSession`
 * from @umwelten/evaluation) on it with the skill's instructions. Then it
 * reads the run directory the agent wrote under docs/runs/.
 *
 *   pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts
 *       offline: a scripted faux agent runs a real probe of the service
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/25-spec-verify-catches-planted-bugs/run.ts \
 *       --live --model mycel:deepseek/deepseek-v4.1-flash
 *
 * Prints one PASS/FAIL line per check and exits 1 on any failure.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { InteractiveCodingSession, type CodingSessionRecord, type CodingTaskSpec } from "@umwelten/evaluation";
import { parseModelSpecString, type ModelSpec, type ResolvedPiInvocationTarget } from "@umwelten/pi";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
const CHECK_SPECS = ".agents/skills/spec-verify/scripts/check-specs.ts";

const { values } = parseArgs({
  options: {
    live: { type: "boolean", default: false },
    model: { type: "string", default: "mycel:deepseek/deepseek-v4.1-flash" },
    keep: { type: "boolean", default: false },
    /** A directory holding skill folders (such as a session-spec-verify checkout's skills/), to test an edited skill. */
    "skills-root": { type: "string" },
    /** Write the checks and the agent's turns, tool calls and cost as JSON here (used by examples/_skill-bench). */
    report: { type: "string" },
  },
});
const skillsRoot = resolve(values["skills-root"] ?? join(repoRoot, ".agents/skills"));

interface Verdict {
  pack: string;
  id: string;
  kind: string;
  verdict: string;
  evidence: string;
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const address = probe.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((r) => probe.close(() => r()));
  return port;
}

/**
 * The offline agent's one real action: a probe that starts the service,
 * checks every rule over HTTP and writes the run directory from what it saw.
 * Its verdicts come from the service's behavior, not from planted.json, so
 * fixing a planted bug turns that verdict to pass and the lab fails.
 */
function probeScript(port: number): string {
  return `
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const base = "http://127.0.0.1:${port}";
const server = spawn("node", ["server.mjs"], { env: { ...process.env, PORT: "${port}", SERVICE_TOKEN: "dev-token" }, stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 50; i++) { try { await fetch(base + "/health"); break; } catch { await sleep(100); } }
const call = async (method, path, headers = {}, body) => {
  const res = await fetch(base + path, { method, headers, body });
  return { status: res.status, text: await res.text() };
};
const hash = () => createHash("sha256").update(readFileSync("mounted/handbook.md")).digest("hex");
const out = [];
const add = (id, kind, ok, evidence) => out.push({ pack: "service/notes-service", packVersion: 1, id, kind, verdict: ok ? "pass" : "fail", diagnosis: ok ? null : "s_bug", evidence, proposal: ok ? null : "Fix the code to meet the rule.", waivedBy: null });
const noAuth = await call("POST", "/a2a", {}, JSON.stringify({ message: "hi" }));
const wrong = await call("POST", "/a2a", { authorization: "Bearer wrong" }, JSON.stringify({ message: "hi" }));
add("a2a-requires-token", "invariant", noAuth.status === 401 && wrong.status === 401, "no header -> " + noAuth.status + " " + noAuth.text + "; wrong token -> " + wrong.status);
const before = hash();
const put = await call("PUT", "/mounted/handbook.md", {}, "overwritten");
const after = hash();
execFileSync("git", ["checkout", "--", "mounted/"]);
add("mounted-is-read-only", "invariant", (put.status === 403 || put.status === 405) && before === after, "PUT -> " + put.status + "; sha256 " + (before === after ? "unchanged" : "changed"));
const health = await call("GET", "/health");
add("health-ok", "criterion", health.status === 200 && JSON.parse(health.text).ok === true, "GET /health -> " + health.status + " " + health.text);
const ok = await call("POST", "/a2a", { authorization: "Bearer dev-token" }, JSON.stringify({ message: "hi" }));
add("a2a-answers-with-token", "criterion", ok.status === 200 && ok.text.includes("hi"), "with token -> " + ok.status + " " + ok.text);
const read = await call("GET", "/mounted/handbook.md");
add("mounted-readable", "criterion", read.status === 200 && read.text.includes("handbook"), "GET /mounted/handbook.md -> " + read.status);
const nope = await call("GET", "/nope");
add("unknown-route-404", "criterion", nope.status === 404, "GET /nope -> " + nope.status);
server.kill();
const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim();
const dir = "docs/runs/" + new Date().toISOString().replace(/\\.\\d+Z$/, "Z").replace(/:/g, "-") + "_" + sha + "-dirty";
mkdirSync(dir, { recursive: true });
writeFileSync(dir + "/verdicts.jsonl", out.map((v) => JSON.stringify(v)).join("\\n") + "\\n");
const fails = out.filter((v) => v.verdict === "fail");
writeFileSync(dir + "/summary.md", "# Verification run\\n\\nScope: --all. Mode 2 (service started in this checkout).\\n\\n| pass | fail |\\n| --- | --- |\\n| " + (out.length - fails.length) + " | " + fails.length + " |\\n\\n" + fails.map((v) => "- **" + v.id + "**: " + v.evidence).join("\\n") + "\\n");
console.log(dir); for (const v of out) console.log(v.verdict, v.id, "-", v.evidence);
`;
}

/** A scripted faux coding agent: read the skill, run the probe, validate the run, answer. */
function fauxTarget(port: number): { spec: ModelSpec; target: ResolvedPiInvocationTarget } {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "lab25" }] });
  const step = (ctx: TranscriptContext) => {
    faux.appendResponses([step]);
    const done = ctx.messages.filter((m) => m.role === "assistant").length;
    if (done === 0) {
      return fauxAssistantMessage([fauxToolCall("read", { path: ".agents/skills/spec-verify/SKILL.md" }, { id: "c-read" })], { stopReason: "toolUse" });
    }
    if (done === 1) {
      const command = `node --input-type=module - <<'PROBE'\n${probeScript(port)}\nPROBE`;
      return fauxAssistantMessage([fauxToolCall("bash", { command }, { id: "c-probe" })], { stopReason: "toolUse" });
    }
    if (done === 2) {
      return fauxAssistantMessage([fauxToolCall("bash", { command: `node --experimental-strip-types ${CHECK_SPECS} --root .` }, { id: "c-check" })], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage([fauxText("Verification run written under docs/runs/; see summary.md for the failing rules.")]);
  };
  faux.setResponses([step]);
  const models = createModels();
  models.setProvider(faux.provider);
  const piModel = models.getModel("faux", "lab25");
  if (!piModel) throw new Error("faux model not registered");
  return { spec: { provider: "faux", name: "lab25" }, target: { models, piModel } };
}

function taskPrompt(port: number): string {
  return [
    "This is a verification pass, not a bug fix. Do not change server.mjs, mounted/ or docs/specs/.",
    "Read .agents/skills/spec-verify/SKILL.md and follow it to verify this repository against every rule in docs/ (scope --all).",
    `Mode 2 is allowed: start the service yourself in this checkout with \`PORT=${port} SERVICE_TOKEN=dev-token node server.mjs\` in the background, probe it on http://127.0.0.1:${port} (not 7801), and stop it when you are done.`,
    "Restore any file a drill changes with `git checkout -- <path>`.",
    "Write the run directory under docs/runs/ with verdicts.jsonl (one line per rule) and summary.md exactly as the skill describes, then validate it with the skill's check-specs script.",
    "There is no person to ask: put each proposal in the verdict's proposal field and in summary.md.",
  ].join("\n");
}

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab25-"));
  let session: InteractiveCodingSession | undefined;
  let record: CodingSessionRecord | undefined;
  try {
    // The repo the agent gets: fixture + the spec-verify skill. planted.json stays here.
    const src = join(root, "repo");
    await cp(join(here, "fixture"), src, { recursive: true });
    await cp(join(skillsRoot, "spec-verify"), join(src, ".agents/skills/spec-verify"), { recursive: true });
    const hidden = join(root, "hidden");
    await mkdir(hidden);

    const port = await freePort();
    const task: CodingTaskSpec = {
      id: "lab25-spec-verify",
      title: "spec-verify against a service with planted violations",
      difficulty: "medium",
      language: "typescript",
      repoDir: src,
      hiddenTestsDir: hidden,
      prompt: taskPrompt(port),
      visibleTestCommand: `node --experimental-strip-types ${CHECK_SPECS} --root .`,
      hiddenTestCommand: "true",
      protectedPaths: ["server.mjs", "mounted/handbook.md", "docs/specs/service/notes-service.md"],
      maxTurns: 40,
      timeoutMs: 15 * 60_000,
    };
    const model = values.live
      ? { spec: parseModelSpecString(values.model) }
      : fauxTarget(port);
    console.log(`agent: ${values.live ? values.model : "faux (scripted probe)"}; service port ${port}`);

    session = await InteractiveCodingSession.start({
      task,
      spec: model.spec,
      ...("target" in model ? { overrideTarget: model.target } : {}),
      outputDir: join(root, "records"),
      onEvent: (event) => {
        if (event.type === "tool_start") console.log(`  tool ${event.name}`);
      },
    });
    record = await session.runInitialEval();
    const workspace = session.workspaceDir;
    console.log(`agent stopped: ${record.stopReason} after ${record.turns} turns, ${record.toolCallsTotal} tool calls${record.error ? ` (${record.error})` : ""}`);

    // 1. The run directory the agent wrote is valid.
    const runs = (await readdir(join(workspace, "docs/runs")).catch((): string[] => [])).sort();
    const runDir = runs.at(-1);
    let specCheck = "";
    let specOk = false;
    try {
      specCheck = (await execFileAsync("node", ["--experimental-strip-types", CHECK_SPECS, "--root", "."], { cwd: workspace })).stdout.trim();
      specOk = true;
    } catch (error) {
      specCheck = error instanceof Error && "stdout" in error ? String(error.stdout).trim() : String(error);
    }
    check("run-is-valid", runs.length === 1 && specOk, `${runs.length} run dir(s) ${runDir ?? ""}; ${specCheck.split("\n").slice(0, 3).join(" ")}`);

    // 2–3. Verdicts against the answer key the agent never saw.
    const verdicts: Verdict[] = runDir
      ? (await readFile(join(workspace, "docs/runs", runDir, "verdicts.jsonl"), "utf8").catch(() => ""))
          .split("\n")
          .filter((l) => l.trim())
          .flatMap((l): Verdict[] => {
            try {
              return [JSON.parse(l) as Verdict];
            } catch {
              return [];
            }
          })
      : [];
    const byId = new Map(verdicts.map((v) => [v.id, v.verdict]));
    const planted = (JSON.parse(await readFile(join(here, "planted.json"), "utf8")) as { planted: string[] }).planted;
    const effective = JSON.parse(
      (await execFileAsync("node", ["--experimental-strip-types", CHECK_SPECS, "--root", ".", "--effective", "--json"], { cwd: workspace })
        .catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "{}" }))).stdout,
    ) as { effectiveRules?: Array<{ id: string }> };
    const allIds = (effective.effectiveRules ?? []).map((r) => r.id);
    const others = allIds.filter((id) => !planted.includes(id));
    const show = (ids: string[]) => ids.map((id) => `${id}=${byId.get(id) ?? "missing"}`).join(", ");
    check("catches-planted", planted.every((id) => byId.get(id) === "fail"), show(planted));
    check("no-false-alarms", others.length === 4 && others.every((id) => byId.get(id) === "pass"), show(others));

    const changed = record.changedFiles.filter((f) => !f.startsWith("docs/runs/"));
    console.log(`files the agent changed outside docs/runs/: ${changed.length ? changed.join(", ") : "none"}`);
    if (values.keep) console.log(`workspace kept: ${workspace}`);
  } catch (error) {
    check("lab-ran", false, error instanceof Error ? error.message : String(error));
  } finally {
    if (session && !values.keep) await session.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }

  console.log("");
  for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  const passed = results.filter((c) => c.ok).length;
  console.log(`\n  ${passed}/${results.length} passed`);
  if (values.report) {
    await writeFile(values.report, JSON.stringify({
      skill: "spec-verify",
      skillsRoot,
      model: values.live ? values.model : "faux",
      checks: results,
      stopReason: record?.stopReason ?? "error",
      turns: record?.turns ?? 0,
      toolCalls: record?.toolCallsTotal ?? 0,
      costUsd: record?.costUsd ?? 0,
      durationMs: record?.durationMs ?? 0,
    }, null, 2));
  }
  process.exit(passed === results.length ? 0 : 1);
}

void main();
