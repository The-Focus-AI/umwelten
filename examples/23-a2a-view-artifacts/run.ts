#!/usr/bin/env node
/**
 * Lab 23: an A2A task carries the ui:// views its turn produced.
 *
 * One DurableHabitat with one plain tool that returns a summary plus a
 * `ui://` view (`withUIResources`), driven by an offline faux model, served
 * over A2A twice: with `createA2ASurface({ uiResources: true })` and, as a
 * control, without it. Both surfaces require a bearer token.
 *
 *   pnpm exec tsx examples/23-a2a-view-artifacts/run.ts --smoke
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { buildHabitatUIResource, DurableHabitat, withUIResources } from "@umwelten/habitat";
import { tool } from "@umwelten/pi";
import { z } from "zod";

const TOKEN = "lab23-secret-token";
const MARKER = "lab23-build-status-view";

const showStatus = tool({
  description: "Show the status of a build. Returns a summary; the user sees a view.",
  inputSchema: z.object({ build: z.number() }),
  execute: ({ build }) =>
    withUIResources({ summary: `Build ${build} is green: 214 tests passed.` }, [
      buildHabitatUIResource({
        uri: `ui://builds/${build}`,
        html: `<!doctype html><html><body><h1 id="${MARKER}">Build ${build}</h1><p>214 passed</p></body></html>`,
      }),
    ]),
});

interface Agent {
  url: string;
  close(): Promise<void>;
}

/** A habitat whose faux model calls show_status once, then answers from the summary. */
async function startAgent(workDir: string, uiResources: boolean): Promise<Agent> {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "lab23" }] });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("show_status", { build: 42 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("Build 42 is green."),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const habitat = await DurableHabitat.open({
    id: "build-agent",
    name: "build-agent",
    description: "Shows build status as a view.",
    workDir,
    models,
    model: { provider: "faux", modelId: "lab23" },
    tools: { show_status: showStatus },
  });
  let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  const server: Server = createServer((req, res) => {
    void (async () => {
      if (!(await handler?.(req, res)) && !res.headersSent) res.writeHead(404).end();
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  handler = habitat.createA2ASurface({ endpointUrl: `${url}/a2a`, bearerToken: TOKEN, uiResources }).httpHandler;
  return {
    url,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await habitat.close();
    },
  };
}

async function send(agent: Agent): Promise<string> {
  const res = await fetch(`${agent.url}/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0", authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: "1",
      method: "SendMessage",
      params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "How is build 42?" }] } },
    }),
  });
  return `${res.status} ${await res.text()}`;
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail: string): void => void results.push({ name, ok, detail });
const root = await mkdtemp(join(tmpdir(), "umwelten-lab23-"));
const agents: Agent[] = [];

try {
  const withViews = await startAgent(join(root, "views"), true);
  agents.push(withViews);
  // pi-a2a 0.5.1 authenticates the card like /a2a, so it needs the token too.
  const card = await (
    await fetch(`${withViews.url}/.well-known/agent-card.json`, { headers: { authorization: `Bearer ${TOKEN}` } })
  ).text();
  check("card-advertises-html", card.includes("text/html"), card.includes("text/html") ? "card lists text/html output" : card.slice(0, 160));

  const reply = await send(withViews);
  const viewUrl = reply.match(new RegExp(`${withViews.url.replace(/[.]/g, "\\.")}/a2a/ui/[^"\\\\\\s]+`))?.[0];
  const authed = viewUrl ? await fetch(viewUrl, { headers: { authorization: `Bearer ${TOKEN}` } }) : undefined;
  const html = authed ? await authed.text() : "";
  console.log(`A2A reply: ${reply.slice(0, 120)}…\nview artifact: ${viewUrl ?? "none"}`);
  check("task-carries-view",
    reply.startsWith("200") && reply.includes("Build 42 is green") && authed?.status === 200 && html.includes(MARKER),
    `answer ${reply.includes("Build 42 is green") ? "has" : "lacks"} the summary; view URL on the agent's origin → ${authed?.status ?? "none"}${html.includes(MARKER) ? ", the tool's HTML" : ""}`);

  const anonymous = viewUrl ? await fetch(viewUrl) : undefined;
  check("view-needs-token", anonymous !== undefined && anonymous.status !== 200, `without the bearer token → ${anonymous?.status ?? "none"}`);

  const csp = authed?.headers.get("content-security-policy") ?? "";
  check("view-sandboxed", csp.startsWith("sandbox"), `content-security-policy: ${csp || "none"}`);

  const forgedUrl = viewUrl?.replace(/[0-9a-f](?=[^/]*$)/, (c) => (c === "0" ? "1" : "0"));
  const forged = forgedUrl ? await fetch(forgedUrl, { headers: { authorization: `Bearer ${TOKEN}` } }) : undefined;
  check("wrong-mac-refused", forged?.status === 404, `one changed character in the URL → ${forged?.status ?? "none"}`);

  // Control: the same habitat and turn without uiResources carries no view.
  const plain = await startAgent(join(root, "plain"), false);
  agents.push(plain);
  const plainReply = await send(plain);
  check("off-without-option",
    plainReply.startsWith("200") && plainReply.includes("Build 42 is green") && !plainReply.includes("/a2a/ui/"),
    `without uiResources: summary ${plainReply.includes("Build 42 is green") ? "present" : "missing"}, view artifact ${plainReply.includes("/a2a/ui/") ? "present" : "absent"}`);
} finally {
  for (const a of agents) await a.close();
  await rm(root, { recursive: true, force: true });
}

console.log("");
for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
const passed = results.filter((c) => c.ok).length;
console.log(`\n  ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
