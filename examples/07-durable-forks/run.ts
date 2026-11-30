#!/usr/bin/env node
/**
 * Lab 07 — Durable forks and turn annotation probes.
 *
 * Forks a SQLite-backed `DurableHabitat` conversation at an entry, runs a
 * divergent turn on the fork, and checks that nothing was copied: the parent's
 * entries are unchanged and the fork is one `conversations` row with a parent.
 * Two `TurnAnnotationProbe`s record a value per turn in `ConversationAnnotationsDoc`,
 * which is `fork: "initial"`, so a fork starts with no annotations.
 *
 *   pnpm exec tsx examples/07-durable-forks/run.ts            # narrated run, offline faux model
 *   pnpm exec tsx examples/07-durable-forks/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
 *   pnpm exec tsx examples/07-durable-forks/run.ts --live --model mycel:z-ai/glm-5.3-flash
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import {
  defineExtension,
  hook,
  ToolTask,
  type Conversation,
  type Cursor,
  type EntryRecord,
  type Extension,
  type ModelRef,
} from "@earendil-works/pi-durable";
import { DurableHabitat, type AnnotationRecord, type TurnAnnotationProbe } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "fork-lab" };
const PROBE_IDS = ["summary-tag", "tool-audit"] as const;

// ── Helpers ─────────────────────────────────────────────────────────────

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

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

/** Offline brain: "write <name>" becomes a `write` tool call into owned-app; anything else is echoed. */
function fauxModels(owned: string): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  let seq = 0;
  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const last = context.messages.at(-1);
    const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
    const userText = lastUser?.role === "user" ? contentText(lastUser.content) : "";
    if (last?.role === "toolResult") return fauxAssistantMessage(`Done: ${last.toolName} ${last.isError ? "failed" : "succeeded"}.`);
    const file = /\bwrite\s+([\w.-]+\.\w+)/i.exec(userText)?.[1];
    if (file) {
      const call = fauxToolCall("write", { path: join(owned, file), content: `${userText}\n` }, { id: `write-${++seq}` });
      return fauxAssistantMessage([call], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage(`(faux) You said: ${userText}`);
  };
  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

// ── Probes ──────────────────────────────────────────────────────────────

/**
 * Probes only see the last user and assistant text, so `tool-audit` reads tool
 * calls that this `afterTool` hook queues during the turn.
 */
function createToolAuditHook(audit: string[], root: string): Extension {
  return defineExtension({
    name: "lab.tool-audit",
    hooks: [
      hook(ToolTask, {
        afterTool(call, result) {
          const raw = call.arguments.path;
          const path = typeof raw === "string" ? relative(root, resolve(raw)) : "-";
          audit.push(`${call.name}:${path}:${result.isError ? "ERR" : "OK"}`);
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
        return `user=${lastUserText.length}ch asst=${words.length}w head="${words.slice(0, 4).join(" ")}"`;
      },
    },
    {
      id: "tool-audit",
      evaluate: () => {
        const calls = audit.splice(0, audit.length);
        return calls.length > 0 ? calls.join(", ") : "no tools";
      },
    },
  ];
}

async function annotations(habitat: DurableHabitat, conv: Conversation): Promise<AnnotationRecord[]> {
  const all: AnnotationRecord[] = [];
  for (const id of PROBE_IDS) all.push(...((await habitat.getAnnotations(id, conv.id))?.items ?? []));
  return all;
}

// ── Drill ───────────────────────────────────────────────────────────────

type Result = [name: string, ok: boolean, detail: string];

async function forkDrill(root: string, models: MutableModels, ref: ModelRef, live: boolean, verbose: boolean): Promise<Result[]> {
  const log = (s: string) => verbose && console.log(s);
  const owned = join(root, "owned-app");
  const workDir = join(root, "habitat");
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);
  const audit: string[] = [];

  const habitat = await DurableHabitat.open({
    id: "fork-lab",
    workDir,
    env: "local",
    ownedRepoRoot: owned,
    models,
    model: ref,
    instructions: `You are a coding agent. Your repository is ${owned}. Always pass absolute paths to tools.`,
    fanout: { annotations: createProbes(audit) },
    extensions: [createToolAuditHook(audit, root)],
  });
  let forkId: number;
  let rootId: number;
  let branchNew: number;
  try {
    const main = await habitat.root();
    rootId = main.id;
    const ask = async (conv: Conversation, label: string, prompt: string) => {
      const key = (a: AnnotationRecord) => `${a.probeId}@${a.answerEntryId}@${a.createdAt}`;
      const before = new Set((await annotations(habitat, conv)).map(key));
      const res = await habitat.ask(prompt, { conversation: conv });
      const added = (await annotations(habitat, conv)).filter((a) => !before.has(key(a)));
      log(`\n[${label}] ${prompt}\n  assistant #${res.answerEntryId ?? "?"}: ${oneLine(res.text) || "(no text)"}`);
      for (const a of added) log(`  ✎ ${a.probeId} @#${a.answerEntryId}: ${a.value}`);
      return { ...res, added };
    };

    // 1. Two turns on root; each turn gets one annotation per probe.
    const t1 = await ask(main, "root", "Hello, who are you? Answer in one sentence.");
    const t2 = await ask(main, "root", `Use the write tool to write notes.txt in ${owned} with one line about this lab.`);
    const perTurn = [t1, t2].every((t) => PROBE_IDS.every((p) => t.added.filter((a) => a.probeId === p && a.answerEntryId === t.answerEntryId).length === 1));
    check("probes", perTurn, `each root turn recorded one annotation per probe [${PROBE_IDS.join(", ")}]`);
    const toolLine = t2.added.find((a) => a.probeId === "tool-audit")?.value ?? "";
    check("tool-audit", toolLine.includes("write:owned-app/notes.txt:OK") || (live && toolLine.length > 0), `turn 2 tool-audit = "${toolLine}"`);

    // 2. Fork at the first answer and diverge.
    if (t1.answerEntryId === undefined) throw new Error("no first answer to fork from");
    const parentBefore = await allEntries(main);
    const branch = await habitat.fork(t1.answerEntryId, { from: main });
    forkId = branch.id;
    const inheritedAnn = await annotations(habitat, branch);
    check("fork-docs-empty", inheritedAnn.length === 0, `fork ${branch.id} starts with ${inheritedAnn.length} annotations (fork: "initial")`);
    const inherited = (await allEntries(branch)).length;
    const b = await ask(branch, `fork-${branch.id}`, `Different plan: use the write tool to write plan-b.txt in ${owned} with one line.`);
    const branchEntries = await allEntries(branch);
    branchNew = branchEntries.length - inherited;
    const parentAfter = await allEntries(main);
    const leaked = parentAfter.some((e) => e.id === b.answerEntryId);
    check(
      "parent-unchanged",
      parentAfter.length === parentBefore.length && !leaked && branchNew > 0,
      `parent entries ${parentBefore.length} -> ${parentAfter.length}; fork sees ${inherited} inherited + ${branchNew} new`,
    );
    const forkAnn = await annotations(habitat, branch);
    check("fork-probes", forkAnn.length === PROBE_IDS.length && forkAnn.every((a) => a.answerEntryId === b.answerEntryId), `fork has ${forkAnn.length} annotations, all for its own turn #${b.answerEntryId ?? "?"}`);
    if (!live) check("fork-side-effect", existsSync(join(owned, "plan-b.txt")), "plan-b.txt written by the fork turn");
  } finally {
    await habitat.close();
  }

  // 3. Look at the SQLite file: the fork is one row with a parent, and owns only its new entries.
  const db = new DatabaseSync(join(workDir, "habitat.sqlite"), { readOnly: true });
  try {
    const rows = db.prepare("SELECT id, record FROM conversations").all();
    const forks = rows.filter((r) => typeof r.record === "string" && "parent" in (JSON.parse(r.record) as object));
    const forkRow = rows.find((r) => r.id === forkId);
    const parent = typeof forkRow?.record === "string" ? JSON.stringify((JSON.parse(forkRow.record) as { parent?: unknown }).parent) : "none";
    const owns = db.prepare("SELECT count(*) AS n FROM entries WHERE conversation_id = ?").get(forkId);
    const ownCount = Number(owns?.n);
    log(`\nsqlite conversations rows: ${rows.length}; fork row ${forkId} parent=${parent}; entries rows owned by fork=${ownCount}`);
    check("one-row", forks.length === 1 && forkRow !== undefined && parent.includes(`"conversationId":${rootId}`), `${forks.length} conversations row with a parent: ${parent}`);
    check("zero-copy", ownCount === branchNew, `entries rows stored under the fork = ${ownCount} (only its new entries; nothing copied)`);
  } finally {
    db.close();
  }
  return results;
}

// ── Main ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const smoke = args.includes("--smoke");
  const live = args.includes("--live");
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab07-"));
  let ok = false;
  try {
    const owned = join(root, "owned-app");
    await mkdir(owned, { recursive: true });
    let models = fauxModels(owned);
    let ref = FAUX_REF;
    if (live) {
      const spec = flag(args, "--model");
      if (!spec) throw new Error("--live requires --model <provider:model>");
      const target = await resolvePiModel(parseModelSpecString(spec));
      models = target.models;
      ref = { provider: target.piModel.provider, modelId: target.piModel.id };
    }
    console.log(`Lab 07 root: ${root}\nModel: ${ref.provider}:${ref.modelId}${live ? " (live)" : " (offline faux)"}`);
    const results = await forkDrill(root, models, ref, live, !smoke);
    console.log("");
    for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
    ok = results.length > 0 && results.every(([, pass]) => pass);
  } catch (err) {
    console.error(`FAIL fork: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  } finally {
    if (args.includes("--keep")) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
