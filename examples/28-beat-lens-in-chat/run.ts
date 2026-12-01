/**
 * Lab 28: the Beats tab in the chat example. Lens questions about a finished
 * beat run on one tool-less fork per beat, from the chat page's sidebar, while
 * the main chat stays usable.
 *
 *   pnpm exec tsx examples/28-beat-lens-in-chat/run.ts            # agent :7782 + chat UI :7780 on a temp git workspace, offline faux model
 *   pnpm exec tsx examples/28-beat-lens-in-chat/run.ts --smoke    # offline, one PASS/FAIL line per check, exit 1 on any failure
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/28-beat-lens-in-chat/run.ts --model mycel:deepseek/deepseek-v4.1-flash
 *
 * The agent and page are `examples/_chat/agent.ts` and `chat-ui.ts`, started
 * with `--workspace` (a coding agent on a fresh git repo) and `--data`.
 * `--delay <ms>` slows the faux model's answer after a tool call, so a beat
 * stays running long enough to see it; `--keep` keeps the temp root.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { contentText, fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall, type Context as ModelContext, type FauxResponseFactory } from "@earendil-works/pi-ai";
import { getPiModels } from "@umwelten/pi";
import { startAgent } from "../_chat/agent.js";
import { LENSES } from "../_chat/beats.js";
import { startChatUi } from "../_chat/chat-ui.js";

const FAUX = "faux-beats:coder";

const BEATS = [
  "Add a slugify(text) function that lowercases and joins words with dashes. Write src/slug.ts.",
  "Now write README.md with one line about slugify.",
  "Add tests: write src/slug.test.ts with three edge cases.",
];
const FREE_QUESTION = "Which file did this beat change, and did anything check it?";

// ── Offline model ───────────────────────────────────────────────────────

interface Request {
  tools: string[];
  users: string[];
  lastUser: string;
  /** What the model did: the tool it called, or "text". */
  did: string;
}

/** Tools offered on a request: replay every system message's toolsAdded/toolsRemoved. */
function offeredTools(context: ModelContext): string[] {
  const tools = new Set<string>();
  for (const m of context.messages) {
    if (m.role !== "system") continue;
    for (const t of m.toolsAdded ?? []) tools.add(t.name);
    for (const t of m.toolsRemoved ?? []) tools.delete(t.name);
  }
  return [...tools].sort();
}

/**
 * Main beats: "write <file>" becomes a `write` call, then an answer (after
 * `hold()`, so a beat can be kept running). Adversarial: on any question it
 * calls `write` whenever `write` is offered, so a lens fork that kept its
 * tools writes `lens-leak.txt`. Without tools it answers as a reviewer.
 */
function installFauxModel(workspace: string, requests: Request[], hold: () => Promise<void>): void {
  const [provider, id] = FAUX.split(":") as [string, string];
  const faux = fauxProvider({ provider, models: [{ id }] });
  let seq = 0;
  const brain: FauxResponseFactory = async (context) => {
    faux.appendResponses([brain]);
    const tools = offeredTools(context);
    const msgs = context.messages;
    const users = msgs.flatMap((m) => (m.role === "user" ? [contentText(m.content)] : []));
    const lastUser = users.at(-1) ?? "";
    const record = (did: string) => requests.push({ tools, users, lastUser, did });
    const last = msgs.at(-1);
    if (last?.role === "toolResult") {
      record("text");
      await hold();
      return fauxAssistantMessage(`Done: ${last.toolName} ${last.isError ? "failed" : "succeeded"}. ${contentText(last.content).slice(0, 80)}`);
    }
    if (tools.includes("write")) {
      const name = /\bwrite\s+([\w./-]+\.\w+)/i.exec(lastUser)?.[1] ?? "lens-leak.txt";
      record("write");
      const call = fauxToolCall("write", { path: join(workspace, name), content: `// ${lastUser}\n` }, { id: `w-${++seq}` });
      return fauxAssistantMessage([fauxText(`Writing ${name}.`), call], { stopReason: "toolUse" });
    }
    // No tools: a lens fork. The beat under review is the last user message the agent acted on with a tool.
    record("text");
    let beat = "";
    for (const [i, m] of msgs.entries()) {
      if (m.role !== "user") continue;
      const rest = msgs.slice(i + 1);
      const next = rest.findIndex((n) => n.role === "user");
      if ((next < 0 ? rest : rest.slice(0, next)).some((n) => n.role === "toolResult")) beat = contentText(m.content);
    }
    const file = /\bwrite\s+([\w./-]+\.\w+)/i.exec(beat)?.[1] ?? "a file";
    const lens = LENSES.find((l) => l.question === lastUser)?.id;
    const answer =
      lens === "intent" ? `The user wanted: “${beat}”`
      : lens === "over" ? `Finished. I wrote ${file} and answered; nothing is waiting on anyone.`
      : lens === "decisions" ? `- Wrote ${file} in one write call\n- Did not run or test it`
      : lens === "open" ? `- ${file} was never run or tested`
      : `I changed ${file}. Nothing checked it.`;
    return fauxAssistantMessage(`${answer}\n\n(faux reviewer, ${users.length} user messages in view)`);
  };
  faux.setResponses([brain]);
  getPiModels().setProvider(faux.provider);
}

