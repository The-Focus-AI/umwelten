/**
 * Local MCP skill server for the mcp-skills-chat example.
 *
 * Serves a directory of skill folders (each with a SKILL.md) over MCP protocol
 * revision 2026-07-28 with the Skills extension (`io.modelcontextprotocol/skills`),
 * plus two small tools, on `/mcp`. It runs no agent and no model: it only serves.
 *
 * Point `--skills` at any skills directory, e.g. The-Focus-AI/standards'
 * `skills/`, to serve those instead:
 *
 *   pnpm tsx examples/mcp-skills-chat/skill-server.ts --port 7701 --skills ./examples/mcp-skills-chat/skills
 */

import { watch } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadSkills } from "@umwelten/protocols";
import { createTestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import { z } from "zod";

export interface SkillServerOptions {
  port?: number;
  skillsDir?: string;
  name?: string;
  /** Re-scan the skills directory when files change (default true). */
  watch?: boolean;
}

export interface RunningSkillServer {
  mcpUrl: string;
  origin: string;
  reload(): Promise<{ listChanged: boolean; changed: string[] }>;
  close(): Promise<void>;
}

const SERVICE_STATUS: Record<string, string> = {
  api: "degraded — p95 latency 2.4s since 14:05 UTC",
  web: "operational",
  billing: "operational",
};

/** The `ui://` view `service_status` returns: a small status card (MCP-UI raw HTML). */
function statusCard(service: string): string {
  const status = SERVICE_STATUS[service];
  const [state = "unknown", detail = ""] = (status ?? "unknown").split(" — ");
  const color = state === "operational" ? "#2f9e44" : state === "degraded" ? "#e67700" : "#868e96";
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const rows = Object.entries(SERVICE_STATUS)
    .map(([name, s]) => {
      const st = s.split(" — ")[0]!;
      const c = st === "operational" ? "#2f9e44" : "#e67700";
      return `<li${name === service ? ' class="me"' : ""}><i style="background:${c}"></i>${esc(name)}<span>${esc(st)}</span></li>`;
    })
    .join("");
  return `<!doctype html><style>
body{margin:0;font:14px/1.4 system-ui,sans-serif;color:#1d1d1b}
.card{display:flex;gap:18px;padding:14px 16px;align-items:flex-start}
.main{flex:1}.badge{display:inline-block;padding:2px 10px;border-radius:999px;color:#fff;font-weight:600;font-size:12px;background:${color};text-transform:capitalize}
h1{font-size:18px;margin:0 0 6px}.detail{color:#555;margin-top:6px}.time{color:#999;font-size:12px;margin-top:8px}
ul{list-style:none;margin:0;padding:0 0 0 16px;border-left:1px solid #eee;min-width:150px}
li{display:flex;align-items:center;gap:8px;padding:3px 0;color:#666}li span{margin-left:auto;font-size:12px;color:#999}
li.me{color:#1d1d1b;font-weight:600}i{width:8px;height:8px;border-radius:50%}
@media (max-width:440px){.card{flex-direction:column;gap:10px}ul{border-left:0;border-top:1px solid #eee;padding:8px 0 0;width:100%}}
</style><div class="card"><div class="main"><h1>${esc(service)}</h1><span class="badge">${esc(state)}</span>
${detail ? `<div class="detail">${esc(detail)}</div>` : ""}<div class="time">Checked ${new Date().toISOString().slice(11, 16)} UTC</div></div>
<ul>${rows}</ul></div>`;
}

interface ServiceRow {
  name: string;
  state: string;
  detail: string;
}

function serviceRows(): ServiceRow[] {
  return Object.entries(SERVICE_STATUS).map(([name, s]) => {
    const [state = "unknown", detail = ""] = s.split(" — ");
    return { name, state, detail };
  });
}

/**
 * The `ui://` view `incident_board` returns: an MCP App that talks back.
 *
 * - "Mark operational" sends MCP Apps JSON-RPC `tools/call` for the app-only
 *   `set_service_state` tool and redraws from the result's `structuredContent`.
 * - "Refresh" sends the older MCP-UI `{ type: "tool", messageId }` message and
 *   redraws from the `ui-message-response`.
 * - "Ask the agent" sends `ui/message`, which becomes the user's next turn.
 * Neither tool call involves the model.
 */
function incidentBoard(rows: ServiceRow[]): string {
  const data = JSON.stringify(rows).replace(/</g, "\\u003c");
  return `<!doctype html><meta charset="utf-8"><style>
body{margin:0;font:14px/1.4 system-ui,sans-serif;color:#1d1d1b;padding:12px 14px}
h1{font-size:15px;margin:0 0 8px}table{border-collapse:collapse;width:100%}
td{padding:6px 4px;border-top:1px solid #eee;vertical-align:middle}td.d{color:#777;font-size:12px}
.b{display:inline-block;padding:1px 9px;border-radius:999px;color:#fff;font-size:12px;font-weight:600}
.operational{background:#2f9e44}.degraded{background:#e67700}.unknown{background:#868e96}
button{font:inherit;font-size:12px;border:1px solid #d0cec8;background:#fff;border-radius:6px;padding:3px 9px;cursor:pointer}
button:disabled{opacity:.5;cursor:default}.bar{display:flex;gap:8px;margin-top:10px;align-items:center}
#log{color:#777;font-size:12px;margin-left:auto}
</style><h1>Incident board</h1><table id="t"></table>
<div class="bar"><button id="refresh">Refresh</button><button id="ask">Ask the agent</button><span id="log">Connecting…</span></div>
<script>
{
  let rows = ${data};
  let seq = 0;
  const pending = new Map();
  const log = (s) => { document.getElementById("log").textContent = s; };
  // MCP Apps: JSON-RPC over postMessage to the host.
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
  });
  // MCP-UI: { type, messageId, payload } answered by ui-message-response.
  const legacy = (type, payload) => new Promise((resolve, reject) => {
    const messageId = "m" + (++seq);
    pending.set(messageId, { resolve, reject });
    parent.postMessage({ type, messageId, payload }, "*");
  });
  window.addEventListener("message", (e) => {
    const m = e.data || {};
    if (m.jsonrpc === "2.0" && pending.has(m.id)) {
      const p = pending.get(m.id); pending.delete(m.id);
      return m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    }
    if (m.type === "ui-message-response" && pending.has(m.payload?.messageId)) {
      const p = pending.get(m.payload.messageId); pending.delete(m.payload.messageId);
      return m.payload.error ? p.reject(new Error(String(m.payload.error.message ?? m.payload.error))) : p.resolve(m.payload.response);
    }
    if (m.method === "ui/notifications/tool-result" && m.params?.structuredContent?.services) {
      rows = m.params.structuredContent.services; draw();
    }
  });
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => "&#" + c.charCodeAt(0) + ";");
  function draw() {
    document.getElementById("t").innerHTML = rows.map((r) =>
      '<tr><td>' + esc(r.name) + '</td><td><span class="b ' + esc(r.state) + '">' + esc(r.state) + '</span></td><td class="d">' + esc(r.detail) + '</td><td>' +
      (r.state === "operational" ? "" : '<button data-fix="' + esc(r.name) + '">Mark operational</button>') + '</td></tr>').join("");
  }
  const apply = (result, how) => {
    if (result?.isError) throw new Error(result.content?.[0]?.text || "tool error");
    rows = result.structuredContent.services; draw();
    log(how + " at " + new Date().toISOString().slice(11, 19));
  };
  document.getElementById("t").addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-fix]"); if (!b) return;
    b.disabled = true; log("Calling set_service_state…");
    try { apply(await request("tools/call", { name: "set_service_state", arguments: { service: b.dataset.fix, state: "operational" } }), b.dataset.fix + " marked operational"); }
    catch (err) { log("Failed: " + err.message); b.disabled = false; }
  });
  document.getElementById("refresh").addEventListener("click", async () => {
    log("Refreshing…");
    try { apply(await legacy("tool", { toolName: "incident_board", params: {} }), "Refreshed"); }
    catch (err) { log("Failed: " + err.message); }
  });
  document.getElementById("ask").addEventListener("click", async () => {
    try { await request("ui/message", { role: "user", content: [{ type: "text", text: "What's the api status now?" }] }); log("Asked the agent"); }
    catch (err) { log("Failed: " + err.message); }
  });
  draw();
  request("ui/initialize", { appInfo: { name: "incident-board", version: "1.0.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" })
    .then((r) => { log("Connected to " + (r.hostInfo?.name ?? "host")); parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*"); })
    .catch((err) => log("No MCP Apps host: " + err.message));
}
</script>`;
}

const boardResult = () => {
  const services = serviceRows();
  return {
    content: [
      { type: "text" as const, text: services.map((r) => `${r.name}: ${r.state}`).join("; ") },
      {
        type: "resource" as const,
        resource: { uri: "ui://incident-board/main", mimeType: "text/html;profile=mcp-app", text: incidentBoard(services) },
      },
    ],
    structuredContent: { services },
  };
};

export async function startSkillServer(options: SkillServerOptions = {}): Promise<RunningSkillServer> {
  const skillsDir = resolve(options.skillsDir ?? fileURLToPath(new URL("./skills", import.meta.url)));
  const name = options.name ?? "umwelten-example-skills";
  const catalog = await loadSkills(skillsDir, { onWarning: (w) => console.warn(`[skills] ${w.path}: ${w.message}`) });

  const mcp = createTestMcpServer({
    name,
    version: "1.0.0",
    instructions: "Example skill server. Its skills are listed with skills/list; load one only when it is relevant.",
    skills: catalog,
    register(server) {
      server.registerTool(
        "get_time",
        { description: "Current time on the skill server host (ISO 8601, UTC)", inputSchema: z.object({}) },
        async () => ({ content: [{ type: "text", text: new Date().toISOString() }] }),
      );
      server.registerTool(
        "incident_board",
        {
          description: "Interactive board of every production service's health, for the user to act on",
          inputSchema: z.object({}),
          _meta: { ui: { resourceUri: "ui://incident-board/main" } },
        },
        async () => boardResult(),
      );
      server.registerTool(
        "set_service_state",
        {
          description: "Set a service's state. Called only by the incident board view.",
          inputSchema: z.object({ service: z.string(), state: z.enum(["operational", "degraded"]) }),
          _meta: { ui: { resourceUri: "ui://incident-board/main", visibility: ["app"] } },
        },
        async ({ service, state }) => {
          if (!(service in SERVICE_STATUS)) {
            return { content: [{ type: "text", text: `unknown service ${service}` }], isError: true };
          }
          SERVICE_STATUS[service] = state === "operational" ? `operational — marked by the incident board at ${new Date().toISOString().slice(11, 16)} UTC` : "degraded";
          const services = serviceRows();
          return { content: [{ type: "text", text: `${service}: ${state}` }], structuredContent: { services } };
        },
      );
      server.registerTool(
        "service_status",
        {
          description: "Health of one production service (api, web, billing)",
          inputSchema: z.object({ service: z.string().describe("Service name") }),
        },
        async ({ service }) => ({
          content: [
            { type: "text", text: `${service}: ${SERVICE_STATUS[service] ?? "unknown service"}` },
            {
              type: "resource",
              resource: {
                uri: `ui://service-status/${encodeURIComponent(service)}`,
                mimeType: "text/html",
                text: statusCard(service),
              },
            },
          ],
        }),
      );
    },
  });

  const http: Server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path === "/mcp") return void mcp.nodeHandler(req, res);
    if (path === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, skills: catalog.entries.map((s) => s.uri) }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => http.listen(options.port ?? 7701, "127.0.0.1", r));
  const address = http.address();
  const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : options.port}`;

  const reload = async () => {
    const changes = await catalog.reload();
    if (changes.listChanged) mcp.handler.notify.resourcesChanged();
    return changes;
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const watcher =
    options.watch === false
      ? undefined
      : watch(skillsDir, { recursive: true }, () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            void reload().then((c) => {
              if (c.changed.length || c.listChanged) console.log(`[skills] reloaded: ${JSON.stringify(c)}`);
            });
          }, 150);
        });

  return {
    mcpUrl: `${origin}/mcp`,
    origin,
    reload,
    async close() {
      watcher?.close();
      clearTimeout(timer);
      await mcp.close();
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "7701" },
      skills: { type: "string" },
      name: { type: "string" },
    },
  });
  const server = await startSkillServer({
    port: Number(values.port),
    skillsDir: values.skills,
    name: values.name,
  });
  console.log(`MCP skill server: ${server.mcpUrl}`);
}
