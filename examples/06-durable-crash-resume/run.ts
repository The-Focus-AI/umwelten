#!/usr/bin/env node
/**
 * Lab 06 — Durable crash resume.
 *
 * A child worker holds `habitat.sqlite` mid-turn (after a `write` tool result
 * committed, while the next generation awaits the model). The parent sends
 * SIGKILL, reopens the same file, inspects it, and resumes the turn.
 *
 *   pnpm exec tsx examples/06-durable-crash-resume/run.ts            # narrated run, offline faux model
 *   pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
 *   pnpm exec tsx examples/06-durable-crash-resume/run.ts --live --model mycel:z-ai/glm-5.3-flash
 */

import { fork } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
  type Message,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { type Conversation, type Cursor, type EntryRecord, type ModelRef } from "@earendil-works/pi-durable";
import { DurableHabitat } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "crash-lab" };
const MARKER = "crash-marker.txt";
const MARKER_TEXT = "written before SIGKILL\n";
const TAMPERED = "edited by the parent after the crash\n";
/** How long the parent waits for the worker to reach mid-turn. Raise it on a loaded machine. */
const MIDTURN_TIMEOUT_MS = Number(process.env.LAB06_MIDTURN_TIMEOUT_MS) || 120_000;

// ── Helpers ─────────────────────────────────────────────────────────────

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describe(m: Message | undefined): string {
  if (!m) return "";
  if (m.role === "user") return `user: ${oneLine(contentText(m.content))}`;
  if (m.role === "toolResult") return `toolResult ${m.toolName} ${m.isError ? "ERR" : "OK"}: ${oneLine(contentText(m.content), 50)}`;
  if (m.role === "assistant") {
    const parts = m.content.map((b) => (b.type === "text" ? oneLine(b.text) : b.type === "toolCall" ? `→${b.name}()` : ""));
    return `assistant: ${parts.filter(Boolean).join(" ")}`;
  }
  return m.role;
}

interface EntrySummary {
  id: number;
  kind: string;
  role: string;
  preview: string;
}

const summarize = (e: EntryRecord): EntrySummary => ({
  id: e.id,
  kind: e.kind,
  role: e.model?.[0]?.role ?? "",
  preview: describe(e.model?.[0]),
});

async function allEntries(conv: Conversation): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conv.entries({ order: "ascending" }, 200, cursor, CTX);
    out.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return out;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

// ── Model wiring ────────────────────────────────────────────────────────

/**
 * Offline brain. `[crash:stall]` asks for one `write`; after its result the
 * worker's brain calls `onStall` and never answers, so the turn hangs mid-generation.
 */
