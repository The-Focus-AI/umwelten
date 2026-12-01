/**
 * Lab 13: a plain tool's result splits two ways, a short summary for the
 * model and a `ui://` view for the user, behind the existing chat client.
 *
 *   pnpm exec tsx examples/13-ui-views-from-tools/run.ts                 # agent :7704 + chat UI :7740, offline demo model
 *   pnpm exec tsx examples/13-ui-views-from-tools/run.ts --smoke         # offline, PASS/FAIL per check, exits 0/1
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/13-ui-views-from-tools/run.ts --model mycel:z-ai/glm-5.3-flash [--smoke]
 *
 * The chat client is `examples/_chat/chat-ui.ts`, unchanged: it serves
 * a page and forwards `/api/*` to whichever agent it is pointed at.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { startChatUi } from "../_chat/chat-ui.js";
import { startAgent, type RunningAgent, type TranscriptMessage } from "./agent.js";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const tokens = (s: string): number => Math.ceil(s.length / 4);

async function ask(agent: RunningAgent, text: string, timeoutMs: number): Promise<TranscriptMessage[]> {
  const before = (await agent.transcript()).length;
  const res = await fetch(`${agent.url}/api/chat`, { method: "POST", body: JSON.stringify({ text }) });
  if (res.status !== 202) throw new Error(`POST /api/chat → ${res.status}: ${await res.text()}`);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const st = (await (await fetch(`${agent.url}/api/state`)).json()) as { busy: boolean; error?: string; messages: TranscriptMessage[] };
    if (st.error) throw new Error(st.error);
    if (!st.busy && st.messages.length > before && st.messages.at(-1)?.role === "assistant") return st.messages.slice(before);
    if (Date.now() > deadline) throw new Error(`No answer to "${text}" within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 150));
  }
}

function uiOf(turn: TranscriptMessage[]): { uri: string; mimeType: string; html: string } | undefined {
  const r = turn.find((m) => m.role === "tool")?.ui?.[0];
  if (!r || typeof r.uri !== "string") return undefined;
  return { uri: r.uri, mimeType: String(r.mimeType), html: typeof r.text === "string" ? r.text : "" };
}

function defaultViewOf(html: string): string | undefined {
  return html.match(/"defaultView":"(\w+)"/)?.[1];
}

function printTurn(question: string, turn: TranscriptMessage[]): void {
  console.log(`\n  you:    ${question}`);
  for (const m of turn) {
    if (m.role === "assistant" && m.calls?.length) console.log(`  tool:   ${m.calls.map((c) => `${c.name}(${JSON.stringify(c.arguments)})`).join(", ")}`);
    if (m.role === "tool") {
      const ui = m.ui?.[0];
      console.log(`  model sees (${tokens(m.text)} tokens): ${m.text.replace(/\n/g, " ⏎ ")}`);
      if (ui) console.log(`  user sees:  ${String(ui.uri)} · ${String(ui.mimeType)} · ${tokens(String(ui.text ?? ""))} tokens of HTML · opens on ${defaultViewOf(String(ui.text ?? ""))}`);
    }
    if (m.role === "assistant" && m.text) console.log(`  agent:  ${m.text.replace(/\s+/g, " ")}`);
  }
}

async function smoke(model: string | undefined): Promise<Check[]> {
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail = ""): void => void checks.push({ name, ok, detail });
  const live = Boolean(model);
  const timeout = live ? 90_000 : 10_000;
  const workDir = await mkdtemp(join(tmpdir(), "umwelten-lab13-"));
  let agent: RunningAgent | undefined;
  try {
    agent = await startAgent({ port: 0, model, workDir });
    console.log(`Lab 13 · ontology agent ${agent.modelLabel} at ${agent.url}`);

    const questions: Array<{ q: string; mustSay: string }> = [
      { q: "Which invoices count as Overdue A/R?", mustSay: "6,450" },
      { q: "Who owes us the most?", mustSay: "Northwind" },
      { q: "Why isn't INV-1051 overdue?", mustSay: "6410" },
    ];
    let splits = 0;
    for (const { q, mustSay } of questions) {
      const turn = await ask(agent, q, timeout);
      printTurn(q, turn);
      const tool = turn.find((m) => m.role === "tool");
      const ui = uiOf(turn);
      const answer = turn.filter((m) => m.role === "assistant").map((m) => m.text).join(" ");
      const userGetsView = tool?.toolName === "query_ontology" && !tool.isError && ui !== undefined &&
        ui.uri.startsWith("ui://ontology/") && ui.mimeType.startsWith("text/html") && ui.html.length > 1000;
      const modelGetsSummary = tool !== undefined && !/[<>]/.test(tool.text) && tokens(tool.text) < 120;
      check(`split: "${q}"`, userGetsView && modelGetsSummary,
        `user: ${ui?.uri ?? "no view"} (${tokens(ui?.html ?? "")} tokens of HTML); model: ${tool ? tokens(tool.text) : 0} tokens, ${tool && /[<>]/.test(tool.text) ? "contains HTML" : "no HTML"}`);
      check(`answered-from-summary: "${q}"`, answer.includes(mustSay), answer.slice(0, 160));
      if (userGetsView && modelGetsSummary) splits++;
    }

    // The views belong to the conversation: kept in ConversationUIResourcesDoc and in the transcript after reopening the store.
    const stored = (await agent.habitat.getUIResources())?.resources.length ?? 0;
    await agent.close();
    agent = await startAgent({ port: 0, model, workDir });
    const reopened = (await agent.transcript()).filter((m) => (m.ui?.length ?? 0) > 0).length;
    check("views-kept", splits === 3 && stored === 3 && reopened === 3,
      `${stored} view(s) in ConversationUIResourcesDoc, ${reopened} in the transcript after reopening habitat.sqlite`);
  } finally {
    await agent?.close();
    await rm(workDir, { recursive: true, force: true });
  }
  return checks;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      smoke: { type: "boolean", default: false },
      model: { type: "string" },
      port: { type: "string", default: "7740" },
      "agent-port": { type: "string", default: "7704" },
    },
  });
  if (values.smoke) {
    const checks = await smoke(values.model);
    console.log("\n━━ SMOKE");
    for (const c of checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  (${c.detail})`}`);
    const failed = checks.filter((c) => !c.ok).length;
    console.log(`\n  ${checks.length - failed}/${checks.length} passed`);
    process.exitCode = failed ? 1 : 0;
    return;
  }
  const agent = await startAgent({ port: Number(values["agent-port"]), model: values.model });
  const chat = await startChatUi({ port: Number(values.port), agentUrl: agent.url });
  console.log(`Ontology agent (${agent.modelLabel}) ${agent.url}\nChat UI ${chat.url}  — try "Which invoices count as Overdue A/R?", "Who owes us the most?", "Why isn't INV-1051 overdue?"`);
  const stop = async (): Promise<void> => {
    await chat.close();
    await agent.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exitCode = 1;
});
