/**
 * Home lights: a small MCP server whose `ui://` view is a two-way light panel.
 *
 *   pnpm tsx examples/14-two-way-mcp-app/server.ts --port 7710
 *
 * Tools:
 * - `show_lights` (model + app): opens the panel (an MCP App view) and returns
 *   the lights as `structuredContent`.
 * - `set_light` (model + app): switch a room's light, or every light, on or off
 *   and set its brightness. The model calls it from chat ("dim the bedroom");
 *   the panel calls it when you flip a switch.
 * - `get_lights` (app only, `_meta.ui.visibility: ["app"]`): the panel polls it,
 *   so changes the agent makes from chat show up on the switches. The model
 *   never sees it.
 *
 * The view speaks MCP Apps JSON-RPC over postMessage: `ui/initialize`,
 * `tools/call`, `ui/message` (the "Ask the agent" buttons become your next
 * chat message). Any MCP Apps host can render it; the umwelten chat example is one.
 */
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createTestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import { z } from "zod";

export interface Light {
  room: string;
  label: string;
  on: boolean;
  /** 1–100 */
  brightness: number;
}

const VIEW_URI = "ui://home-lights/panel";

export function initialLights(): Light[] {
  return [
    { room: "living-room", label: "Living room", on: true, brightness: 80 },
    { room: "kitchen", label: "Kitchen", on: true, brightness: 100 },
    { room: "bedroom", label: "Bedroom", on: false, brightness: 40 },
    { room: "office", label: "Office", on: false, brightness: 70 },
    { room: "porch", label: "Porch", on: true, brightness: 60 },
  ];
}

function summary(lights: Light[]): string {
  const on = lights.filter((l) => l.on);
  return on.length === 0
    ? "All lights are off."
    : `${on.length} of ${lights.length} lights on: ${on.map((l) => `${l.label} ${l.brightness}%`).join(", ")}. Off: ${lights.filter((l) => !l.on).map((l) => l.label).join(", ") || "none"}.`;
}

