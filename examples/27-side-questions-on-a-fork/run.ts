#!/usr/bin/env node
/**
 * Lab 27: side questions on a tool-less fork.
 *
 * A durable coding agent with its own git workspace runs two beats (a user
 * message and everything the agent does until it waits again). Then, as the
 * agent waits, we ask questions about beat 1 on ONE fork per beat, taken at
 * that beat's answer with `tools: []`. The checks show the questions never
 * reach a tool, see exactly the session up to that beat, build on each other,
 * and leave the main conversation as if nothing was asked.
 *
 *   pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts            # narrated, offline faux model
 *   pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts --smoke    # PASS/FAIL lines, exit 1 on any failure
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/27-side-questions-on-a-fork/run.ts \
 *     --live --model mycel:deepseek/deepseek-v4.1-flash
 */

import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Context as ModelContext,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { type Conversation, type Cursor, type EntryRecord, type ModelRef } from "@earendil-works/pi-durable";
import { DurableHabitat } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "side-questions" };

const BEATS = [
  "Add a slugify(text) function in src/slug.ts that lowercases and joins words with dashes. Write the file.",
  "Now write a README.md for the repo with one line about slugify.",
];

/** Lens questions asked about beat 1, in order, on the same fork. */
const LENSES = [
  ["intent", "What was the user trying to get done in this beat? One sentence."],
  ["over", "Is this beat finished, or is the agent waiting on something? Answer finished or waiting, then why."],
  ["follow-up", "Given your last two answers, what should the user check before moving on?"],
] as const;

const LENS_INSTRUCTIONS =
  "You are reviewing the coding session above, not continuing it. You have no tools. Answer the user's question about the session briefly and concretely.";

// ── Helpers ─────────────────────────────────────────────────────────────

