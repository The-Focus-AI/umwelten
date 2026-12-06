/**
 * Offline smoke for Lab 14: the home-lights server, `serveAgent()`, and a scripted model.
 *
 *   pnpm exec tsx examples/14-two-way-mcp-app/smoke.ts
 *
 * Starts the home server and `serveAgent()` (both on free ports), connects
 * the server as "home" via `POST /api/servers`, then drives both directions:
 * the view path through the host's `POST /api/apps/tools/call`, and the model
 * path through real chat turns answered by a scripted pi-ai faux model. Prints
 * one PASS/FAIL line per check and exits 1 if any check fails.
 */
import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type FauxResponseFactory, type Message } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { serveAgent } from "@umwelten/agent";
import { getPiModels } from "@umwelten/pi";
import { startHomeServer, type Light } from "./server.js";

const SET = "mcp__home__set_light";
const SHOW = "mcp__home__show_lights";
const GET = "mcp__home__get_lights";
const VIEW_URI = "ui://home-lights/panel";

// ── Scripted model ──────────────────────────────────────────────────────
// "show …" → show_lights; anything else → set_light kitchen off; after a tool result → answer.
// It records the tools it was offered and every tool result text it saw.
const offeredTools = new Set<string>();
const seenToolResults: string[] = [];
const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((b: unknown) => (b && typeof b === "object" && "text" in b ? String(b.text) : "")).join("\n")
    : typeof content === "string"
      ? content
      : "";

const faux = fauxProvider({ provider: "faux-home", models: [{ id: "lights" }] });
let seq = 0;
const brain: FauxResponseFactory = (context) => {
  faux.appendResponses([brain]);
  const messages: Message[] = context.messages;
  offeredTools.clear();
  for (const m of messages) {
    if (m.role !== "system") continue;
    for (const t of m.toolsAdded ?? []) offeredTools.add(t.name);
    for (const t of m.toolsRemoved ?? []) offeredTools.delete(t.name);
  }
  const lastUser = messages.map((m) => m.role).lastIndexOf("user");
  const turn = messages.slice(lastUser + 1);
  const result = [...turn].reverse().find((m: Message): m is Extract<Message, { role: "toolResult" }> => m.role === "toolResult");
  if (result) {
    const text = textOf(result.content);
    seenToolResults.push(text);
    return fauxAssistantMessage(`Done: ${text}`);
  }
  const wantsPanel = /\bshow\b/i.test(textOf(messages[lastUser]?.content));
  const [name, args] = wantsPanel ? [SHOW, {}] : [SET, { room: "kitchen", on: false }];
  if (!offeredTools.has(name)) return fauxAssistantMessage(`I have no ${name} tool.`);
  return fauxAssistantMessage([fauxToolCall(name, args, { id: `smoke-${++seq}` })], { stopReason: "toolUse" });
};
faux.setResponses([brain]);
getPiModels().setProvider(faux.provider);

// ── Host API types ──────────────────────────────────────────────────────
interface ToolInfo {
  name: string;
  visibility: string[];
}
interface UiResource {
  uri?: string;
  text?: string;
  resource?: { uri?: string; text?: string };
}
interface TranscriptMessage {
  role: "user" | "assistant" | "tool";
  text: string;
  calls?: Array<{ name: string; arguments: unknown }>;
  toolName?: string;
  isError?: boolean;
  ui?: UiResource[];
}
interface State {
  busy: boolean;
  error?: string;
  servers: Array<{ label: string; tools: ToolInfo[] }>;
  messages: TranscriptMessage[];
}
interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: { lights: Light[] };
}

// ── Run ─────────────────────────────────────────────────────────────────
const home = await startHomeServer({ port: 0 });
const srv = await serveAgent({
  storage: new MemoryStorage(),
  models: getPiModels(),
  model: "faux-home:lights",
  sandbox: false,
  mcpServer: false,
  shell: { components: ["workbench-layout", "chat", "connections"] },
});