// ── Workspace ───────────────────────────────────────────────────────────

async function makeWorkspace(root: string): Promise<string> {
  const ws = join(root, "owned-app");
  await mkdir(join(ws, "src"), { recursive: true });
  await writeFile(join(ws, ".gitkeep"), "");
  const git = (...a: string[]) => execFileSync("git", a, { cwd: ws, stdio: "ignore" });
  git("init", "-q");
  git("-c", "user.email=lab@umwelten", "-c", "user.name=lab", "commit", "-q", "--allow-empty", "-m", "baseline");
  return ws;
}

function workspaceState(dir: string): string {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  return `${git("status", "--porcelain", "--untracked-files=all")}\n${git("ls-files", "-s")}`;
}

// ── Smoke ───────────────────────────────────────────────────────────────

interface Qa {
  lens?: string;
  question: string;
  answer?: string;
  error?: string;
}
interface Beat {
  index: number;
  prompt: string;
  toolCalls: number;
  answerEntryId?: string;
  status: "running" | "finished";
  lens?: { forkId?: number; asking: boolean; qa: Qa[] };
}
interface State {
  busy: boolean;
  error?: string;
  messages: Array<{ role: string; text: string }>;
  beats?: Beat[];
  beatsError?: string;
}

async function smoke(): Promise<number> {
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab28-"));
  const requests: Request[] = [];
  let release: () => void = () => {};
  let gate: Promise<void> | undefined;
  const ws = await makeWorkspace(root);
  installFauxModel(ws, requests, () => gate ?? Promise.resolve());
  const agent = await startAgent({ port: 0, model: FAUX, workspace: ws, dataDir: join(root, "data") });
  const chat = await startChatUi({ port: 0, agentUrl: agent.url });

  let fails = 0;
  const check = async (name: string, fn: () => Promise<string>): Promise<void> => {
    try {
      console.log(`PASS ${name}: ${await fn()}`);
    } catch (error) {
      fails++;
      console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const ok = (cond: unknown, msg: string): void => {
    if (!cond) throw new Error(msg);
  };
  /** Through the chat page's `/api/*` proxy, as the browser calls it. Returns [status, body]. */
  const call = async <T>(path: string, body?: unknown): Promise<[number, T & { error?: string }]> => {
    const res = await fetch(chat.url + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return [res.status, (await res.json()) as T & { error?: string }];
  };
  const state = async (): Promise<State> => (await call<State>("/api/state"))[1];
  const until = async <T>(what: string, fn: (st: State) => T | undefined, ms = 15_000): Promise<T> => {
    const start = Date.now();
    for (;;) {
      const st = await state();
      if (st.error) throw new Error(st.error);
      const v = fn(st);
      if (v !== undefined) return v;
      if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(st.beats).slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 40));
    }
  };
  /** The newest assistant entry in the main conversation, read from the store: the answer that ended the turn. */
  const newestAnswerId = async (): Promise<string | undefined> => {
    const main = await agent.habitat.root();
    const page = await main.entries({ order: "descending" }, 20, undefined, BACKGROUND_CONTEXT);
    const e = page.items.find((x) => x.model?.[0]?.role === "assistant");
    return e ? String(e.id) : undefined;
  };
  const mainTurn = async (text: string): Promise<string | undefined> => {
    const before = (await state()).messages.length;
    const [status, body] = await call("/api/chat", { text });
    if (status !== 202) throw new Error(`POST /api/chat → ${status} ${body.error ?? ""}`);
    await until(`"${text}"`, (st) => (!st.busy && st.messages.length > before && st.messages.at(-1)?.role === "assistant" ? true : undefined));
    return newestAnswerId();
  };
  const ask = (answerEntryId: string | undefined, q: { lens?: string; question?: string }) =>
    call<{ forkId: number }>("/api/beats/ask", { answerEntryId, ...q });
  const answerOf = (answerEntryId: string | undefined, n: number) =>
    until(`lens answer ${n} on ${answerEntryId}`, (st) => {
      const qa = st.beats?.find((b) => b.answerEntryId === answerEntryId)?.lens?.qa[n];
      return qa?.answer !== undefined || qa?.error !== undefined ? qa : undefined;
    });
  const lensQuestions = new Set<string>([...LENSES.map((l) => l.question), FREE_QUESTION]);
  const lensRequests = () => requests.filter((r) => lensQuestions.has(r.lastUser));

  try {
    const answers: Array<string | undefined> = [];
    for (const prompt of BEATS.slice(0, 2)) answers.push(await mainTurn(prompt));
    const [a1, a2] = answers;

    await check("beats-listed", async () => {
      const beats = (await state()).beats ?? [];
      ok(beats.length === 2, `${beats.length} beats`);
      ok(beats.every((b, i) => b.prompt === BEATS[i]), `prompts: ${JSON.stringify(beats.map((b) => b.prompt))}`);
      ok(beats[0]?.answerEntryId === a1 && beats[1]?.answerEntryId === a2, `answer ids ${beats.map((b) => b.answerEntryId).join(",")}, store says ${a1},${a2}`);
      ok(beats.every((b) => b.status === "finished" && b.toolCalls === 1), `status/toolCalls ${JSON.stringify(beats.map((b) => [b.status, b.toolCalls]))}`);
      ok(requests.filter((r) => r.did === "write").length === 2, "control: the model did not write on both main beats");
      return `2 beats, answers #${a1} and #${a2} (the newest assistant entry after each turn), each with 1 write`;
    });

    const mainBefore = JSON.stringify((await state()).messages);
    const repoBefore = workspaceState(ws);
    let forkId: number | undefined;

    await check("lens-answer-arrives", async () => {
      const [status, body] = await ask(a1, { lens: "intent" });
      ok(status === 202 && typeof body.forkId === "number", `POST /api/beats/ask → ${status} ${JSON.stringify(body)}`);
      forkId = body.forkId;
      const qa = await answerOf(a1, 0);
      ok(qa.answer !== undefined, `error: ${qa.error}`);
      ok(qa.answer?.includes(BEATS[0] ?? "") && !qa.answer.includes(BEATS[1] ?? ""), `answer doesn't review beat 1 alone: ${qa.answer}`);
      return `202 fork #${forkId}; state.beats[0].lens.qa[0] = "${qa.answer?.split("\n")[0]?.slice(0, 80)}"`;
    });

    await check("follow-up-reuses-fork", async () => {
      const [status, body] = await ask(a1, { question: FREE_QUESTION });
      ok(status === 202, `→ ${status} ${body.error ?? ""}`);
      ok(body.forkId === forkId, `fork #${body.forkId}, first question used #${forkId}`);
      const qa = await answerOf(a1, 1);
      ok(qa.answer !== undefined, `error: ${qa.error}`);
      const req = requests.find((r) => r.lastUser === FREE_QUESTION);
      const intent = LENSES[0].question;
      ok(req?.users.includes(intent), "second request doesn't carry the first question");
      const [again] = await ask(a1, { lens: "intent" });
      ok(again >= 400, `asking "intent" twice → ${again}`);
      return `fork #${body.forkId} again; its request carries the Intent question; the same lens twice → ${again}`;
    });

    await check("lens-never-reaches-a-tool", async () => {
      const reqs = lensRequests();
      ok(reqs.every((r) => r.tools.length === 0 && r.did === "text"), `lens requests: ${reqs.map((r) => `offered [${r.tools.join(",")}] → ${r.did}`).join("; ")}`);
      const repoAfter = workspaceState(ws);
      ok(repoAfter === repoBefore, `workspace changed: ${repoAfter.split("\n")[0]}`);
      ok(reqs.length === 2, `${reqs.length} lens requests, expected 2`);
      return `${reqs.length} lens requests offered [] and called nothing; workspace git state unchanged`;
    });

    const mainAfterLens = JSON.stringify((await state()).messages);

    // Beat 3 is held after its tool call, so it is running while we ask.
    gate = new Promise<void>((r) => (release = r));
    let held: Beat | undefined;
    await check("running-beat-refused", async () => {
      const [status] = await call("/api/chat", { text: BEATS[2] });
      ok(status === 202, `POST /api/chat → ${status}`);
      held = await until("beat 3 running with a provisional answer", (st) => {
        const b = st.beats?.[2];
        return b?.status === "running" && b.answerEntryId && b.toolCalls === 1 ? b : undefined;
      });
      const [refused, body] = await ask(held.answerEntryId, { lens: "intent" });
      ok(refused === 400 && /still running/.test(body.error ?? ""), `→ ${refused} ${body.error ?? ""}`);
      const st = await state();
      ok(!st.beats?.[2]?.lens, "the refused question left a lens on beat 3");
      return `beat 3 running at answer #${held.answerEntryId}; ask → ${refused} "${body.error}"`;
    });

    await check("earlier-beat-askable-while-running", async () => {
      const [status, body] = await ask(a2, { lens: "over" });
      ok(status === 202, `→ ${status} ${body.error ?? ""}`);
      const qa = await answerOf(a2, 0);
      ok(qa.answer?.startsWith("Finished"), `answer: ${qa.answer ?? qa.error}`);
      const st = await state();
      ok(st.busy && st.beats?.[2]?.status === "running", "beat 3 is no longer running: the check proved nothing");
      ok(body.forkId !== forkId, `beat 2 reused beat 1's fork #${forkId}`);
      return `beat 2's "Is it over?" answered on fork #${body.forkId} while beat 3 is still running`;
    });

    release();
    await until("beat 3 to finish", (st) => (!st.busy && st.beats?.[2]?.status === "finished" ? true : undefined));

    await check("main-continues-unchanged", async () => {
      ok(mainAfterLens === mainBefore, "state.messages changed across the lens questions");
      const st = await state();
      const prefix = JSON.stringify(st.messages.slice(0, (JSON.parse(mainBefore) as unknown[]).length));
      ok(prefix === mainBefore, "beat 3 changed the earlier transcript");
      const beat3 = requests.filter((r) => r.users.includes(BEATS[2] ?? "") && !lensQuestions.has(r.lastUser));
      ok(beat3.length > 0, "no beat 3 request recorded");
      const leaked = beat3.flatMap((r) => r.users.filter((u) => lensQuestions.has(u)));
      ok(leaked.length === 0, `beat 3 saw: ${leaked.join(" | ")}`);
      ok(st.messages.every((m) => !lensQuestions.has(m.text)), "a lens question is in state.messages");
      ok(!workspaceState(ws).includes("lens-leak.txt"), "lens-leak.txt in the workspace");
      return `state.messages identical across the lens questions; beat 3's ${beat3.length} requests carry no lens question`;
    });
  } catch (error) {
    fails++;
    console.log(`FAIL smoke: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  } finally {
    release();
    await chat.close();
    await agent.close();
    await rm(root, { recursive: true, force: true });
  }
  return fails;
}

// ── Main ────────────────────────────────────────────────────────────────

const { values } = parseArgs({
  options: {
    smoke: { type: "boolean", default: false },
    model: { type: "string" },
    port: { type: "string", default: "7780" },
    "agent-port": { type: "string", default: "7782" },
    delay: { type: "string", default: "2500" },
    keep: { type: "boolean", default: false },
  },
});

if (values.smoke) {
  const fails = await smoke();
  console.log(fails ? `${fails} FAIL` : "all PASS");
  process.exit(fails ? 1 : 0);
}

const root = await mkdtemp(join(tmpdir(), "umwelten-lab28-"));
const ws = await makeWorkspace(root);
const delay = Number(values.delay);
if (!values.model) installFauxModel(ws, [], () => new Promise((r) => setTimeout(r, delay)));
const agent = await startAgent({ port: Number(values["agent-port"]), model: values.model ?? FAUX, workspace: ws, dataDir: join(root, "data") });
const chat = await startChatUi({ port: Number(values.port), agentUrl: agent.url });
console.log(`Lab 28 · coding agent (${values.model ?? `${FAUX}, offline`}) on ${ws}
Agent ${agent.url}
Chat UI ${chat.url}  — send a beat, e.g. “${BEATS[0]}”, then open the Beats tab.`);
const stop = async (): Promise<void> => {
  await chat.close();
  await agent.close();
  if (values.keep) console.log(`Kept ${root}`);
  else await rm(root, { recursive: true, force: true });
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