function fauxModels(owned: string, onStall?: () => void): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  let seq = 0;
  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
    const userText = lastUser?.role === "user" ? contentText(lastUser.content) : "";
    if (last?.role === "toolResult") {
      if (onStall) {
        onStall();
        return new Promise<never>(() => undefined); // hang until SIGKILL
      }
      return fauxAssistantMessage(`Tool results: ${last.toolName}:${last.isError ? "ERR" : "OK"}`);
    }
    if (userText.startsWith("[crash:stall]")) {
      const call = fauxToolCall("write", { path: join(owned, MARKER), content: MARKER_TEXT }, { id: `write-${++seq}` });
      return fauxAssistantMessage([call], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage(`(faux) You said: ${userText}`);
  };
  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

// ── Worker (child process) ──────────────────────────────────────────────

type WorkerMessage = { type: "stalled"; entries: EntrySummary[] } | { type: "error"; message: string };

function isWorkerMessage(v: unknown): v is WorkerMessage {
  if (typeof v !== "object" || v === null || !("type" in v)) return false;
  return (v.type === "stalled" && "entries" in v && Array.isArray(v.entries)) || (v.type === "error" && "message" in v);
}

async function runWorker(root: string): Promise<void> {
  const send = (msg: WorkerMessage) => process.send?.(msg);
  setInterval(() => undefined, 1_000); // stay alive until SIGKILL
  let habitat: DurableHabitat | undefined;
  const models = fauxModels(join(root, "owned-app"), () => {
    void (async () => {
      if (!habitat) return;
      send({ type: "stalled", entries: (await allEntries(await habitat.root())).map(summarize) });
    })();
  });
  try {
    habitat = await DurableHabitat.open({
      id: "crash-lab",
      workDir: join(root, "habitat"),
      env: "local",
      ownedRepoRoot: join(root, "owned-app"),
      models,
      model: FAUX_REF,
    });
    await habitat.ask("[crash] warm-up turn that fully commits");
    const conv = await habitat.root();
    await conv.submit({ type: "input", content: `[crash:stall] Write ${MARKER}, then answer.`, whenBusy: "followUp" }, CTX);
  } catch (err) {
    send({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
}

// ── Drill ───────────────────────────────────────────────────────────────

async function crashDrill(root: string, live: { models: MutableModels; ref: ModelRef } | undefined, verbose: boolean) {
  const log = (s: string) => verbose && console.log(s);
  const owned = join(root, "owned-app");
  const results: [string, boolean, string][] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

  // 1. Worker runs until it is mid-turn.
  const worker = fork(fileURLToPath(import.meta.url), ["--worker", root], { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  const exited = new Promise<string>((r) => worker.once("exit", (code, signal) => r(String(signal ?? code))));
  try {
    const stalled = await new Promise<WorkerMessage>((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`worker never reached mid-turn within ${MIDTURN_TIMEOUT_MS} ms (set LAB06_MIDTURN_TIMEOUT_MS to wait longer)`)), MIDTURN_TIMEOUT_MS);
      worker.on("message", (msg: unknown) => {
        if (!isWorkerMessage(msg)) return;
        clearTimeout(timer);
        res(msg);
      });
      worker.once("exit", () => {
        clearTimeout(timer);
        rej(new Error("worker exited before reaching mid-turn"));
      });
    });
    if (stalled.type === "error") throw new Error(`worker failed: ${stalled.message}`);
    log(`worker pid=${worker.pid} is mid-turn with ${stalled.entries.length} committed entries:`);
    for (const e of stalled.entries) log(`  #${e.id} ${e.kind} · ${e.preview}`);

    // 2. SIGKILL, wait for exit (one writer per habitat.sqlite), tamper with the side effect.
    worker.kill("SIGKILL");
    const how = await exited;
    check("sigkill", how === "SIGKILL", `worker exited via ${how}`);
    await writeFile(join(owned, MARKER), TAMPERED);

    // 3. Reopen the same file, inspect, resume.
    const habitat = await DurableHabitat.open({
      id: "crash-lab",
      workDir: join(root, "habitat"),
      env: "local",
      ownedRepoRoot: owned,
      models: live?.models ?? fauxModels(owned),
      model: live?.ref ?? FAUX_REF,
    });
    try {
      const inspection = await habitat.harness.inspect(CTX);
      log(`reopened ${habitat.sqlitePath}; inspect(): scheduling=${inspection.scheduling}`);
      for (const t of inspection.tasks) log(`  task #${t.record.id} ${t.record.kind} -> ${t.state.kind}`);
      const pending = inspection.tasks.map((t) => t.record.kind); // inspect() lists only unfinished tasks
      check("inspect", pending.some((k) => k.includes("generation")) && !pending.some((k) => k.includes("tool")), `unfinished tasks [${pending.join(", ")}]`);

      const root0 = await habitat.root();
      if (live) await root0.configure({ model: live.ref }, CTX); // the resumed generation asks the live model
      habitat.harness.resume();
      await root0.waitForIdle(CTX);

      const post = (await allEntries(root0)).map(summarize);
      const preIds = new Set(stalled.entries.map((e) => e.id));
      log("entries after resume (✓ pre-crash, + new):");
      for (const e of post) log(`  ${preIds.has(e.id) ? "✓" : "+"} #${e.id} ${e.kind} · ${e.preview}`);

      const preserved = stalled.entries.every((pre) => post.some((p) => p.id === pre.id && p.kind === pre.kind));
      check("preserved", preserved, `${stalled.entries.length} pre-crash entries still present`);
      const lastPre = Math.max(...preIds);
      const answer = post.find((p) => p.id > lastPre && p.role === "assistant" && p.preview !== "assistant: ");
      check("resumed", answer !== undefined, `new answer: ${answer ? oneLine(answer.preview, 60) : "none"}`);
      const toolResults = post.filter((p) => p.role === "toolResult").length;
      const marker = existsSync(join(owned, MARKER)) ? await readFile(join(owned, MARKER), "utf8") : "";
      check("no-rerun", toolResults === 1 && marker === TAMPERED, `write tool results=${toolResults}, marker still holds the post-crash edit=${marker === TAMPERED}`);
    } finally {
      await habitat.close();
    }
  } finally {
    // On any failure path, kill a still-running worker and wait for it to exit so the temp root can be removed.
    if (worker.exitCode === null && worker.signalCode === null) worker.kill("SIGKILL");
    await exited;
  }
  return results;
}

// ── Main ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const workerRoot = flag(args, "--worker");
  if (workerRoot) return runWorker(workerRoot);

  const smoke = args.includes("--smoke");
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab06-"));
  let ok = false;
  try {
    await mkdir(join(root, "owned-app"), { recursive: true });
    let live: { models: MutableModels; ref: ModelRef } | undefined;
    if (args.includes("--live")) {
      const spec = flag(args, "--model");
      if (!spec) throw new Error("--live requires --model <provider:model>");
      const target = await resolvePiModel(parseModelSpecString(spec));
      live = { models: target.models, ref: { provider: target.piModel.provider, modelId: target.piModel.id } };
    }
    const ref = live?.ref ?? FAUX_REF;
    console.log(`Lab 06 root: ${root}\nWorker model: faux (deterministic stall). Resume model: ${ref.provider}:${ref.modelId}`);
    const results = await crashDrill(root, live, !smoke);
    for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
    ok = results.length > 0 && results.every(([, pass]) => pass);
  } catch (err) {
    console.error(`FAIL crash: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  } finally {
    if (args.includes("--keep")) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
