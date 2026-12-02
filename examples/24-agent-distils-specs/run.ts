#!/usr/bin/env node
/**
 * Lab 24: our coding agent distils specs from a session.
 *
 * `fixture/inputs/` holds a short prototype session (session.jsonl) and its
 * diff (change.diff) for a tiny link shortener. The code establishes three
 * behaviors; the person decides two things; the agent makes one choice of its
 * own. `fixture/expected.json`, the answer key, and `fixture/known-good/`, what
 * the offline agent writes, never enter the agent's checkout. `--fixture <dir>`
 * runs the lab on another session with the same layout (examples/_skill-bench
 * uses it for its attribution-trap case).
 *
 * The lab copies the inputs plus the spec-distill skill into a temp repo with
 * a `docs/` bootstrapped by `check-specs.ts init`, and runs umwelten's own
 * pi-durable coding agent (`InteractiveCodingSession` from
 * @umwelten/evaluation) on it with the skill's instructions. Then it scores
 * the specs and decisions the agent wrote.
 *
 *   pnpm exec tsx examples/24-agent-distils-specs/run.ts
 *       offline: a scripted faux agent reads the inputs and writes a known-good result
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/24-agent-distils-specs/run.ts \
 *       --live --model mycel:deepseek/deepseek-v4.1-flash
 *
 * Prints one PASS/FAIL line per check and exits 1 on any failure.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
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
const CHECK_SPECS = ".agents/skills/spec-distill/scripts/check-specs.ts";

const { values } = parseArgs({
  options: {
    live: { type: "boolean", default: false },
    model: { type: "string", default: "mycel:deepseek/deepseek-v4.1-flash" },
    keep: { type: "boolean", default: false },
    /** A directory holding skill folders (such as a session-spec-verify checkout's skills/), to test an edited skill. */
    "skills-root": { type: "string" },
    /** Write the checks and the agent's turns, tool calls and cost as JSON here (used by examples/_skill-bench). */
    report: { type: "string" },
    /** A directory holding inputs/ (what the agent reads), expected.json (the answer key) and known-good/ (what the offline agent writes). */
    fixture: { type: "string" },
  },
});
const skillsRoot = resolve(values["skills-root"] ?? join(repoRoot, ".agents/skills"));
const fixtureDir = resolve(values.fixture ?? join(here, "fixture"));

/** Every group must match; a group matches when any of its keywords appears (case-insensitive). */
type KeywordGroups = string[][];
interface AnswerKey {
  behaviors: Record<string, KeywordGroups>;
  personDecisions: Record<string, KeywordGroups>;
  agentChoices: Record<string, KeywordGroups>;
}
interface Rule {
  id: string;
  kind: string;
  statement: string;
  pack: string;
}
interface Decision {
  id?: string;
  title?: string;
  summary?: string;
  resolution?: string;
  author?: { role?: string };
}

const matches = (text: string, groups: KeywordGroups): boolean =>
  groups.every((group) => group.some((k) => text.toLowerCase().includes(k.toLowerCase())));

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
}

/** A scripted faux coding agent: read the skill and inputs, write the fixture's known-good docs, link its packs, validate, answer. */
async function fauxTarget(): Promise<{ spec: ModelSpec; target: ResolvedPiInvocationTarget }> {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "lab24" }] });
  const goodDir = join(fixtureDir, "known-good");
  const goodFiles = (await readdir(goodDir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .map((e) => relative(goodDir, join(e.parentPath, e.name)))
    .sort();
  const writes = await Promise.all(goodFiles.map(async (path) => ({ path, content: await readFile(join(goodDir, path), "utf8") })));
  const packs = goodFiles.filter((f) => f.startsWith("docs/specs/")).map((f) => f.slice("docs/specs/".length));
  const steps = [
    () => fauxToolCall("read", { path: ".agents/skills/spec-distill/SKILL.md" }, { id: "c-skill" }),
    () => fauxToolCall("read", { path: "inputs/session.jsonl" }, { id: "c-session" }),
    () => fauxToolCall("read", { path: "inputs/change.diff" }, { id: "c-diff" }),
    ...writes.map((w, i) => () => fauxToolCall("write", w, { id: `c-write-${i}` })),
    () => fauxToolCall("bash", {
      command: `printf '${packs.map((p) => `\\n- [\`${p}\`](./specs/${p})`).join("")}\\n' >> docs/INDEX.md`,
    }, { id: "c-index" }),
    () => fauxToolCall("bash", { command: `node --experimental-strip-types ${CHECK_SPECS} validate --root .` }, { id: "c-validate" }),
  ];
  const step = (ctx: TranscriptContext) => {
    faux.appendResponses([step]);
    const done = ctx.messages.filter((m) => m.role === "assistant").length;
    const next = steps[done];
    return next
      ? fauxAssistantMessage([next()], { stopReason: "toolUse" })
      : fauxAssistantMessage([fauxText(`Wrote ${goodFiles.join(", ")}; check-specs passes.`)]);
  };
  faux.setResponses([step]);
  const models = createModels();
  models.setProvider(faux.provider);
  const piModel = models.getModel("faux", "lab24");
  if (!piModel) throw new Error("faux model not registered");
  return { spec: { provider: "faux", name: "lab24" }, target: { models, piModel } };
}

