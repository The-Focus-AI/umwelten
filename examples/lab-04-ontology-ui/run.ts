/**
 * Lab 04: an ontology agent whose answers come back as a summary for the model
 * and a `ui://` view for the user, behind the existing chat client.
 *
 *   pnpm exec tsx examples/lab-04-ontology-ui/run.ts                 # agent :7704 + chat UI :7740, offline demo model
 *   pnpm exec tsx examples/lab-04-ontology-ui/run.ts --smoke         # offline, asserts every step, exits 0/1
 *   MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/lab-04-ontology-ui/run.ts --model mycel:z-ai/glm-5.3-flash [--smoke]
 *
 * The chat client is `examples/mcp-skills-chat/chat-ui.ts`, unchanged: it serves
 * a page and forwards `/api/*` to whichever agent it is pointed at.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { startChatUi } from "../mcp-skills-chat/chat-ui.js";
import { startAgent, type RunningAgent, type TranscriptMessage } from "./agent.js";
import { classifyInvoices } from "./ontology.js";
import { VIEW_SCRIPT } from "./views.js";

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
  const workDir = await mkdtemp(join(tmpdir(), "umwelten-lab04-"));
  let agent: RunningAgent | undefined;
  let chat: { url: string; close(): Promise<void> } | undefined;
  try {
    agent = await startAgent({ port: 0, model, workDir });
    chat = await startChatUi({ port: 0, agentUrl: agent.url });
    console.log(`Lab 04 · ontology agent ${agent.modelLabel} at ${agent.url} · chat UI ${chat.url}`);

    // The rule, computed independently of the agent's summary text.
    const rows = classifyInvoices();
    const overdue = rows.filter((r) => r.overdue).map((r) => r.docNumber).sort().join(",");
    const total = rows.filter((r) => r.overdue).reduce((n, r) => n + r.balance, 0);
    check("Overdue A/R rule: 1038, 1042, 1047 overdue, $6,450", overdue === "INV-1038,INV-1042,INV-1047" && total === 6450, `${overdue} ${total}`);
    check(
      "rule excludes INV-1051 (GL 6410) and INV-1055 (19 days)",
      rows.find((r) => r.docNumber === "INV-1051")?.excludedBecause?.includes("6410") === true &&
        rows.find((r) => r.docNumber === "INV-1055")?.excludedBecause?.startsWith("19 days") === true,
    );

    const questions: Array<{ q: string; view: string; mustSay: string[] }> = [
      { q: "Which invoices count as Overdue A/R?", view: "table", mustSay: ["6,450"] },
      { q: "Who owes us the most?", view: "grouped", mustSay: ["Northwind"] },
      { q: "Why isn't INV-1051 overdue?", view: "graph", mustSay: ["6410"] },
    ];
    for (const { q, view, mustSay } of questions) {
      const turn = await ask(agent, q, timeout);
      printTurn(q, turn);
      const tool = turn.find((m) => m.role === "tool");
      const ui = uiOf(turn);
      const answer = turn.filter((m) => m.role === "assistant").map((m) => m.text).join(" ");
      check(`"${q}" called query_ontology`, tool?.toolName === "query_ontology" && !tool.isError, tool?.text ?? "no tool call");
      check(`"${q}" returned a ui:// HTML view`, ui !== undefined && ui.uri.startsWith("ui://ontology/") && ui.mimeType.startsWith("text/html"), ui?.uri ?? "none");
      check(`"${q}" view opens on ${view}`, defaultViewOf(ui?.html ?? "") === view, String(defaultViewOf(ui?.html ?? "")));
      check(`"${q}" model saw no HTML`, tool !== undefined && !/[<>]/.test(tool.text) && tokens(tool.text) < 120, tool ? `${tokens(tool.text)} tokens` : "");
      check(`"${q}" answer mentions ${mustSay.join(", ")}`, mustSay.every((w) => answer.includes(w)), answer.slice(0, 160));
    }

    check("view script parses", (() => { try { new Function(VIEW_SCRIPT); return true; } catch { return false; } })());
    const stored = await agent.habitat.getUIResources();
    check("all 3 views kept in ConversationUIResourcesDoc", stored?.resources.length === 3, `${stored?.resources.length ?? 0}`);

    const viaChat = (await (await fetch(`${chat.url}/api/state`)).json()) as { messages: TranscriptMessage[] };
    const page = await (await fetch(chat.url)).text();
    check("existing chat UI serves its page and proxies the agent's ui:// views", page.includes("renderUi") && viaChat.messages.filter((m) => (m.ui?.length ?? 0) > 0).length === 3);
    const st = (await (await fetch(`${agent.url}/api/state`)).json()) as { ui?: { sources?: boolean; examplePrompt?: string } };
    check("chat page takes agent copy and hides MCP sources", page.includes("no-sources") && st.ui?.sources === false && Boolean(st.ui.examplePrompt));
    check("chat page turns view actions into the next turn", page.includes('d.type === "prompt"') && page.includes(", 40), 2400)"));
    const firstView = uiOf(await agent.transcript())?.html ?? "";
    check("table view offers Why? prompt actions", firstView.includes("data-prompt") && firstView.includes('type: "prompt"'));

    // A2A: other agents get the summary text; check whether the view travels too.
    const rpc = await fetch(`${agent.url}/a2a`, {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "SendMessage", params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "Which invoices count as Overdue A/R?" }] } } }),
    });
    const rpcText = await rpc.text();
    check("A2A SendMessage answers with the summary", rpc.ok && rpcText.includes("6,450"), rpcText.slice(0, 200));
    const card = await (await fetch(`${agent.url}/.well-known/agent-card.json`)).text();
    check("A2A card advertises text/html output", card.includes("text/html"), card.slice(0, 200));
    const viewUrl = rpcText.match(/http:\/\/127\.0\.0\.1:\d+\/a2a\/ui\/[0-9a-f-]+/)?.[0];
    const viewRes = viewUrl ? await fetch(viewUrl) : undefined;
    const viewHtml = viewRes ? await viewRes.text() : "";
    console.log(`\n  A2A task artifact: ${viewUrl ?? "none"} → ${viewRes?.status ?? "-"} ${viewRes?.headers.get("content-type") ?? ""}`);
    check("A2A task carries the view as a text/html URL artifact", rpcText.includes("text/html") && viewRes?.status === 200 && viewHtml.includes('"defaultView":"table"'), viewUrl ?? rpcText.slice(0, 300));
    check("A2A view is served sandboxed", viewRes?.headers.get("content-security-policy")?.startsWith("sandbox") === true);
    const forged = viewUrl ? await fetch(viewUrl.replace(/[0-9a-f]$/, (c) => (c === "0" ? "1" : "0"))) : undefined;
    check("A2A view URL with a wrong MAC is refused", forged?.status === 404, String(forged?.status));

    // Durability: close and reopen the same SQLite file; the transcript and its views come back.
    await chat.close();
    chat = undefined;
    await agent.close();
    agent = await startAgent({ port: 0, model, workDir });
    const reopened = await agent.transcript();
    check("after restart the transcript still carries its ui:// views", reopened.filter((m) => (m.ui?.length ?? 0) > 0).length >= 3, `${reopened.length} messages`);
  } finally {
    await chat?.close();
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
