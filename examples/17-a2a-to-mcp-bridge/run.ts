#!/usr/bin/env node
/**
 * Lab 17: an A2A agent as one MCP tool.
 *
 * A DurableAgent with one tool that returns a summary plus a ui:// view
 * (`withUIResources`), driven by an offline faux model, is served over A2A
 * with `createA2ASurface({ uiResources: true, bearerToken })`.
 * `createA2AToMcpBridge` from `@umwelten/protocols` holds that token and serves
 * one MCP tool, `ask_<agent>(message)`, on an official-SDK MCP server. A call
 * sends the message over A2A (pi-a2a client), waits for the task, fetches each
 * same-origin text/html URL artifact with the token, and returns the answer
 * text plus one ui:// embedded resource per view.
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
import { buildAgentUIResource, DurableAgent, withUIResources } from "@umwelten/agent";
import { createA2AToMcpBridge, RemoteMcpClient } from "@umwelten/protocols";
import { tool } from "@umwelten/pi";
import { z } from "zod";

const TOKEN = "lab17-a2a-secret-token";
const VIEW_URI = "ui://builds/42";
const MARKER = "lab17-build-status-view";

// ── The agent: one tool that returns a summary for the model and a view for the user ──

const showStatus = tool({
  description: "Show the status of a build. Returns a summary; the user sees a view.",
  inputSchema: z.object({ build: z.number() }),
  execute: ({ build }) =>
    withUIResources({ summary: `Build ${build} is green: 214 tests passed.` }, [
      buildAgentUIResource({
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

async function startAgent(workDir: string): Promise<Running> {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "lab17" }] });
  faux.setResponses([
    fauxAssistantMessage([fauxToolCall("show_status", { build: 42 }, { id: "call-1" })], { stopReason: "toolUse" }),
    fauxAssistantMessage("Build 42 is green: 214 tests passed."),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const agent = await DurableAgent.open({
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
  handler = agent.createA2ASurface({ endpointUrl: `${url}/a2a`, bearerToken: TOKEN, uiResources: true }).httpHandler;
  return {
    url,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await agent.close();
    },
  };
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
      `${views.length} ui:// resource(s): ${views.map((v) => `${String(v.uri)} (${String(v.mimeType)}, ${typeof v.text === "string" ? v.text.length : 0} chars${typeof v.text === "string" && v.text.includes(MARKER) ? ", the agent's HTML" : ""})`).join("; ") || "none"}`,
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
  const agent = await startAgent(join(root, "agent"));
  running.push(agent);
  const bridge = await createA2AToMcpBridge({
    agentUrl: agent.url,
    bearerToken: TOKEN,
    allowHttpLoopback: true,
  });
  const bridgeUrl = await bridge.listen();
  running.push({ url: bridgeUrl, close: () => bridge.close() });
  console.log(`agent A2A:  ${agent.url}/a2a (bearer token held by the bridge)\nbridge MCP: ${bridgeUrl} (tool ${bridge.toolName})`);
  if (smokeMode) {
    await smoke(bridgeUrl, bridge.toolName);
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