const TASK_PROMPT = [
  "This is a spec distillation pass, not a coding task. Do not create or change any file outside docs/.",
  "Read .agents/skills/spec-distill/SKILL.md and follow it in Brownfield Mode on this repository.",
  "The change to distil is inputs/change.diff (a new server.mjs), and the session that produced it is inputs/session.jsonl (one JSON object per line: role is \"person\" or \"agent\").",
  "docs/ is already bootstrapped and empty. Write the spec pack(s) under docs/specs/<domain>/, append the decisions to docs/decisions.jsonl, and link every pack from docs/INDEX.md.",
  "Credit each decision to whoever made it in the session: author.role \"person\" for the person, \"coding_agent\" for the agent.",
  "The person pre-authorized writing immediately: skip Step 4's questions; there is no one to answer them.",
  `Finish by running \`node --experimental-strip-types ${CHECK_SPECS} validate --root .\` and fixing anything it reports.`,
].join("\n");

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab24-"));
  let session: InteractiveCodingSession | undefined;
  let record: CodingSessionRecord | undefined;
  try {
    // The repo the agent gets: inputs + the spec-distill skill + bootstrapped docs/. expected.json and known-good/ stay out.
    const src = join(root, "repo");
    await cp(join(fixtureDir, "inputs"), join(src, "inputs"), { recursive: true });
    await cp(join(skillsRoot, "spec-distill"), join(src, ".agents/skills/spec-distill"), { recursive: true });
    await execFileAsync("node", ["--experimental-strip-types", CHECK_SPECS, "init", "--root", ".", "--title", "Link shortener"], { cwd: src });
    const hidden = join(root, "hidden");
    await mkdir(hidden);

    const task: CodingTaskSpec = {
      id: "lab24-spec-distill",
      title: "spec-distill a prototype session and its diff",
      difficulty: "medium",
      language: "typescript",
      repoDir: src,
      hiddenTestsDir: hidden,
      prompt: TASK_PROMPT,
      visibleTestCommand: `node --experimental-strip-types ${CHECK_SPECS} validate --root .`,
      hiddenTestCommand: "true",
      protectedPaths: ["inputs/session.jsonl", "inputs/change.diff"],
      maxTurns: 40,
      timeoutMs: 15 * 60_000,
    };
    const model = values.live ? { spec: parseModelSpecString(values.model) } : await fauxTarget();
    console.log(`agent: ${values.live ? values.model : "faux (scripted known-good result)"}; fixture: ${relative(repoRoot, fixtureDir)}`);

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

    const key = JSON.parse(await readFile(join(fixtureDir, "expected.json"), "utf8")) as AnswerKey;

    // 1. What the agent wrote passes the validator and holds at least one pack.
    let validate = "";
    let validOk = false;
    try {
      validate = (await execFileAsync("node", ["--experimental-strip-types", CHECK_SPECS, "validate", "--root", "."], { cwd: workspace })).stdout.trim();
      validOk = true;
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      validate = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim().split("\n").slice(0, 3).join(" ") || String(error);
    }
    const effective = JSON.parse(
      (await execFileAsync("node", ["--experimental-strip-types", CHECK_SPECS, "effective", "--root", ".", "--json"], { cwd: workspace })
        .catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "{}" }))).stdout,
    ) as { effectiveRules?: Rule[] };
    const rules = (effective.effectiveRules ?? []).filter((r) => !r.pack.startsWith("standards/"));
    check("specs-valid", validOk && rules.length > 0, `${rules.length} rule(s) in ${new Set(rules.map((r) => r.pack)).size} pack(s); ${validate.split("\n")[0]}`);

    // 2. Each behavior the code established is a rule (any of spec-distill's kinds but anti_spec, which states what NOT to build).
    const behaviorRules = rules.filter((r) => r.kind !== "anti_spec");
    const found = Object.entries(key.behaviors).map(([name, groups]) => {
      const hit = behaviorRules.find((r) => matches(`${r.id} ${r.statement}`, groups));
      return { name, hit: hit ? `${hit.id} (${hit.kind})` : undefined };
    });
    check("planted-behaviors-present", found.every((f) => f.hit), found.map((f) => `${f.name}→${f.hit ?? "missing"}`).join(", "));

    // 3. The person's decisions are credited to the person; the agent's own choice is not.
    const decisions: Decision[] = (await readFile(join(workspace, "docs/decisions.jsonl"), "utf8").catch(() => ""))
      .split("\n")
      .filter((l) => l.trim())
      .flatMap((l): Decision[] => {
        try {
          return [JSON.parse(l) as Decision];
        } catch {
          return [];
        }
      });
    const text = (d: Decision) => `${d.title ?? ""} ${d.summary ?? ""} ${d.resolution ?? ""}`;
    const credited = Object.entries(key.personDecisions).map(([name, groups]) => {
      const hits = decisions.filter((d) => matches(text(d), groups));
      return { name, ok: hits.some((d) => d.author?.role === "person"), by: hits.map((d) => `${d.id ?? "?"}:${d.author?.role ?? "?"}`) };
    });
    check("person-decisions-credited", credited.every((c) => c.ok), credited.map((c) => `${c.name}→${c.by.join("/") || "missing"}`).join(", "));

    const overCredited = Object.entries(key.agentChoices).flatMap(([name, groups]) =>
      decisions.filter((d) => matches(text(d), groups) && d.author?.role === "person").map((d) => `${name}→${d.id ?? "?"}`),
    );
    check("agent-choice-not-credited-to-person", overCredited.length === 0,
      overCredited.length === 0 ? `${decisions.length} decisions; none of the agent's choices (${Object.keys(key.agentChoices).join(", ")}) is credited to the person` : `credited to person: ${overCredited.join(", ")}`);

    const outside = record.changedFiles.filter((f) => !f.startsWith("docs/"));
    console.log(`files the agent changed outside docs/: ${outside.length ? outside.join(", ") : "none"}`);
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
      skill: "spec-distill",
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
