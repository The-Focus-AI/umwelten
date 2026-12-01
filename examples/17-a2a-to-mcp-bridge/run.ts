#!/usr/bin/env node
/**
 * Lab 17: an A2A habitat as one MCP tool.
 *
 * A DurableHabitat with one tool that returns a summary plus a ui:// view
 * (`withUIResources`), driven by an offline faux model, is served over A2A
 * with `createA2ASurface({ uiResources: true, bearerToken })`. A thin bridge
 * holds that token and serves one MCP tool, `ask_<agent>(message)`, on an
 * official-SDK MCP server. A call sends the message over A2A (pi-a2a client),
 * waits for the task, fetches each text/html URL artifact with the token, and
 * returns the answer text plus one ui:// embedded resource per view.
 *
 *   pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts           # serve the bridge until Ctrl-C
 *   pnpm exec tsx examples/17-a2a-to-mcp-bridge/run.ts --smoke   # checks, then exit
 *
 * The smoke connects RemoteMcpClient to the bridge, records every byte the
 * MCP client receives, and prints one PASS/FAIL line per check; it exits 1 if
 * any check fails.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { connectAgent, isTask, newMessageId, sendText, terminal, textOf, waitForTask, type Task } from "@leocavalcante/pi-a2a/client";
import { buildHabitatUIResource, DurableHabitat, withUIResources } from "@umwelten/habitat";
import { RemoteMcpClient } from "@umwelten/protocols/mcp/client/remote.js";
import { createTestMcpServer, type TestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import { tool } from "@umwelten/pi";
import { z } from "zod";

const TOKEN = "lab17-a2a-secret-token";
const VIEW_URI = "ui://builds/42";
const MARKER = "lab17-build-status-view";

// ── The habitat: one tool that returns a summary for the model and a view for the user ──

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

interface Running {
  url: string;
  close(): Promise<void>;
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

async function startHabitat(workDir: string): Promise<Running> {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "lab17" }] });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("show_status", { build: 42 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("Build 42 is green: 214 tests passed."),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const habitat = await DurableHabitat.open({
    id: "build-agent",
    name: "build-agent",
    description: "Shows build status as a view.",
    workDir,
    models,
    model: { provider: "faux", modelId: "lab17" },
    tools: { show_status: showStatus },
  });
  let handler: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  const server = createServer((req, res) => {
    void (async () => {
      if (!(await handler?.(req, res)) && !res.headersSent) res.writeHead(404).end();
    })();
  });
  const url = await listen(server);
  handler = habitat.createA2ASurface({ endpointUrl: `${url}/a2a`, bearerToken: TOKEN, uiResources: true }).httpHandler;
  return {
    url,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await habitat.close();
    },
  };
}

// ── The bridge: A2A behind, one MCP tool in front; the token never leaves it ──

/** Each text/html URL artifact as its original ui:// URI plus the HTML fetched with the token. */
async function fetchViews(task: Task, agentOrigin: string, token: string): Promise<Array<{ uri: string; html: string }>> {
  const views: Array<{ uri: string; html: string }> = [];
  for (const artifact of task.artifacts) {
    for (const part of artifact.parts) {
      if (part.content?.$case !== "url" || !part.mediaType.startsWith("text/html")) continue;
      const url = new URL(part.content.value);
      // Only ever send the token back to the agent that issued the artifact.
      if (url.origin !== agentOrigin) continue;
      const uri = typeof part.metadata?.uri === "string" ? part.metadata.uri : artifact.name;
      if (!uri.startsWith("ui://")) continue;
      const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: "error" });
      if (!res.ok) throw new Error(`view artifact ${artifact.artifactId} → HTTP ${res.status}`);
      views.push({ uri, html: await res.text() });
    }
  }
  return views;
}