/** The panel: a self-contained MCP App. */
function panelHtml(lights: Light[]): string {
  const data = JSON.stringify(lights).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:14px 16px;font:14px/1.4 system-ui,sans-serif;color:#1d1d1b}
.top{display:flex;align-items:baseline;gap:10px;margin-bottom:10px}h1{font-size:15px;margin:0}#count{color:#777;font-size:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.room{border:1px solid #e6e4df;border-radius:10px;padding:10px 12px;background:#fff;transition:background .2s}
.room.on{background:#fff8e6;border-color:#f1d9a6}.room.flash{box-shadow:0 0 0 2px #3b5bdb}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px}
.bulb{width:22px;height:22px;border-radius:50%;background:#d9d7d0;flex:none}
.name{font-weight:600;flex:1}
.sw{position:relative;width:38px;height:22px;border-radius:11px;border:0;background:#cfcdc7;cursor:pointer;flex:none;padding:0}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}
.sw[aria-checked="true"]{background:#2f9e44}.sw[aria-checked="true"]::after{left:19px}
.sw:focus-visible,input:focus-visible,button:focus-visible{outline:2px solid #3b5bdb;outline-offset:2px}
input[type=range]{width:100%;margin:10px 0 0}input:disabled{opacity:.4}
.pct{color:#777;font-size:12px;font-variant-numeric:tabular-nums}
.bar{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;align-items:center}
.bar button{font:inherit;font-size:12px;border:1px solid #d0cec8;background:#fff;border-radius:6px;padding:4px 10px;cursor:pointer}
#log{color:#777;font-size:12px;margin-left:auto}
</style>
<div class="top"><h1>Home lights</h1><span id="count"></span></div>
<div class="grid" id="grid"></div>
<div class="bar"><button id="alloff">All off</button><button id="evening">Ask the agent: evening scene</button><span id="log">Connecting…</span></div>
<script>
{
  let lights = ${data};
  let seq = 0, busy = 0, connected = false;
  const pending = new Map();
  const $ = (id) => document.getElementById(id);
  const log = (s) => { $("log").textContent = s; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
    setTimeout(() => { if (pending.delete(id)) reject(new Error(method + " timed out")); }, 15000);
  });
  window.addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.jsonrpc === "2.0" && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    } else if (m.method === "ui/notifications/tool-result" && m.params?.structuredContent?.lights) {
      update(m.params.structuredContent.lights, false);
    }
  });
  const call = async (name, args) => {
    const r = await request("tools/call", { name, arguments: args });
    if (r?.isError) throw new Error(r.content?.[0]?.text || "tool error");
    return r.structuredContent.lights;
  };

  function update(next, fromOutside) {
    const changed = new Set(next.filter((l) => {
      const old = lights.find((o) => o.room === l.room);
      return !old || old.on !== l.on || old.brightness !== l.brightness;
    }).map((l) => l.room));
    lights = next; draw();
    if (fromOutside && changed.size) {
      for (const r of changed) document.querySelector('[data-room="' + r + '"]')?.classList.add("flash");
      setTimeout(() => document.querySelectorAll(".flash").forEach((el) => el.classList.remove("flash")), 1200);
      log("Changed outside this panel: " + [...changed].map((r) => lights.find((l) => l.room === r).label).join(", "));
    }
  }
  function draw() {
    const focused = document.activeElement?.dataset?.focusKey;
    $("count").textContent = lights.filter((l) => l.on).length + " of " + lights.length + " on";
    $("grid").innerHTML = lights.map((l) => {
      const glow = l.on ? "background:hsl(42," + (60 + l.brightness * 0.4) + "%," + (88 - l.brightness * 0.33) + "%)" : "";
      return '<div class="room' + (l.on ? " on" : "") + '" data-room="' + esc(l.room) + '">' +
        '<div class="row"><span class="bulb" style="' + glow + '"></span><span class="name">' + esc(l.label) + '</span>' +
        '<button class="sw" role="switch" aria-checked="' + l.on + '" aria-label="' + esc(l.label) + ' light" data-toggle="' + esc(l.room) + '" data-focus-key="t-' + esc(l.room) + '"></button></div>' +
        '<input type="range" min="1" max="100" value="' + l.brightness + '" ' + (l.on ? "" : "disabled ") + 'aria-label="' + esc(l.label) + ' brightness" data-dim="' + esc(l.room) + '" data-focus-key="d-' + esc(l.room) + '">' +
        '<div class="pct">' + (l.on ? l.brightness + "%" : "off") + '</div></div>';
    }).join("");
    if (focused) document.querySelector('[data-focus-key="' + focused + '"]')?.focus();
  }
  async function act(label, fn) {
    busy++;
    try { lights = await fn(); draw(); log(label + " at " + new Date().toISOString().slice(11, 19)); }
    catch (err) { log("Failed: " + err.message); draw(); }
    finally { busy--; }
  }
  $("grid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-toggle]"); if (!b) return;
    const l = lights.find((x) => x.room === b.dataset.toggle);
    act(l.label + (l.on ? " off" : " on"), () => call("set_light", { room: l.room, on: !l.on }));
  });
  $("grid").addEventListener("change", (e) => {
    const r = e.target.closest("[data-dim]"); if (!r) return;
    const l = lights.find((x) => x.room === r.dataset.dim);
    act(l.label + " " + r.value + "%", () => call("set_light", { room: l.room, brightness: Number(r.value) }));
  });
  $("alloff").addEventListener("click", () => act("All off", () => call("set_light", { room: "all", on: false })));
  $("evening").addEventListener("click", async () => {
    try { await request("ui/message", { role: "user", content: [{ type: "text", text: "Set an evening scene: living room and porch dimmed to 30%, everything else off." }] }); log("Asked the agent"); }
    catch (err) { log("Failed: " + err.message); }
  });
  // Pick up changes made elsewhere (the agent in chat, another panel).
  setInterval(async () => {
    if (!connected || busy || document.activeElement?.dataset?.dim) return;
    try { update(await call("get_lights", {}), true); } catch { /* keep the last state */ }
  }, 2000);
  draw();
  request("ui/initialize", { appInfo: { name: "home-lights", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then((r) => { connected = true; log("Connected to " + (r.hostInfo?.name ?? "host")); parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*"); })
    .catch((err) => log("No MCP Apps host (" + err.message + "): switches are read-only"));
}
</script>`;
}

export interface RunningHomeServer {
  mcpUrl: string;
  lights(): Light[];
  close(): Promise<void>;
}

export async function startHomeServer(options: { port?: number } = {}): Promise<RunningHomeServer> {
  let lights = initialLights();
  const result = (text: string) => ({
    content: [{ type: "text" as const, text }],
    structuredContent: { lights },
  });

  const mcp = createTestMcpServer({
    name: "home-lights",
    version: "1.0.0",
    instructions: "Controls the lights in the house. Use show_lights when the user wants to see or control lights themselves.",
    register(server) {
      server.registerTool(
        "show_lights",
        {
          description: "Show the home light panel to the user, with switches and dimmers they can use directly",
          inputSchema: z.object({}),
          _meta: { ui: { resourceUri: VIEW_URI } },
        },
        async () => ({
          content: [
            { type: "text", text: `${summary(lights)} The user now sees the light panel.` },
            { type: "resource", resource: { uri: VIEW_URI, mimeType: "text/html;profile=mcp-app", text: panelHtml(lights) } },
          ],
          structuredContent: { lights },
        }),
      );
      server.registerTool(
        "set_light",
        {
          description: `Turn a room's light on or off and/or set its brightness (1-100). Rooms: ${lights.map((l) => l.room).join(", ")}, or "all".`,
          inputSchema: z.object({
            room: z.string().describe('Room id, or "all"'),
            on: z.boolean().optional(),
            brightness: z.number().int().min(1).max(100).optional(),
          }),
          _meta: { ui: { resourceUri: VIEW_URI } },
        },
        async ({ room, on, brightness }) => {
          const targets = room === "all" ? lights : lights.filter((l) => l.room === room);
          if (targets.length === 0) {
            return { content: [{ type: "text", text: `No room "${room}". Rooms: ${lights.map((l) => l.room).join(", ")}` }], isError: true };
          }
          lights = lights.map((l) =>
            targets.includes(l)
              ? { ...l, ...(on !== undefined ? { on } : {}), ...(brightness !== undefined ? { brightness, on: on ?? true } : {}) }
              : l,
          );
          return result(summary(lights));
        },
      );
      server.registerTool(
        "get_lights",
        {
          description: "Current state of every light. Called by the light panel to stay in sync.",
          inputSchema: z.object({}),
          _meta: { ui: { resourceUri: VIEW_URI, visibility: ["app"] } },
        },
        async () => result(summary(lights)),
      );
    },
  });

  const http: Server = createServer((req, res) => {
    if (new URL(req.url ?? "/", "http://x").pathname === "/mcp") return void mcp.nodeHandler(req, res);
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => http.listen(options.port ?? 7710, "127.0.0.1", r));
  const address = http.address();
  const port = typeof address === "object" && address ? address.port : options.port;
  return {
    mcpUrl: `http://127.0.0.1:${port}/mcp`,
    lights: () => lights.map((l) => ({ ...l })),
    async close() {
      await mcp.close();
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { port: { type: "string", default: "7710" } } });
  const server = await startHomeServer({ port: Number(values.port) });
  console.log(`Home lights MCP server: ${server.mcpUrl}`);
}
