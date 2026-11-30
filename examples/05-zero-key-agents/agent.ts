#!/usr/bin/env node
/**
 * Lab 03 agent process. `run.ts` launches it with ONLY `agentProxyEnv()` (plus
 * PATH/HOME): no upstream key of any kind. It calls the real API URLs with
 * ordinary clients (`fetch`, `RemoteMcpClient`, the web tools, a
 * `DurableHabitat`) and prints one JSON array of results on stdout.
 *
 *   node --import tsx examples/lab-03-bearer-proxy/agent.ts '<AgentOp[] as JSON>'
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createWebTools, webFetch, webSearch } from "./tools.js";
import type { WebService } from "./services.js";

export type AgentOp =
  | { kind: "http"; url: string; method?: string; headers?: Record<string, string>; body?: string }
  | { kind: "sse"; url: string }
  | { kind: "mcp"; url: string }
  | { kind: "web"; service: WebService; habitatId?: string }
  | { kind: "habitat" }
  | { kind: "env" };

export type AgentResult =
  | { kind: "http"; status: number; body: string }
  | { kind: "sse"; text: string; firstFrameAt: number; contentType: string }
  | { kind: "mcp"; protocolVersion: string; tools: string[]; search: string; whoami: string }
  | { kind: "web"; search: string; fetch: string; hits: number; chars: number }
  | { kind: "habitat"; text: string }
  | { kind: "env"; names: string[] }
  | { kind: "error"; error: string };

async function runOp(op: AgentOp): Promise<AgentResult> {
  switch (op.kind) {
    case "http": {
      const res = await fetch(op.url, { method: op.method ?? "GET", headers: op.headers, body: op.body });
      return { kind: "http", status: res.status, body: await res.text() };
    }
    case "sse": {
      const res = await fetch(op.url);
      let text = "";
      let firstFrameAt = 0;
      const decoder = new TextDecoder();
      if (res.body) {
        for await (const chunk of res.body) {
          text += decoder.decode(chunk, { stream: true });
          if (!firstFrameAt && text.includes('"n":1')) firstFrameAt = Date.now();
        }
      }
      return { kind: "sse", text, firstFrameAt, contentType: res.headers.get("content-type") ?? "" };
    }
    case "mcp": {
      const { RemoteMcpClient } = await import("@umwelten/protocols/mcp/client/remote.js");
      const client = new RemoteMcpClient({ serverUrl: op.url, label: "docs", interactiveAuth: false });
      try {
        await client.connect();
        const tools = client.getTools();
        const search = JSON.stringify(await tools.search_docs?.execute({ q: "proxy" }));
        const whoami = JSON.stringify(await tools.debug_whoami?.execute({}));
        return { kind: "mcp", protocolVersion: client.protocolVersion ?? "", tools: [...client.getToolNames()].sort(), search, whoami };
      } finally {
        await client.disconnect();
      }
    }
    case "web": {
      const opts = { searchProvider: op.service, fetchProvider: op.service, habitatId: op.habitatId };
      const s = await webSearch(opts, { query: "umwelten bearer proxy", numResults: 2 });
      const f = await webFetch(opts, { url: "https://example.com/", objective: "What is this page?" });
      return { kind: "web", search: JSON.stringify(s), fetch: JSON.stringify(f), hits: s.results.length, chars: f.content.length };
    }
    case "habitat": {
      const { createModels, fauxAssistantMessage, fauxProvider, fauxToolCall } = await import("@earendil-works/pi-ai");
      const { DurableHabitat } = await import("@umwelten/habitat");
      const workDir = await mkdtemp(join(tmpdir(), "lab03-habitat-"));
      const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
      faux.setResponses([
        fauxAssistantMessage([fauxToolCall("web_search", { query: "pi durable" }, { id: "s1" })], { stopReason: "toolUse" }),
        (ctx) => fauxAssistantMessage(JSON.stringify(ctx.messages.filter((m) => m.role === "toolResult"))),
      ]);
      const models = createModels();
      models.setProvider(faux.provider);
      const habitat = await DurableHabitat.open({
        id: "lab03-researcher",
        workDir,
        models,
        model: { provider: "faux", modelId: "faux-1" },
        tools: { ...createWebTools({ searchProvider: "exa", habitatId: "lab03-habitat" }) },
      });
      try {
        return { kind: "habitat", text: (await habitat.ask("Search for pi durable")).text };
      } finally {
        await habitat.close();
        await rm(workDir, { recursive: true, force: true });
      }
    }
    case "env":
      return { kind: "env", names: Object.keys(process.env).sort() };
  }
}

async function main(): Promise<void> {
  const ops = JSON.parse(process.argv[2] ?? "[]") as AgentOp[];
  const results: AgentResult[] = [];
  for (const op of ops) {
    try {
      results.push(await runOp(op));
    } catch (err) {
      const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : "";
      results.push({ kind: "error", error: `${err instanceof Error ? err.message : String(err)}${cause}` });
    }
  }
  process.stdout.write(JSON.stringify(results));
}

void main();