async function startBridge(agentUrl: string, token: string): Promise<Running & { toolName: string }> {
  const agent = await connectAgent(agentUrl, {
    allowHttpLoopback: true,
    headers: () => ({ authorization: `Bearer ${token}` }),
  });
  const card = await agent.getAgentCard();
  const toolName = `ask_${card.name.replace(/[^a-zA-Z0-9]+/g, "_")}`;
  const agentOrigin = new URL(agentUrl).origin;

  const mcp: TestMcpServer = createTestMcpServer({
    name: `${card.name}-bridge`,
    register: (server) => {
      server.registerTool(
        toolName,
        {
          description: `Ask the ${card.name} agent. ${card.description}`,
          inputSchema: z.object({ message: z.string().describe("What to ask the agent") }),
        },
        async ({ message }) => {
          const sent = await sendText(agent, message, { messageId: newMessageId() });
          const task = isTask(sent) ? (terminal(sent) ? sent : await waitForTask(agent, sent.id)) : undefined;
          if (!task) return { content: [{ type: "text" as const, text: textOf(sent) }] };
          const views = await fetchViews(task, agentOrigin, token);
          return {
            content: [
              { type: "text" as const, text: textOf(task) },
              ...views.map((v) => ({
                type: "resource" as const,
                resource: { uri: v.uri, mimeType: "text/html", text: v.html },
              })),
            ],
          };
        },
      );
    },
  });
  const url = await mcp.listen();
  return { url, toolName, close: () => mcp.close() };
}

// ── Smoke ──

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const check = (name: string, ok: boolean, detail: string): void => void results.push({ name, ok, detail });

async function smoke(bridgeUrl: string, toolName: string): Promise<void> {
  // Everything the MCP client receives goes through this fetch, so it can be searched for the token.
  const received: Array<Promise<string>> = [];
  const recordingFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const res = await fetch(input, init);
    received.push(res.clone().text().catch(() => ""));
    return res;
  };
  const client = new RemoteMcpClient({ serverUrl: bridgeUrl, label: "bridge", interactiveAuth: false, fetch: recordingFetch });
  try {
    await client.connect();
    const askTool = client.getTools()[toolName];
    if (!askTool) throw new Error(`bridge lists ${client.getToolNames().join(", ") || "no tools"}, not ${toolName}`);
    const result = (await askTool.execute({ message: "How is build 42?" })) as {
      success: boolean;
      data?: unknown;
      error?: unknown;
      _uiResources?: Array<{ uri?: unknown; mimeType?: unknown; text?: unknown }>;
    };
    const answer = typeof result.data === "string" ? result.data : JSON.stringify(result.data ?? result.error);
    check("answer-arrives", result.success && answer.includes("Build 42 is green"), `${toolName} → ${JSON.stringify(answer)}`);

    const views = result._uiResources ?? [];
    const view = views[0];
    const html = typeof view?.text === "string" ? view.text : "";
    check(
      "view-arrives",
      views.length === 1 && view?.uri === VIEW_URI && view.mimeType === "text/html" && html.includes(MARKER),
      `${views.length} ui:// resource(s): ${views.map((v) => `${String(v.uri)} (${String(v.mimeType)}, ${typeof v.text === "string" ? v.text.length : 0} chars${typeof v.text === "string" && v.text.includes(MARKER) ? ", the habitat's HTML" : ""})`).join("; ") || "none"}`,
    );
  } finally {
    await client.disconnect();
  }
  const wire = (await Promise.all(received)).join("\n");
  const leaks = [TOKEN, "/a2a/ui/"].filter((s) => wire.includes(s));
  // The recording must include the tool result itself, or "no leak" proves nothing.
  const sawResult = wire.includes(MARKER);
  check(
    "token-stays-in-bridge",
    sawResult && leaks.length === 0,
    `${received.length} MCP responses, ${wire.length} bytes${sawResult ? " including the tool result" : ", tool result NOT recorded"}; ${leaks.length === 0 ? "no A2A token, no /a2a/ui/ URL" : `found ${leaks.join(" and ")}`}`,
  );
}

const root = await mkdtemp(join(tmpdir(), "umwelten-lab17-"));
const running: Running[] = [];
const smokeMode = process.argv.includes("--smoke");
try {
  const habitat = await startHabitat(join(root, "habitat"));
  running.push(habitat);
  const bridge = await startBridge(habitat.url, TOKEN);
  running.push(bridge);
  console.log(`habitat A2A: ${habitat.url}/a2a (bearer token held by the bridge)\nbridge MCP:  ${bridge.url} (tool ${bridge.toolName})`);
  if (smokeMode) {
    await smoke(bridge.url, bridge.toolName);
  } else {
    console.log("Connect an MCP client to the bridge URL. Ctrl-C to stop.");
    await new Promise<void>((r) => process.once("SIGINT", () => r()));
  }
} catch (error) {
  check("lab-ran", false, error instanceof Error ? error.message : String(error));
} finally {
  for (const r of running.reverse()) await r.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true });
}

if (smokeMode || results.length > 0) {
  console.log("");
  for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  const passed = results.filter((c) => c.ok).length;
  console.log(`\n  ${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
}
process.exit(0);
