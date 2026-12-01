#!/usr/bin/env node
/**
 * Lab 07 — Forks copy nothing.
 *
 * Runs two turns on a SQLite-backed `DurableHabitat` root, forks at the first
 * answer, and runs a different turn on the fork. Checks that the fork sees
 * exactly the parent's entries up to the fork point, that the parent's
 * entries are unchanged record for record, and, reading `habitat.sqlite`,
 * that the fork is one `conversations` row with a parent that stores only its
 * own new entries.
 *
 *   pnpm exec tsx examples/07-durable-forks/run.ts            # narrated run, offline faux model
 *   pnpm exec tsx examples/07-durable-forks/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
 *   pnpm exec tsx examples/07-durable-forks/run.ts --live --model mycel:z-ai/glm-5.3-flash
 */

import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { type Conversation, type Cursor, type EntryRecord, type ModelRef } from "@earendil-works/pi-durable";
import { DurableHabitat } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "fork-lab" };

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

// ── Drill ───────────────────────────────────────────────────────────────

type Result = [name: string, ok: boolean, detail: string];

async function forkDrill(root: string, models: MutableModels, ref: ModelRef, verbose: boolean): Promise<Result[]> {
  const log = (s: string) => verbose && console.log(s);
  const owned = join(root, "owned-app");
  const workDir = join(root, "habitat");
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

  const habitat = await DurableHabitat.open({
    id: "fork-lab",
    workDir,
    env: "local",
    ownedRepoRoot: owned,
    models,
    model: ref,
    instructions: `You are a coding agent. Your repository is ${owned}. Always pass absolute paths to tools.`,
  });
  let forkId: number;
  let rootId: number;
  let branchNew: number;
  try {
    const main = await habitat.root();
    rootId = main.id;
    const ask = async (conv: Conversation, label: string, prompt: string) => {
      const res = await habitat.ask(prompt, { conversation: conv });
      log(`\n[${label}] ${prompt}\n  assistant #${res.answerEntryId ?? "?"}: ${oneLine(res.text) || "(no text)"}`);
      return res;
    };
    const ids = (entries: EntryRecord[]) => entries.map((e) => Number(e.id));

    // 1. Two turns on root, then fork at the first answer, so the parent has entries after the fork point.
    const t1 = await ask(main, "root", "Hello, who are you? Answer in one sentence.");
    await ask(main, "root", `Use the write tool to write notes.txt in ${owned} with one line about this lab.`);
    if (t1.answerEntryId === undefined) throw new Error("no first answer to fork from");
    const forkAt = Number(t1.answerEntryId);
    const parentBefore = await allEntries(main);
    const branch = await habitat.fork(t1.answerEntryId, { from: main });
    forkId = branch.id;

    const inherited = await allEntries(branch);
    const upToFork = ids(parentBefore).filter((id) => id <= forkAt);
    check("inherits-to-fork-point", JSON.stringify(ids(inherited)) === JSON.stringify(upToFork),
      `fork ${branch.id} sees entries [${ids(inherited).join(", ")}]; parent up to #${forkAt}: [${upToFork.join(", ")}]; ${ids(parentBefore).length - upToFork.length} later parent entries left out`);

    // 2. A different turn on the fork; the parent's records stay identical.
    const b = await ask(branch, `fork-${branch.id}`, `Different plan: use the write tool to write plan-b.txt in ${owned} with one line.`);
    branchNew = (await allEntries(branch)).length - inherited.length;
    const parentAfter = await allEntries(main);
    const leaked = parentAfter.some((e) => e.id === b.answerEntryId);
    check(
      "parent-unchanged",
      JSON.stringify(parentAfter) === JSON.stringify(parentBefore) && !leaked && branchNew > 0,
      `parent's ${parentBefore.length} entry records identical before and after; fork added ${branchNew} of its own`,
    );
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
    const results = await forkDrill(root, models, ref, !smoke);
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
