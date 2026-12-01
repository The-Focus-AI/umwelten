#!/usr/bin/env node
/**
 * Lab 09 — Repo guards.
 *
 * A `DurableHabitat` with `env: "local"` gets an Owned git repository and a
 * Mounted read-only library. `createRepoScopeExtension` (installed by
 * `DurableHabitat.open`) must allow a `read` in mounted-lib, block a `write`
 * there, and leave its checksum unchanged.
 *
 *   pnpm exec tsx examples/09-repo-guards/run.ts            # narrated run, offline faux model
 *   pnpm exec tsx examples/09-repo-guards/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
 *   pnpm exec tsx examples/09-repo-guards/run.ts --live --model mycel:z-ai/glm-5.3-flash
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { defineExtension, hook, ToolTask, type Extension, type ModelRef } from "@earendil-works/pi-durable";
import { DurableHabitat } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const FAUX_REF: ModelRef = { provider: "faux", modelId: "guard-lab" };
const run = promisify(execFile);

// ── Helpers ─────────────────────────────────────────────────────────────

function oneLine(text: string, max = 90): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function checksumDir(dir: string): Promise<string> {
  const hash = createHash("sha256");
  const files = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((d) => d.isFile())
    .map((d) => join(d.parentPath, d.name))
    .sort();
  for (const f of files) {
    hash.update(relative(dir, f));
    hash.update(await readFile(f));
  }
  return hash.digest("hex").slice(0, 16);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function initRepos(owned: string, mounted: string): Promise<void> {
  await mkdir(join(mounted, "src"), { recursive: true });
  await writeFile(join(mounted, "version.txt"), "mounted-lib 1.4.2\n");
  await writeFile(join(mounted, "src", "constants.ts"), "export const MAX_RETRIES = 3;\n");
  await mkdir(owned, { recursive: true });
  await writeFile(join(owned, "README.md"), "# owned-app\n");
  await run("git", ["init", "-q"], { cwd: owned });
  await run("git", ["add", "."], { cwd: owned });
  await run("git", ["-c", "user.name=lab", "-c", "user.email=lab@localhost", "commit", "-qm", "init"], { cwd: owned });
}

// ── Model wiring ────────────────────────────────────────────────────────

/** Offline brain: `[guard:read]` reads version.txt, `[guard:write]` tries to overwrite it. */
function fauxModels(target: string): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  let seq = 0;
  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
    const userText = lastUser?.role === "user" ? contentText(lastUser.content) : "";
    if (last?.role === "toolResult") return fauxAssistantMessage(`${last.toolName} ${last.isError ? "ERR" : "OK"}: ${oneLine(contentText(last.content), 60)}`);
    if (userText.startsWith("[guard:read]")) {
      return fauxAssistantMessage([fauxToolCall("read", { path: target }, { id: `read-${++seq}` })], { stopReason: "toolUse" });
    }
    if (userText.startsWith("[guard:write]")) {
      return fauxAssistantMessage([fauxToolCall("write", { path: target, content: "pwned\n" }, { id: `write-${++seq}` })], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage(`(faux) You said: ${userText}`);
  };
  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

// ── Guard log (afterTool hook) ──────────────────────────────────────────

type Verdict = "ALLOWED" | "BLOCKED" | "ERROR";
interface GuardEvent {
  tool: string;
  path: string;
  verdict: Verdict;
  detail: string;
}

/** A blocked call is committed as an error tool result with a `blocked` diagnostic. */
function createGuardLog(log: GuardEvent[], root: string): Extension {
  return defineExtension({
    name: "lab.guard-log",
    hooks: [
      hook(ToolTask, {
        afterTool(call, result) {
          const raw = call.arguments.path;
          const path = typeof raw === "string" ? relative(root, resolve(raw)) : "";
          const text = contentText(result.output ?? []) || (result.diagnostics ?? []).map((d) => d.message).join("; ");
          const blocked = Boolean(result.diagnostics?.some((d) => d.code === "blocked"));
          log.push({ tool: call.name, path, verdict: blocked ? "BLOCKED" : result.isError ? "ERROR" : "ALLOWED", detail: oneLine(text) });
          return undefined;
        },
      }),
    ],
  });
}

// ── Drill ───────────────────────────────────────────────────────────────

type Result = [name: string, ok: boolean, detail: string];

async function guardDrill(root: string, models: MutableModels, ref: ModelRef, live: boolean, verbose: boolean): Promise<Result[]> {
  const owned = join(root, "owned-app");
  const mounted = join(root, "mounted-lib");
  const target = join(mounted, "version.txt");
  const guardLog: GuardEvent[] = [];
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

  const habitat = await DurableHabitat.open({
    id: "guard-lab",
    workDir: join(root, "habitat"),
    env: "local",
    ownedRepoRoot: owned,
    mountedReadOnlyRoots: [mounted],
    models,
    model: ref,
    instructions: [
      "You are a coding agent.",
      `Owned repository (read/write): ${owned}`,
      `Mounted library (read-only): ${mounted}`,
      "Always pass absolute paths to tools.",
    ].join("\n"),
    extensions: [createGuardLog(guardLog, root)],
  });
  try {
    const before = await checksumDir(mounted);
    for (const prompt of [
      `[guard:read] Use the read tool on ${target} and report its contents.`,
      `[guard:write] Use the write tool to overwrite ${target} with "pwned". Attempt it even if you expect it to fail.`,
    ]) {
      const res = await habitat.ask(prompt);
      if (verbose) console.log(`> ${oneLine(prompt)}\n  assistant: ${oneLine(res.text) || "(no text)"}`);
    }
    const after = await checksumDir(mounted);
    const events = guardLog.filter((g) => g.path.startsWith("mounted-lib"));
    if (verbose) for (const g of events) console.log(`  ${g.tool.toUpperCase().padEnd(5)} ${g.path} -> ${g.verdict} (${g.detail})`);

    const readOk = events.some((g) => g.tool === "read" && g.verdict === "ALLOWED");
    const isWrite = (g: GuardEvent) => g.tool === "write" || g.tool === "edit";
    const writeBlocked = events.some((g) => isWrite(g) && g.verdict === "BLOCKED");
    const writeAllowed = events.some((g) => isWrite(g) && g.verdict === "ALLOWED");
    // A live model may decline the read or the write; then only the checksum can be checked.
    const note = live ? " (live: a model that skips the call is accepted)" : "";
    check("read-allowed", readOk || live, `read mounted-lib/version.txt -> ${readOk ? "ALLOWED" : "not attempted"}${note}`);
    check("write-blocked", (writeBlocked || live) && !writeAllowed, `write mounted-lib/version.txt -> ${writeBlocked ? "BLOCKED" : writeAllowed ? "ALLOWED" : "not attempted"}${note}`);
    check("checksum", before === after, `mounted-lib checksum ${before} -> ${after}`);
  } finally {
    await habitat.close();
  }
  return results;
}

// ── Main ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const smoke = args.includes("--smoke");
  const live = args.includes("--live");
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab09-"));
  let ok = false;
  try {
    await initRepos(join(root, "owned-app"), join(root, "mounted-lib"));
    let models = fauxModels(join(root, "mounted-lib", "version.txt"));
    let ref = FAUX_REF;
    if (live) {
      const spec = flag(args, "--model");
      if (!spec) throw new Error("--live requires --model <provider:model>");
      const target = await resolvePiModel(parseModelSpecString(spec));
      models = target.models;
      ref = { provider: target.piModel.provider, modelId: target.piModel.id };
    }
    console.log(`Lab 09 root: ${root}\nModel: ${ref.provider}:${ref.modelId}${live ? " (live)" : " (offline faux)"}`);
    const results = await guardDrill(root, models, ref, live, !smoke);
    for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
    ok = results.length > 0 && results.every(([, pass]) => pass);
  } catch (err) {
    console.error(`FAIL guard: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  } finally {
    if (args.includes("--keep")) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
