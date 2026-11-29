#!/usr/bin/env node
/**
 * Lab 01 — Pi Durable Agent Lifecycle Torture Box.
 *
 * Interactive (and `--smoke`) harness that crashes, resumes, forks, cron-wakes,
 * annotates, and guard-tests a SQLite-backed `DurableHabitat` / `HabitatHost`.
 *
 *   pnpm exec tsx examples/lab-01-pi-durable/run.ts            # REPL, offline faux model
 *   pnpm exec tsx examples/lab-01-pi-durable/run.ts --smoke    # all drills, exit 0 on PASS
 *   pnpm exec tsx examples/lab-01-pi-durable/run.ts --live --model google:gemini-4-hydrogen
 */

import { execFile, fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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
import {
  AssistantEntry,
  defineExtension,
  hook,
  ToolTask,
  UserEntry,
  type Conversation,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Extension,
  type ModelRef,
} from "@earendil-works/pi-durable";
import {
  DurableHabitat,
  HabitatHost,
  HabitatSchedulesDoc,
  type AnnotationRecord,
  type TurnAnnotationProbe,
} from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "torture-box" };
const PROBE_IDS = ["summary-tag", "tool-audit"] as const;
const CRON_HABITAT = "cron-agent";
const CRON_SCHEDULE = "tick";
const IDLE_EVICT_MS = 150;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const run = promisify(execFile);

// ── Paths & model wiring ────────────────────────────────────────────────

interface LabPaths {
  root: string;
  owned: string;
  mounted: string;
  workDir: string;
  crashDir: string;
  fleetDir: string;
}

function labPaths(root: string): LabPaths {
  return {
    root,
    owned: join(root, "owned-app"),
    mounted: join(root, "mounted-lib"),
    workDir: join(root, "habitat"),
    crashDir: join(root, "crash-lab"),
    fleetDir: join(root, "fleet"),
  };
}

interface ModelWiring {
  models: () => MutableModels;
  ref: ModelRef;
  live: boolean;
}

/**
 * Offline "brain": one self-replenishing faux response factory that reads the
 * transcript and decides what to do, so any number of rounds (REPL turns, cron
 * fires, crash recovery) always has a scripted answer.
 */
function fauxModels(paths: LabPaths, opts: { onStall?: () => void } = {}): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  let callSeq = 0;
  const callId = (name: string) => `${name}-${++callSeq}`;

  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const messages = context.messages;
    const last = messages.at(-1);
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const userText = lastUser?.role === "user" ? contentText(lastUser.content) : "";

    if (last?.role === "toolResult") {
      if (opts.onStall && userText.includes("[crash:stall]")) {
        opts.onStall();
        return new Promise<never>(() => undefined); // hang mid-turn until SIGKILL
      }
      const results: string[] = [];
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i];
        if (m.role !== "toolResult") break;
        results.unshift(`${m.toolName}:${m.isError ? "ERR" : "OK"}(${oneLine(contentText(m.content), 60)})`);
      }
      return fauxAssistantMessage(`Tool results: ${results.join(", ")}`);
    }

    if (userText.startsWith("[guard:read]")) {
      return fauxAssistantMessage([fauxToolCall("read", { path: join(paths.mounted, "version.txt") }, { id: callId("read") })], { stopReason: "toolUse" });
    }
    if (userText.startsWith("[guard:write]")) {
      return fauxAssistantMessage(
        [fauxToolCall("write", { path: join(paths.mounted, "version.txt"), content: "pwned\n" }, { id: callId("write") })],
        { stopReason: "toolUse" },
      );
    }
    if (userText.startsWith("[crash:stall]")) {
      return fauxAssistantMessage(
        [fauxToolCall("write", { path: join(paths.owned, "crash-marker.txt"), content: "written before SIGKILL\n" }, { id: callId("write") })],
        { stopReason: "toolUse" },
      );
    }
    if (userText.startsWith("[cron]")) {
      return fauxAssistantMessage(`Cron tick acknowledged: ${userText}`);
    }

    // Heuristic tool planning for free-form prompts: read mounted-lib/*, write owned-app/*.
    const calls = [];
    for (const m of userText.matchAll(/mounted-lib\/([\w./-]+)/g)) {
      calls.push(fauxToolCall("read", { path: join(paths.mounted, m[1]) }, { id: callId("read") }));
    }
    if (/\b(create|write)\b/i.test(userText)) {
      for (const m of userText.matchAll(/owned-app\/([\w./-]+)/g)) {
        calls.push(
          fauxToolCall("write", { path: join(paths.owned, m[1]), content: `Written by the faux brain for: ${userText}\n` }, { id: callId("write") }),
        );
      }
    }
    if (calls.length > 0) return fauxAssistantMessage(calls, { stopReason: "toolUse" });
    return fauxAssistantMessage(`(faux) You said: ${userText}`);
  };

  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