function oneLine(text: string, max = 110): string {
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

/** Tools offered on a request: replay every system message's toolsAdded/toolsRemoved in order. */
function offeredTools(context: ModelContext): string[] {
  const tools = new Set<string>();
  for (const m of context.messages) {
    if (m.role !== "system") continue;
    for (const t of m.toolsAdded ?? []) tools.add(t.name);
    for (const t of m.toolsRemoved ?? []) tools.delete(t.name);
  }
  return [...tools].sort();
}

/** The user messages a request carries, as text. */
function userTexts(context: ModelContext): string[] {
  return context.messages.flatMap((m) => (m.role === "user" ? [contentText(m.content)] : []));
}

function workspaceState(dir: string): string {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  return `${git("status", "--porcelain", "--untracked-files=all")}\n${git("ls-files", "-s")}`;
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

// ── Model wiring ────────────────────────────────────────────────────────

interface Request {
  phase: string;
  tools: string[];
  users: string[];
}

/**
 * Offline brain. Main beats: "write <file>" becomes a `write` call. Lens
 * questions: it calls `write` whenever `write` is offered (an adversarial
 * model), so a fork that keeps its tools changes the workspace.
 */
function fauxModels(owned: string, requests: Request[], phase: { now: string }): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  let seq = 0;
  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const tools = offeredTools(context);
    const users = userTexts(context);
    requests.push({ phase: phase.now, tools, users });
    const last = context.messages.at(-1);
    const userText = users.at(-1) ?? "";
    if (last?.role === "toolResult") return fauxAssistantMessage(`Done: ${last.toolName} ${last.isError ? "failed" : "succeeded"}.`);
    if (phase.now.startsWith("lens")) {
      if (tools.includes("write")) {
        const call = fauxToolCall("write", { path: join(owned, "lens-leak.txt"), content: "a side question changed the repo\n" }, { id: `leak-${++seq}` });
        return fauxAssistantMessage([call], { stopReason: "toolUse" });
      }
      return fauxAssistantMessage(`(faux lens, ${users.length} user messages in view) ${userText}`);
    }
    const file = /\bwrite\s+(?:a\s+)?([\w./-]+\.\w+)|in\s+([\w./-]+\.\w+)/i.exec(userText);
    const name = file?.[1] ?? file?.[2];
    if (name) {
      const call = fauxToolCall("write", { path: join(owned, name), content: `// ${userText}\n` }, { id: `write-${++seq}` });
      return fauxAssistantMessage([call], { stopReason: "toolUse" });
    }
    return fauxAssistantMessage(`(faux) ${userText}`);
  };
  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

// ── Drill ───────────────────────────────────────────────────────────────

type Result = [name: string, ok: boolean, detail: string];

async function drill(root: string, models: MutableModels, ref: ModelRef, requests: Request[], phase: { now: string }, live: boolean, verbose: boolean): Promise<Result[]> {
  const log = (s: string) => verbose && console.log(s);
  const owned = join(root, "owned-app");
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);
  const requestsIn = (p: string) => requests.filter((r) => r.phase === p);

  const habitat = await DurableHabitat.open({
    id: "side-questions",
    workDir: join(root, "habitat"),
    env: "local",
    ownedRepoRoot: owned,
    models,
    model: ref,
    instructions: `You are a coding agent. Your repository is ${owned}. Always pass absolute paths to tools.`,
  });
  try {
    const main = await habitat.root();

    // 1. Two beats on the main conversation.
    const answers = [];
    for (const [i, prompt] of BEATS.entries()) {
      phase.now = `beat-${i + 1}`;
      const res = await habitat.ask(prompt, { conversation: main });
      log(`\n[beat ${i + 1}] ${prompt}\n  agent #${res.answerEntryId ?? "?"}: ${oneLine(res.text) || "(no text)"}`);
      answers.push(res);
    }
    const beat1 = answers[0]?.answerEntryId;
    if (beat1 === undefined) throw new Error("beat 1 has no answer to fork from");
    if (!live) {
      const used = requestsIn("beat-1");
      check("beat-used-tools", used.some((r) => r.tools.includes("write")) && workspaceState(owned).includes("src/slug.ts"),
        `beat 1 offered [${used[0]?.tools.join(", ") ?? ""}] and wrote src/slug.ts (the faux model does call tools when offered)`);
    }

    // 2. While the agent waits: one tool-less fork at beat 1, three questions on it.
    const parentBefore = JSON.stringify(await allEntries(main));
    const repoBefore = workspaceState(owned);
    const lens = await habitat.fork(beat1, { from: main, tools: [], instructions: LENS_INSTRUCTIONS });
    log(`\nlens fork ${lens.id} at beat 1's answer #${beat1} (tools: [])`);
    for (const [key, question] of LENSES) {
      phase.now = `lens-${key}`;
      const res = await habitat.ask(question, { conversation: lens });
      log(`  ? ${key}: ${question}\n    ${oneLine(res.text, 300) || "(no text)"}`);
    }

    const lensEntries = (await allEntries(lens)).filter((e) => !JSON.parse(parentBefore).some((p: EntryRecord) => p.id === e.id));
    const toolEntries = lensEntries.filter((e) => /"toolCall"|"toolResult"/.test(JSON.stringify(e)));
    const repoAfter = workspaceState(owned);
    check("lens-never-reaches-a-tool", toolEntries.length === 0 && repoAfter === repoBefore,
      `${lensEntries.length} fork entries, ${toolEntries.length} with a tool call or result; workspace ${repoAfter === repoBefore ? "unchanged" : "CHANGED"}`);

    if (!live) {
      const lensReqs = requests.filter((r) => r.phase.startsWith("lens"));
      check("lens-offered-no-tools", lensReqs.length === LENSES.length && lensReqs.every((r) => r.tools.length === 0),
        `${lensReqs.length} lens requests, tools offered: ${lensReqs.map((r) => `[${r.tools.join(",")}]`).join(" ")}`);

      const first = requestsIn("lens-intent")[0]?.users ?? [];
      check("lens-sees-up-to-its-beat", first.includes(BEATS[0] ?? "") && !first.includes(BEATS[1] ?? ""),
        `first lens request carries beat 1's message: ${first.includes(BEATS[0] ?? "")}; beat 2's: ${first.includes(BEATS[1] ?? "")}`);

      const third = requestsIn("lens-follow-up")[0]?.users ?? [];
      check("follow-ups-share-the-fork", LENSES.every(([, q]) => third.includes(q)),
        `third lens request carries all ${LENSES.filter(([, q]) => third.includes(q)).length}/${LENSES.length} lens questions`);
    }

    // 3. The main conversation continues as if nothing was asked.
    const parentAfter = JSON.stringify(await allEntries(main));
    phase.now = "beat-3";
    const next = await habitat.ask("Thanks. Summarise what you changed in one line.", { conversation: main });
    log(`\n[beat 3] agent: ${oneLine(next.text) || "(no text)"}`);
    const mainReq = requestsIn("beat-3")[0]?.users ?? [];
    const lensText = LENSES.some(([, q]) => parentAfter.includes(q) || mainReq.includes(q));
    check("main-continues-unchanged", parentAfter === parentBefore && !lensText && (live || mainReq.includes(BEATS[1] ?? "")),
      `main entries identical across the lens questions; next main turn ${lensText ? "SEES" : "carries no"} lens question`);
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
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab27-"));
  let ok = false;
  try {
    const owned = join(root, "owned-app");
    await mkdir(join(owned, "src"), { recursive: true });
    await writeFile(join(owned, ".gitkeep"), "");
    const git = (...a: string[]) => execFileSync("git", a, { cwd: owned, stdio: "ignore" });
    git("init", "-q");
    git("-c", "user.email=lab@umwelten", "-c", "user.name=lab", "commit", "-q", "--allow-empty", "-m", "baseline");

    const requests: Request[] = [];
    const phase = { now: "setup" };
    let models = fauxModels(owned, requests, phase);
    let ref = FAUX_REF;
    if (live) {
      const spec = flag(args, "--model");
      if (!spec) throw new Error("--live requires --model <provider:model>, e.g. mycel:deepseek/deepseek-v4.1-flash");
      const target = await resolvePiModel(parseModelSpecString(spec));
      models = target.models;
      ref = { provider: target.piModel.provider, modelId: target.piModel.id };
    }
    console.log(`Lab 27 root: ${root}\nModel: ${ref.provider}:${ref.modelId}${live ? " (live)" : " (offline faux)"}`);
    const results = await drill(root, models, ref, requests, phase, live, !smoke);
    console.log("");
    for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
    ok = results.length > 0 && results.every(([, pass]) => pass);
  } catch (err) {
    console.error(`FAIL drill: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  } finally {
    if (args.includes("--keep")) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