let fails = 0;
async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    console.log(`PASS ${name}: ${await fn()}`);
  } catch (error) {
    fails++;
    console.log(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function api<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(srv.url + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}
const state = () => api<State>("/api/state");
const viewCall = (name: string, args: Record<string, unknown>) =>
  api<ToolResult>("/api/apps/tools/call", { server: "home", name, arguments: args });
const lightsOf = (r: ToolResult): Light[] => {
  assert.ok(r.structuredContent?.lights, `no structuredContent.lights in ${JSON.stringify(r).slice(0, 120)}`);
  return r.structuredContent.lights;
};
const room = (lights: Light[], id: string): Light => {
  const l = lights.find((x) => x.room === id);
  assert.ok(l, `no room ${id}`);
  return l;
};

/** Send a chat message and wait for the turn to end; returns the transcript entries it added. */
async function chatTurn(text: string): Promise<TranscriptMessage[]> {
  const before = (await state()).messages.length;
  await api("/api/chat", { text });
  const start = Date.now();
  for (;;) {
    const st = await state();
    if (st.error) throw new Error(st.error);
    if (!st.busy && st.messages.at(-1)?.role === "assistant" && st.messages.length > before) return st.messages.slice(before);
    if (Date.now() - start > 15_000) throw new Error(`chat turn timed out: ${JSON.stringify(st.messages.slice(before))}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

let panelHtml = "";
try {
  await api("/api/servers", { url: home.mcpUrl, label: "home" });

  await check("tool-list", async () => {
    const server = (await state()).servers.find((s) => s.label === "home");
    assert.ok(server, "home not connected");
    const vis = Object.fromEntries(server.tools.map((t) => [t.name, t.visibility]));
    assert.deepEqual(Object.keys(vis).sort(), ["get_lights", "set_light", "show_lights"]);
    const appOnly = server.tools.filter((t) => !t.visibility.includes("model")).map((t) => t.name);
    assert.deepEqual(appOnly, ["get_lights"], `app-only tools: ${appOnly.join(",")}`);
    return JSON.stringify(vis);
  });

  await check("view-get-lights", async () => {
    const lights = lightsOf(await viewCall("get_lights", {}));
    assert.deepEqual(lights, home.lights());
    return `${lights.length} lights via host, equal to server state`;
  });

  await check("view-set-light-no-turn", async () => {
    const before = await state();
    assert.equal(room(home.lights(), "bedroom").on, false, "bedroom should start off");
    const lights = lightsOf(await viewCall("set_light", { room: "bedroom", on: true }));
    assert.equal(room(lights, "bedroom").on, true, "result: bedroom still off");
    assert.equal(room(home.lights(), "bedroom").on, true, "server: bedroom still off");
    const after = await state();
    assert.equal(after.messages.length, before.messages.length, "view call added transcript entries");
    assert.equal(after.busy, false, "view call started a model turn");
    return `bedroom on, transcript stays at ${after.messages.length} entries`;
  });

  await check("model-round-trip", async () => {
    assert.equal(room(home.lights(), "kitchen").on, true, "kitchen should start on");
    const added = await chatTurn("turn off the kitchen light");
    const call = added.flatMap((m) => m.calls ?? []).find((c) => c.name === SET);
    assert.ok(call, `no ${SET} call in transcript: ${JSON.stringify(added)}`);
    assert.deepEqual(call.arguments, { room: "kitchen", on: false });
    const result = added.find((m) => m.role === "tool" && m.toolName === SET);
    assert.ok(result && !result.isError, `no successful ${SET} result`);
    const lights = lightsOf(await viewCall("get_lights", {}));
    assert.equal(room(lights, "kitchen").on, false, "view's get_lights still shows kitchen on");
    assert.deepEqual(lights, home.lights());
    return `transcript has ${SET} ${JSON.stringify(call.arguments)}; view's next get_lights shows kitchen off`;
  });

  await check("model-tool-set", async () => {
    const mine = [...offeredTools].filter((t) => t.startsWith("mcp__home__")).sort();
    assert.ok(offeredTools.has(SET) && offeredTools.has(SHOW), `model was offered ${mine.join(",")}`);
    assert.ok(!offeredTools.has(GET), `${GET} was offered to the model`);
    return `model offered ${mine.join(", ")}`;
  });

  await check("show-lights-ui-split", async () => {
    const added = await chatTurn("show me the lights");
    const result = added.find((m) => m.role === "tool" && m.toolName === SHOW);
    assert.ok(result && !result.isError, `no successful ${SHOW} result: ${JSON.stringify(added).slice(0, 200)}`);
    const ui = result.ui?.[0];
    const uri = ui?.uri ?? ui?.resource?.uri;
    assert.equal(uri, VIEW_URI, "user did not get the panel");
    panelHtml = ui?.text ?? ui?.resource?.text ?? "";
    const modelSaw = seenToolResults.at(-1) ?? "";
    for (const text of [result.text, modelSaw]) {
      assert.ok(!/<script|<!doctype|<div/i.test(text), `HTML reached the model: ${text.slice(0, 80)}`);
    }
    assert.match(modelSaw, /lights on/, "model did not get the summary");
    return `user gets ${uri} (${panelHtml.length} chars); model sees "${modelSaw.slice(0, 60)}…"`;
  });

  await check("view-all-off", async () => {
    assert.ok(home.lights().some((l) => l.on), "some light should be on before");
    const lights = lightsOf(await viewCall("set_light", { room: "all", on: false }));
    assert.ok(lights.every((l) => !l.on), `still on: ${lights.filter((l) => l.on).map((l) => l.room).join(",")}`);
    assert.ok(home.lights().every((l) => !l.on), "server state still has lights on");
    return `all ${lights.length} lights off`;
  });

  await check("refusals", async () => {
    await assert.rejects(viewCall("nope", {}), /has no tool "nope"/, "unknown tool was not refused");
    const before = home.lights();
    const bad = await viewCall("set_light", { room: "garage", on: true });
    assert.equal(bad.isError, true, "bad room did not return isError");
    assert.match(bad.content?.[0]?.text ?? "", /No room "garage"/);
    assert.deepEqual(home.lights(), before, "bad room changed state");
    return `unknown tool refused; bad room → ${bad.content?.[0]?.text?.slice(0, 40)}`;
  });

  await check("panel-protocol", async () => {
    assert.ok(panelHtml, "no panel HTML from show_lights");
    const needed = ['"tools/call"', '"get_lights"', '"set_light"', '"ui/initialize"', '"ui/message"', "ui/notifications/tool-result"];
    const missing = needed.filter((s) => !panelHtml.includes(s));
    assert.deepEqual(missing, [], `panel lacks ${missing.join(", ")}`);
    return `panel has ${needed.join(", ")}`;
  });
} finally {
  await srv.close();
  await home.close();
}
console.log(fails ? `${fails} FAIL` : "all PASS");
process.exit(fails ? 1 : 0);