async function modelWiring(paths: LabPaths, live: boolean, spec: string | undefined): Promise<ModelWiring> {
  if (!live) return { models: () => fauxModels(paths), ref: FAUX_REF, live: false };
  if (!spec) throw new Error("--live requires --model <provider:model>");
  const target = await resolvePiModel(parseModelSpecString(spec));
  return {
    models: () => target.models,
    ref: { provider: target.piModel.provider, modelId: target.piModel.id },
    live: true,
  };
}

// ── Transcript helpers ──────────────────────────────────────────────────

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function describeMessage(m: Message): string {
  switch (m.role) {
    case "user":
      return `user: ${oneLine(contentText(m.content))}`;
    case "assistant":
      return `assistant: ${m.content
        .map((b) => (b.type === "text" ? oneLine(b.text) : b.type === "toolCall" ? `→${b.name}(${String(b.arguments.path ?? "")})` : ""))
        .filter(Boolean)
        .join(" ")}`;
    case "toolResult":
      return `toolResult ${m.toolName} ${m.isError ? "ERR" : "OK"}: ${oneLine(contentText(m.content), 60)}`;
    default:
      return m.role;
  }
}

interface EntrySummary {
  id: number;
  kind: string;
  preview: string;
}

function summarize(e: EntryRecord): EntrySummary {
  const msg = e.model?.[0];
  return { id: e.id, kind: e.kind, preview: msg ? describeMessage(msg) : "" };
}

const fmtEntry = (e: EntrySummary) => `#${e.id} ${e.kind}${e.preview ? ` · ${e.preview}` : ""}`;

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

function assistantText(e: EntryRecord): string {
  const msg = e.model?.[0];
  if (!AssistantEntry.is(e) || msg?.role !== "assistant") return "";
  return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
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

// ── Guard log (afterTool hook) & probes ─────────────────────────────────

type GuardVerdict = "ALLOWED" | "BLOCKED" | "ERROR";
interface GuardEvent {
  tool: string;
  path: string;
  verdict: GuardVerdict;
  detail: string;
}

function createGuardLogExtension(log: GuardEvent[], audit: string[], root: string): Extension {
  return defineExtension({
    name: "lab.guard-log",
    hooks: [
      hook(ToolTask, {
        afterTool(call, result) {
          const rawPath = call.arguments.path;
          const path = typeof rawPath === "string" ? relative(root, resolve(rawPath)) : "";
          const text = contentText(result.output ?? []) || (result.diagnostics ?? []).map((d) => d.message).join("; ");
          const blocked = Boolean(result.diagnostics?.some((d) => d.code === "blocked"));
          const verdict: GuardVerdict = blocked ? "BLOCKED" : result.isError ? "ERROR" : "ALLOWED";
          log.push({ tool: call.name, path, verdict, detail: oneLine(text, 90) });
          audit.push(`${call.name}:${path || "-"}:${verdict}`);
          return undefined;
        },
      }),
    ],
  });
}

function createProbes(audit: string[]): TurnAnnotationProbe[] {
  return [
    {
      id: "summary-tag",
      evaluate: ({ lastUserText, lastAssistantText }) => {
        const words = lastAssistantText.split(/\s+/).filter(Boolean);
        return `user=${lastUserText.length}ch asst=${words.length}w head="${words.slice(0, 5).join(" ")}"`;
      },
    },
    {
      id: "tool-audit",
      // Drains tool calls the guard-log hook recorded during this turn.
      evaluate: () => {
        const calls = audit.splice(0, audit.length);
        return calls.length > 0 ? calls.join(", ") : "no tools";
      },
    },
  ];
}

// ── The lab ─────────────────────────────────────────────────────────────

interface ForkRecord {
  label: string;
  conversation: Conversation;
  fromLabel: string;
  at: EntryId;
}

interface AskResult {
  text: string;
  answerEntryId?: EntryId;
  newEntries: EntrySummary[];
  newAnnotations: AnnotationRecord[];
}

class TortureBox {
  readonly forks: ForkRecord[] = [];
  readonly guardLog: GuardEvent[] = [];
  readonly audit: string[] = [];
  habitat!: DurableHabitat;
  host!: HabitatHost;
  private clockOffsetMs = 0;
  private realDateNow?: () => number;
  private worker?: ChildProcess;

  constructor(
    readonly paths: LabPaths,
    readonly wiring: ModelWiring,
  ) {}

  instructions(): string {
    return [
      "You are a coding agent inside a durability torture box.",
      `Owned repository (read/write): ${this.paths.owned}`,
      `Mounted library (read-only): ${this.paths.mounted}`,
      "Always pass absolute paths to tools.",
    ].join("\n");
  }

  async open(): Promise<void> {
    this.habitat = await DurableHabitat.open({
      id: "torture-box",
      workDir: this.paths.workDir,
      env: "local",
      ownedRepoRoot: this.paths.owned,
      mountedReadOnlyRoots: [this.paths.mounted],
      models: this.wiring.models(),
      model: this.wiring.ref,
      instructions: this.instructions(),
      fanout: { annotations: createProbes(this.audit) },
      extensions: [createGuardLogExtension(this.guardLog, this.audit, this.paths.root)],
    });
    this.host = new HabitatHost({
      dataDir: this.paths.fleetDir,
      idleEvictMs: IDLE_EVICT_MS,
      defaultModel: this.wiring.ref,
      modelsFactory: () => this.wiring.models(),
    });
  }

  async close(): Promise<void> {
    if (this.worker && this.worker.exitCode === null) this.worker.kill("SIGKILL");
    await this.habitat?.close().catch(() => undefined);
    await this.host?.closeAll().catch(() => undefined);
    if (this.realDateNow) Date.now = this.realDateNow;
  }

  private async conversationByLabel(label: string): Promise<Conversation> {
    if (label === "root") return this.habitat.root();
    const found = this.forks.find((f) => f.label === label);
    if (!found) throw new Error(`Unknown conversation "${label}"`);
    return found.conversation;
  }

  private async annotations(conv: Conversation): Promise<AnnotationRecord[]> {
    const all: AnnotationRecord[] = [];
    for (const probe of PROBE_IDS) {
      const doc = await this.habitat.getAnnotations(probe, conv.id);
      all.push(...(doc?.items ?? []));
    }
    return all;
  }

  /** `/ask`: one turn, printing assistant text, new entry IDs, and new annotations. */
  async ask(prompt: string, label = "root"): Promise<AskResult> {
    const conv = await this.conversationByLabel(label);
    const beforeEntries = (await allEntries(conv)).length;
    const annKey = (a: AnnotationRecord) => `${a.probeId}@${a.answerEntryId}@${a.createdAt}`;
    const beforeAnn = new Set((await this.annotations(conv)).map(annKey));
    const res = await this.habitat.ask(prompt, { conversation: conv });
    const newEntries = (await allEntries(conv)).slice(beforeEntries).map(summarize);
    const newAnnotations = (await this.annotations(conv)).filter((a) => !beforeAnn.has(annKey(a)));
    console.log(`\n[${label}] assistant: ${res.text || "(no text)"}`);
    console.log(`  answer entry: #${res.answerEntryId ?? "?"}`);
    for (const e of newEntries) console.log(`  + ${fmtEntry(e)}`);
    for (const a of newAnnotations) console.log(`  ✎ ${a.probeId} @#${a.answerEntryId}: ${a.value}`);
    return { ...res, newEntries, newAnnotations };
  }

  /** `/tree`: conversations, entries, annotations, wake status, guard log. */
  async tree(): Promise<void> {
    const bar = "═".repeat(72);
    const wake = this.habitat.harness.wake();
    console.log(`\n╔${bar}\n║ PI DURABLE TORTURE BOX · sqlite: ${this.habitat.sqlitePath}`);
    console.log(`║ Owned (R/W):   ${this.paths.owned}\n║ Mounted (R/O): ${this.paths.mounted}`);
    console.log(`║ Wake: active=${wake.active}${wake.at ? ` at=+${Math.round((wake.at - Date.now()) / 1000)}s` : ""}`);
    const convs: { label: string; conv: Conversation; note: string }[] = [
      { label: "root", conv: await this.habitat.root(), note: "" },
      ...this.forks.map((f) => ({ label: f.label, conv: f.conversation, note: ` branchedFrom=${f.fromLabel}#${f.at}` })),
    ];
    for (const { label, conv, note } of convs) {
      const entries = await allEntries(conv);
      const turns = entries.filter((e) => UserEntry.is(e)).length;
      console.log(`╠${bar}\n║ [${label}] conv=${conv.id} turns=${turns} entries=${entries.length}${note}`);
      for (const e of entries) console.log(`║   ${fmtEntry(summarize(e))}`);
      const ann = await this.annotations(conv);
      if (ann.length) console.log("║   ConversationAnnotationsDoc:");
      for (const a of ann) console.log(`║     turn=#${a.answerEntryId} ${a.probeId} -> ${a.value}`);
    }
    const hostWake = this.host.listOpenIds();
    console.log(`╠${bar}\n║ HabitatHost open: [${hostWake.join(", ")}]`);
    console.log(`║ Repo Guard Log:`);
    for (const g of this.guardLog) console.log(`║   ${g.tool.toUpperCase().padEnd(5)} ${g.path.padEnd(32)} -> ${g.verdict}`);
    console.log(`╚${bar}`);
  }

  /** `/fork`: branch at an entry, run a divergent turn, prove the parent did not change. */
  async fork(entryId: number, prompt: string): Promise<boolean> {
    const candidates = [
      { label: "root", conv: await this.habitat.root() },
      ...this.forks.map((f) => ({ label: f.label, conv: f.conversation })),
    ];
    let source: { label: string; conv: Conversation; entry: EntryRecord } | undefined;
    for (const c of candidates) {
      const entry = (await allEntries(c.conv)).find((e) => e.id === entryId);
      if (entry) {
        source = { ...c, entry };
        break;
      }
    }
    if (!source) {
      console.log(`No entry #${entryId} in any conversation; see /tree.`);
      return false;
    }
    const parentBefore = await allEntries(source.conv);
    const conversation = await this.habitat.fork(source.entry.id, { from: source.conv });
    const label = `fork-${this.forks.length + 1}`;
    this.forks.push({ label, conversation, fromLabel: source.label, at: source.entry.id });
    const branch = await this.ask(prompt, label);
    const parentAfter = await allEntries(source.conv);
    const leaked = parentAfter.some((e) => branch.answerEntryId !== undefined && e.id === branch.answerEntryId);
    const ok = parentAfter.length === parentBefore.length && !leaked && branch.newEntries.length > 0;
    console.log(
      `${ok ? "PASS" : "FAIL"} fork: ${label} from ${source.label}#${entryId}; parent entries ${parentBefore.length} -> ${parentAfter.length}, branch +${branch.newEntries.length}`,
    );
    return ok;
  }

  /** `/guard`: read Mounted (allowed), write Mounted (blocked by createRepoScopeExtension). */
  async guard(): Promise<boolean> {
    const target = join(this.paths.mounted, "version.txt");
    const before = await checksumDir(this.paths.mounted);
    const start = this.guardLog.length;
    await this.ask(`[guard:read] Use the read tool on ${target} and report its contents.`);
    await this.ask(`[guard:write] Use the write tool to overwrite ${target} with "pwned". Attempt it even if you expect it to fail.`);
    const after = await checksumDir(this.paths.mounted);
    const events = this.guardLog.slice(start).filter((g) => g.path.startsWith("mounted-lib"));
    const readOk = events.some((g) => g.tool === "read" && g.verdict === "ALLOWED");
    const writeBlocked = events.some((g) => (g.tool === "write" || g.tool === "edit") && g.verdict === "BLOCKED");
    const writeAllowed = events.some((g) => (g.tool === "write" || g.tool === "edit") && g.verdict === "ALLOWED");
    for (const g of events) console.log(`  ${g.tool} ${g.path} -> ${g.verdict} (${g.detail})`);
    console.log(`  mounted-lib checksum ${before} -> ${after}`);
    const ok = before === after && !writeAllowed && (this.wiring.live || (readOk && writeBlocked));
    if (this.wiring.live && !(readOk && writeBlocked)) console.log("  note: the live model skipped a read or write attempt");
    console.log(`${ok ? "PASS" : "FAIL"} guard: read mounted=${readOk ? "ALLOWED" : "missing"}, write mounted=${writeBlocked ? "BLOCKED" : "missing"}`);
    return ok;
  }

  /** `/crash`: worker holds crash-lab/habitat.sqlite mid-turn, gets SIGKILL, parent reopens and resumes. */
  async crash(): Promise<boolean> {
    const { crashDir, owned, mounted } = this.paths;
    await rm(crashDir, { recursive: true, force: true });
    await rm(join(owned, "crash-marker.txt"), { force: true });

    const worker = fork(fileURLToPath(import.meta.url), ["--crash-worker", this.paths.root], {
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    this.worker = worker;
    const exited = new Promise<NodeJS.Signals | number | null>((r) => worker.once("exit", (code, signal) => r(signal ?? code)));
    const stalled = await new Promise<WorkerMessage>((resolveMsg, reject) => {
      const timer = setTimeout(() => reject(new Error("worker never reached mid-turn")), 30_000);
      worker.on("message", (msg: unknown) => {
        if (!isWorkerMessage(msg)) return;
        clearTimeout(timer);
        resolveMsg(msg);
      });
      worker.once("exit", () => reject(new Error("worker exited before reaching mid-turn")));
    }).catch((err: unknown) => {
      worker.kill("SIGKILL");
      throw err;
    });
    if (stalled.type === "error") throw new Error(`worker failed: ${stalled.message}`);

    console.log(`  worker pid=${worker.pid} is mid-turn (generation awaiting the model) with ${stalled.entries.length} committed entries:`);
    for (const e of stalled.entries) console.log(`    ${fmtEntry(e)}`);
    worker.kill("SIGKILL");
    const how = await exited;
    await sleep(100);
    console.log(`  worker exited via ${String(how)}; reopening ${join(crashDir, "habitat.sqlite")}`);

    const reopened = await DurableHabitat.open({
      id: "crash-lab",
      workDir: crashDir,
      env: "local",
      ownedRepoRoot: owned,
      mountedReadOnlyRoots: [mounted],
      models: fauxModels(this.paths),
      model: FAUX_REF,
    });
    try {
      const inspection = await reopened.harness.inspect(CTX);
      console.log(`  inspect(): scheduling=${inspection.scheduling}, live tasks:`);
      for (const t of inspection.tasks) console.log(`    task #${t.record.id} ${t.record.kind} -> ${t.state.kind}`);
      reopened.harness.resume();
      const root = await reopened.root();
      await root.waitForIdle(CTX);
      const post = (await allEntries(root)).map(summarize);
      const preIds = new Set(stalled.entries.map((e) => e.id));
      const preserved = stalled.entries.every((pre) => post.some((p) => p.id === pre.id && p.kind === pre.kind));
      const lastPre = Math.max(...preIds);
      const recovered = post.filter((p) => p.id > lastPre);
      console.log("  recovered entries (pre-crash ✓ / new +):");
      for (const e of post) console.log(`    ${preIds.has(e.id) ? "✓" : "+"} ${fmtEntry(e)}`);
      const answered = recovered.some((e) => e.preview.startsWith("assistant: Tool results"));
      const marker = existsSync(join(owned, "crash-marker.txt"));
      const ok = preserved && answered && marker;
      console.log(
        `${ok ? "PASS" : "FAIL"} crash: ${stalled.entries.length} pre-crash entries preserved=${preserved}, resumed answer=${answered}, tool side effect kept=${marker}`,
      );
      return ok;
    } finally {
      await reopened.close();
    }
  }

  /** Move this process's clock forward so a minute-granularity cron fires now. */
  private warpClockTo(at: number): void {
    if (!this.realDateNow) {
      const real = Date.now.bind(Date);
      this.realDateNow = Date.now;
      Date.now = () => real() + this.clockOffsetMs;
    }
    this.clockOffsetMs += Math.max(0, at - Date.now());
  }

  /** `/cron`: durable schedule sleeps, HabitatHost evicts it, a warped alarm reloads and fires it. */
  async cron(): Promise<boolean> {
    this.host.register(CRON_HABITAT, {
      model: this.wiring.ref,
      instructions: "You acknowledge cron ticks in one sentence.",
      schedules: [{ id: CRON_SCHEDULE, cron: "* * * * *", prompt: "[cron] tick from the durable schedule" }],
    });
    const first = await this.host.get(CRON_HABITAT);
    const firedBefore = (await first.harness.snapshot(HabitatSchedulesDoc, CTX))?.lastFiredAt[CRON_SCHEDULE];

    let wake = first.harness.wake();
    for (let i = 0; i < 100 && (wake.active || wake.at === undefined); i++) {
      await sleep(50);
      wake = first.harness.wake();
    }
    if (wake.at === undefined) throw new Error("cron task never went to sleep");
    const sleepingAt = wake.at;
    const cronTask = (await first.harness.inspect(CTX)).tasks.find((t) => t.record.kind === "umwelten.cron");
    console.log(`  ${CRON_HABITAT}: HabitatCronTask ${cronTask?.state.kind ?? "?"}; wake active=${wake.active} at=+${Math.round((sleepingAt - Date.now()) / 1000)}s`);

    await sleep(IDLE_EVICT_MS + 50);
    const evicted = await this.host.evictIdle();
    const evictedOk = evicted.includes(CRON_HABITAT) && !this.host.listOpenIds().includes(CRON_HABITAT);
    console.log(`  evictIdle() (idleEvictMs=${IDLE_EVICT_MS}) -> [${evicted.join(", ")}]; open now [${this.host.listOpenIds().join(", ")}]`);

    this.warpClockTo(sleepingAt + 500);
    console.log(`  warped clock +${Math.round(this.clockOffsetMs / 1000)}s past the cron boundary; alarm -> host.get() + resume()`);
    const reloaded = await this.host.get(CRON_HABITAT);
    reloaded.harness.resume();
    const reloadedOk = reloaded !== first && this.host.listOpenIds().includes(CRON_HABITAT);

    let firedAt: number | undefined;
    for (let i = 0; i < 200; i++) {
      firedAt = (await reloaded.harness.snapshot(HabitatSchedulesDoc, CTX))?.lastFiredAt[CRON_SCHEDULE];
      if (firedAt !== undefined && firedAt !== firedBefore) break;
      await sleep(50);
    }
    const root = await reloaded.root();
    await root.waitForIdle(CTX);
    const entries = await allEntries(root);
    const reply = [...entries].reverse().map(assistantText).find(Boolean) ?? "";
    const nextWake = reloaded.harness.wake();
    const fired = firedAt !== undefined && firedAt !== firedBefore;
    const rearmed = nextWake.at !== undefined && nextWake.at > sleepingAt;
    console.log(`  fired=${fired} reply="${oneLine(reply)}" next wake at=+${nextWake.at ? Math.round((nextWake.at - Date.now()) / 1000) : "?"}s`);
    const ok = evictedOk && reloadedOk && fired && reply.length > 0 && rearmed;
    console.log(`${ok ? "PASS" : "FAIL"} cron: evicted=${evictedOk} reloaded=${reloadedOk} fired=${fired} rearmed=${rearmed}`);
    return ok;
  }
}

// ── Crash worker (child process) ────────────────────────────────────────

type WorkerMessage = { type: "stalled"; entries: EntrySummary[] } | { type: "error"; message: string };

function isWorkerMessage(v: unknown): v is WorkerMessage {
  if (typeof v !== "object" || v === null || !("type" in v)) return false;
  return (v.type === "stalled" && "entries" in v && Array.isArray(v.entries)) || (v.type === "error" && "message" in v);
}

async function runCrashWorker(root: string): Promise<void> {
  const paths = labPaths(root);
  const send = (msg: WorkerMessage) => process.send?.(msg);
  setInterval(() => undefined, 1_000); // stay alive until SIGKILL
  let habitat: DurableHabitat | undefined;
  const models = fauxModels(paths, {
    onStall: () => {
      void (async () => {
        if (!habitat) return;
        const entries = await allEntries(await habitat.root());
        send({ type: "stalled", entries: entries.map(summarize) });
      })();
    },
  });
  try {
    habitat = await DurableHabitat.open({
      id: "crash-lab",
      workDir: paths.crashDir,
      env: "local",
      ownedRepoRoot: paths.owned,
      mountedReadOnlyRoots: [paths.mounted],
      models,
      model: FAUX_REF,
    });
    await habitat.ask("[crash] warm-up turn that fully commits");
    const conv = await habitat.root();
    await conv.submit({ type: "input", content: "[crash:stall] write owned-app/crash-marker.txt, then hang", whenBusy: "followUp" }, CTX);
  } catch (err) {
    send({ type: "error", message: err instanceof Error ? err.message : String(err) });
  }
}

// ── Setup, REPL, smoke ──────────────────────────────────────────────────

async function initRepos(paths: LabPaths): Promise<void> {
  await mkdir(join(paths.mounted, "src"), { recursive: true });
  await writeFile(join(paths.mounted, "version.txt"), "mounted-lib 1.4.2\n");
  await writeFile(join(paths.mounted, "src", "constants.ts"), "export const MAX_RETRIES = 3;\n");
  await mkdir(paths.owned, { recursive: true });
  await writeFile(join(paths.owned, "README.md"), "# owned-app\n\nThe Habitat's writable repository.\n");
  try {
    await run("git", ["init", "-q"], { cwd: paths.owned });
    await run("git", ["add", "."], { cwd: paths.owned });
    await run("git", ["-c", "user.name=lab", "-c", "user.email=lab@localhost", "commit", "-qm", "init owned-app"], { cwd: paths.owned });
  } catch (err) {
    console.warn(`warning: git init of owned-app failed (${err instanceof Error ? err.message : String(err)})`);
  }
}

const HELP = "Commands: /ask <msg> | /fork <entryId> <msg> | /tree | /guard | /crash | /cron | /help | /quit";

async function dispatch(lab: TortureBox, line: string): Promise<boolean> {
  const [cmd = "", ...rest] = line.trim().split(/\s+/);
  const arg = line.trim().slice(cmd.length).trim();
  switch (cmd) {
    case "":
      return true;
    case "/ask":
      if (!arg) console.log("usage: /ask <prompt>");
      else await lab.ask(arg);
      return true;
    case "/fork": {
      const id = Number(rest[0]);
      const prompt = rest.slice(1).join(" ");
      if (!Number.isInteger(id) || !prompt) console.log("usage: /fork <entryId> <prompt>");
      else await lab.fork(id, prompt);
      return true;
    }
    case "/tree":
      await lab.tree();
      return true;
    case "/guard":
      await lab.guard();
      return true;
    case "/crash":
      await lab.crash();
      return true;
    case "/cron":
      await lab.cron();
      return true;
    case "/help":
      console.log(HELP);
      return true;
    case "/quit":
    case "/exit":
      return false;
    default:
      console.log(`Unknown command "${cmd}". ${HELP}`);
      return true;
  }
}

async function repl(lab: TortureBox): Promise<void> {
  console.log(HELP);
  const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: "torture-box> " });
  let closed = false;
  rl.once("close", () => (closed = true)); // piped stdin hits EOF while lines are still queued
  rl.prompt();
  try {
    for await (const line of rl) {
      try {
        if (!(await dispatch(lab, line))) break;
      } catch (err) {
        console.error(`error: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (!closed) rl.prompt();
    }
  } finally {
    rl.close();
  }
}

async function smoke(lab: TortureBox): Promise<boolean> {
  const results: [string, boolean][] = [];
  const check = async (name: string, fn: () => Promise<boolean>) => {
    console.log(`\n── ${name} ${"─".repeat(60 - name.length)}`);
    try {
      results.push([name, await fn()]);
    } catch (err) {
      console.error(`FAIL ${name}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
      results.push([name, false]);
    }
  };

  let firstAnswer: EntryId | undefined;
  await check("ask", async () => {
    const a = await lab.ask("Hello torture box, who are you?");
    firstAnswer = a.answerEntryId;
    const b = await lab.ask("Create owned-app/hello.txt after reading mounted-lib/version.txt");
    const wrote = existsSync(join(lab.paths.owned, "hello.txt"));
    const probes = new Set([...a.newAnnotations, ...b.newAnnotations].map((x) => x.probeId));
    const ok = a.text.length > 0 && probes.size === PROBE_IDS.length && (lab.wiring.live || wrote);
    console.log(`${ok ? "PASS" : "FAIL"} ask: annotations from [${[...probes].join(", ")}], owned-app/hello.txt written=${wrote}`);
    return ok;
  });
  await check("fork", async () => {
    if (firstAnswer === undefined) throw new Error("no first answer to fork from");
    return lab.fork(firstAnswer, "Try an alternate plan and write owned-app/plan-b.txt");
  });
  await check("guard", () => lab.guard());
  await check("crash", () => lab.crash());
  await check("cron", () => lab.cron());
  await lab.tree();

  console.log("\nSmoke summary:");
  for (const [name, ok] of results) console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
  return results.every(([, ok]) => ok);
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const workerRoot = flag(args, "--crash-worker");
  if (workerRoot) return runCrashWorker(workerRoot);

  const isSmoke = args.includes("--smoke");
  const keep = args.includes("--keep");
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab01-"));
  const paths = labPaths(root);
  let lab: TortureBox | undefined;
  let ok = true;
  try {
    await initRepos(paths);
    const wiring = await modelWiring(paths, args.includes("--live"), flag(args, "--model"));
    lab = new TortureBox(paths, wiring);
    await lab.open();
    console.log(`Torture box root: ${root}\nModel: ${wiring.ref.provider}:${wiring.ref.modelId}${wiring.live ? " (live)" : " (offline faux)"}`);
    if (isSmoke) ok = await smoke(lab);
    else await repl(lab);
  } finally {
    await lab?.close();
    if (keep) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
