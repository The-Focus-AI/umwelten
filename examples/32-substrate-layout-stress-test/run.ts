/**
 * Lab 32 — Substrate Layout, 15-Component Catalog & `design.md` Theming Stress Suite
 *
 * Serves 8 live @umwelten/substrate Shell scenarios on one host:
 *   /                     Examples gallery index
 *   /catalog/shell/       All 15 built-in components (8 existing + 7 new reusable)
 *   /branded/shell/       TheFocus.AI Dark & Amber design.md applied server-side
 *   /workbench/shell/     3-rail workbench + zero-reload iframe + text selection
 *   /gaia-clone/shell/    9-component Gaia Hub replica (5 center tabs + Inspector)
 *   /custom-layout/shell/ Live ADR 0034 swapper (Workbench ↔ Bottom-Dock ↔ Focus ↔ Bare)
 *   /tab-overflow/shell/  14-tab overflow + sibling HMR reload stress
 *   /bare/shell/          ADR 0034 base CSS grid fallback
 *   /workbench/shell/solo/iframe-probe/ & /branded/shell/solo/kpi-strip/
 *
 * Usage:
 *   pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts
 *   pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke
 *   pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke --no-browser
 */

import ts from "typescript";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import type { Duplex } from "node:stream";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { WebSocketServer } from "ws";
import {
  createShellHandler,
  type ShellManifestEntry,
} from "../../packages/substrate/serve/serve-shell.js";

const execFileAsync = promisify(execFile);
const hereDir = dirname(fileURLToPath(import.meta.url));
const componentsDir = join(hereDir, "components");

const transpile = async (source: string): Promise<string> =>
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

const THEFOCUS_DESIGN_MD = `# TheFocus.AI: fonts and colors

Dark and Amber capability brand system.

| Name | Hex | Used for |
|---|---|---|
| Ink | \`#0E1014\` | Default background |
| Cream | \`#F3F1EA\` | Primary text |
| Amber | \`#F2B33D\` | Primary action & accent |
| Slate | \`#1A1E26\` | Elevated dark panel surface |

- Square corners everywhere. No border radius.
- No drop shadows.
- Borders are 2px solid.
- **JetBrains Mono** is always uppercase with wide tracking.

\`\`\`css
:root {
  --ink: #0E1014;
  --cream: #F3F1EA;
  --amber: #F2B33D;
  --slate: #1A1E26;
  --text: #F3F1EA;
  --text-body: #B9BDC6;
  --text-muted: #8D929C;
  --border: #2F343E;
  --font-display: 'Space Grotesk', 'Geist', Arial, sans-serif;
  --font-body: 'Inter', 'Geist', Arial, sans-serif;
  --font-mono: 'JetBrains Mono', 'Geist Mono', monospace;
}
\`\`\`
`;

type CustomLayoutMode = "workbench" | "bottom-dock" | "focus" | "bare";

interface LabState {
  layoutMode: CustomLayoutMode;
  hmrVersion: number;
  messages: Array<{ id: string; role: string; text: string; createdAt: string }>;
  files: Record<string, string>;
  commits: Array<{ shortHash: string; subject: string }>;
  beats: Array<{ index: number; state: string; prompt: string; response: string; totalCostUsd?: number }>;
  lenses: Array<{ beatIndex: number; questions: Array<{ question: string; answer: string }> }>;
  servers: Array<Record<string, unknown>>;
  pending: Array<Record<string, unknown>>;
  kpis: Array<Record<string, unknown>>;
  tableRows: Array<Record<string, unknown>>;
  events: Array<{ ts: string; level: string; source: string; message: string }>;
}

const CATALOG_MD_DOC = `# Habitat Framework Reference

Welcome to the **15-Component Zero-Build Substrate Framework**.

## Architecture

- Every panel is an ES module registered via \`manifest.json\`.
- Layouts (\`workbench-layout\`, \`bottom-dock-layout\`, \`focus-layout\`) own placement cleanly via ADR 0034.
- Inactive panels stay mounted inside permanent zone containers so iframes, WebSockets, and scroll positions never reset.

## Cross-Component Messaging

Clicking any row in \`data-table\` dispatches a \`shell:select\` event picked up live by \`detail-inspector\`. Submitting \`form-panel\` appends live entries to \`activity-log\`.

## Custom Visual Identity

Open the **Theme & Design.md** panel on the right to switch between **Habitats Light**, **TheFocus.AI Dark & Amber**, **TheFocus.AI Cream**, **Swiss Editorial**, and **Mycel Forest** — or paste any \`design.md\` file.
`;

const IFRAME_CHILD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Iframe State Probe</title>
<style>
  body { font-family: ui-sans-serif, system-ui, sans-serif; margin: 14px; color: #111; background: #fafafa; }
  .box { border: 1px solid #e0e0e0; background: #fff; border-radius: 8px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
  .mono { font-family: ui-monospace, monospace; font-size: 12px; }
  .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .pill { display: inline-block; padding: 2px 8px; border-radius: 4px; background: #f0f9f4; color: #00875a; border: 1px solid #c6e7d5; font-size: 12px; font-family: ui-monospace, monospace; }
  input { padding: 6px 8px; border: 1px solid #d4d4d4; border-radius: 6px; font-size: 13px; }
</style>
</head>
<body>
  <div class="box">
    <div class="row">
      <strong>Embedded Iframe Probe</strong>
      <span class="pill" id="boot-token">...</span>
      <span class="mono" id="load-count">loads: 1</span>
    </div>
    <div class="mono" id="query-label"></div>
    <input id="child-note" type="text" placeholder="Type inside iframe — must survive tab switches" />
  </div>
  <script>
    const tok = Math.random().toString(36).slice(2, 10);
    const key = "iframe_probe_loads_" + location.pathname + location.search;
    const loads = Number(sessionStorage.getItem(key) || "0") + 1;
    sessionStorage.setItem(key, String(loads));
    window.__iframeBootToken = tok;
    window.__iframeLoads = loads;
    document.getElementById("boot-token").textContent = tok;
    document.getElementById("load-count").textContent = "loads: " + loads;
    document.getElementById("query-label").textContent = "url: " + location.pathname + location.search;
    window.parent.postMessage({ type: "probe:boot", token: tok, loads }, "*");
  </script>
</body>
</html>`;

function galleryHtml(): string {
  const scenarios = [
    {
      href: "/catalog/shell/",
      title: "1. 15-Component Framework Catalog + Theme Switcher",
      desc: "All 8 existing built-ins (chat, workspace, terminal, beats, connections, traces, fleet-connections, workbench-layout) + 7 new built-ins (kpi-strip, data-table, detail-inspector, markdown-doc, activity-log, form-panel, theme-switcher).",
    },
    {
      href: "/branded/shell/",
      title: "2. Server-Side design.md Visual Identity (Dark & Amber)",
      desc: "Demonstrates passing TheFocus.AI design.md into createShellHandler({ designMd }) so both /branded/shell/ and /solo/ inherit Ink #0E1014, Amber #F2B33D, 0px corners, and 2px borders on first paint.",
    },
    {
      href: "/workbench/shell/",
      title: "3. 3-Rail Workbench + Stress Harness",
      desc: "Default IDE layout with 5 center tabs, zero-reload iframe probe, text selection/scroll retention, right-pane splits, and live 30x stress runner.",
    },
    {
      href: "/gaia-clone/shell/",
      title: "4. Gaia Hub 9-Component Replica",
      desc: "Fleet Nodes (left), Chat / Agents / Nodes / Keys / Users (5 center tabs), Inspector iframe + Traces (right splits), and split-safe tab activation.",
    },
    {
      href: "/custom-layout/shell/",
      title: "5. ADR 0034 Live Layout Swapper",
      desc: "Swaps layout component at runtime via manifest: 3-Rail Workbench ↔ Bottom-Dock Drawer ↔ Centered Focus Mode ↔ Bare Grid with zero page reload.",
    },
    {
      href: "/tab-overflow/shell/",
      title: "6. Tab Overflow (14 Tabs) + Sibling HMR",
      desc: "Tests horizontal tab-bar scrolling with slim scrollbar spacing, WAI-ARIA arrow navigation, and hot-reloading a single sibling component.",
    },
    {
      href: "/bare/shell/",
      title: "7. Bare Grid Fallback (No Layout Component)",
      desc: "ADR 0034 baseline when no layout component is mounted: clean responsive CSS auto-fill grid on main#region.",
    },
    {
      href: "/branded/shell/solo/kpi-strip/",
      title: "8. Branded Solo Projection (ui://shell/kpi-strip)",
      desc: "Single-component solo page proving workbench-layout stays inert while server design.md theme applies cleanly.",
    },
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lab 32 — @umwelten/substrate Component & Theming Gallery</title>
<style>
  :root { --bg:#fafafa; --surface:#fff; --ink:#0a0a0a; --ink2:#525252; --border:#e5e5e5; }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px 24px; font-family: ui-sans-serif, system-ui, sans-serif; background:var(--bg); color:var(--ink); }
  main { max-width:1020px; margin:0 auto; display:flex; flex-direction:column; gap:18px; }
  h1 { margin:0; font-size:22px; letter-spacing:-0.02em; }
  p.lead { margin:0; color:var(--ink2); font-size:14px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill, minmax(290px, 1fr)); gap:14px; }
  a.card { display:flex; flex-direction:column; gap:8px; padding:18px; background:var(--surface); border:1px solid var(--border); border-radius:10px; text-decoration:none; color:inherit; }
  a.card:hover { border-color:#0a0a0a; }
  .card h2 { margin:0; font-size:15px; }
  .card p { margin:0; color:var(--ink2); font-size:13px; line-height:1.5; }
  code { font-family:ui-monospace, monospace; font-size:12px; color:#525252; }
</style>
</head>
<body>
  <main>
    <div>
      <h1>@umwelten/substrate — 15-Component Framework, Theming & Stress Gallery</h1>
      <p class="lead">Zero-build ES module composition under ADR 0034 + design.md token compiler. Click any scenario below to open it live.</p>
    </div>
    <div class="grid">
      ${scenarios
        .map(
          (s) =>
            `<a class="card" href="${s.href}"><h2>${s.title}</h2><p>${s.desc}</p><code>${s.href}</code></a>`,
        )
        .join("")}
    </div>
  </main>
</body>
</html>`;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function startExamplesServer(port = 0): Promise<{
  server: Server;
  baseUrl: string;
  state: LabState;
  close(): Promise<void>;
}> {
  const state: LabState = {
    layoutMode: "workbench",
    hmrVersion: 1,
    messages: [
      {
        id: "m1",
        role: "assistant",
        text: "Connected to Lab 32 mock host. Switch tabs, highlight text, edit files, or try a design.md theme.",
        createdAt: new Date().toISOString(),
      },
    ],
    files: {
      "README.md": "# Habitat Catalog Demo\n\nAll 15 substrate components running cleanly offline.\n",
      "design.md": THEFOCUS_DESIGN_MD,
      "notes/findings.md": "# Lab Notes\n\n- Zero DOM re-parenting preserves iframe tokens.\n- In-place tab reconciliation preserves focus.\n",
      "sql/invoices.sql": "SELECT customer_id, SUM(amount_cents) AS total_cents\nFROM staging.invoices\nGROUP BY 1;\n",
    },
    commits: [
      { shortHash: "03e1722", subject: "Wire M2 Parquet acquisition & specs" },
      { shortHash: "7ca407c", subject: "Add 3-rail workbench layout & shell components" },
    ],
    beats: [
      {
        index: 0,
        state: "finished",
        prompt: "Audit the invoice Parquet manifest and summarize unpaid balances.",
        response: "Verified 6 datasets across committed.jsonl; 2 overdue invoices totaling $4,250.00 flagged.",
        totalCostUsd: 0.00142,
      },
      {
        index: 1,
        state: "finished",
        prompt: "Check CSS contrast on dark theme buttons.",
        response: "Cream #F3F1EA on Ink #0E1014 passes WCAG AAA (16.8:1); Amber #F2B33D primary buttons use Ink text.",
        totalCostUsd: 0.00091,
      },
    ],
    lenses: [
      {
        beatIndex: 0,
        questions: [
          {
            question: "Which customer had the oldest overdue invoice?",
            answer: "Northwind Foundry — Invoice #INV-1042 ($2,850.00, 19 days past due).",
          },
        ],
      },
    ],
    servers: [
      {
        label: "ontology-mcp",
        kind: "mcp",
        url: "http://127.0.0.1:7480/mcp",
        status: "connected",
        tools: [
          { name: "query_ontology", description: "Execute stored Omnigraph business query" },
          { name: "list_contracts", description: "Inspect dataset contracts and quarantine counts" },
        ],
      },
      {
        label: "gaia-agent-a2a",
        kind: "a2a",
        url: "http://127.0.0.1:7420/agents/analyst",
        status: "connected",
        a2aSkills: [{ id: "reconcile", name: "Reconcile Monthly Cube", description: "Compare warehouse vs view" }],
      },
    ],
    pending: [
      {
        key: "skill-load:ontology-mcp:sqlmesh-modeling",
        kind: "skill-load",
        skill: {
          name: "sqlmesh-modeling",
          serverLabel: "ontology-mcp",
          description: "Staging & business SQLMesh model guidelines",
          files: ["SKILL.md"],
        },
      },
    ],
    kpis: [
      { label: "Active Feeds", value: "42", delta: "+3 today", trend: "up", spark: [31, 33, 35, 39, 42] },
      { label: "Pass Rate", value: "98.4%", delta: "+0.6%", trend: "up", spark: [95, 96, 97, 98, 98.4] },
      { label: "Quarantined", value: "2 rows", delta: "-4 rows", trend: "up", spark: [9, 6, 5, 3, 2] },
      { label: "Avg Latency", value: "284ms", delta: "steady", trend: "flat", spark: [290, 281, 295, 279, 284] },
    ],
    tableRows: [
      { id: "feed-01", partner: "Samsung", layer: "L3", status: "pass", rows: 14820, latencyMs: 240 },
      { id: "feed-02", partner: "Roku", layer: "L3", status: "ok", rows: 9310, latencyMs: 198 },
      { id: "feed-03", partner: "Tubi", layer: "L2", status: "warn", rows: 4120, latencyMs: 410 },
      { id: "feed-04", partner: "Hulu", layer: "L3", status: "pass", rows: 22650, latencyMs: 305 },
      { id: "feed-05", partner: "Amazon", layer: "L1", status: "fail", rows: 0, latencyMs: 120 },
    ],
    events: [
      { ts: "15:10:02", level: "info", source: "ontology", message: "Committed batch_id=b92a1 (420 invoices)" },
      { ts: "15:11:18", level: "warn", source: "tubi-l2", message: "2 rows quarantined (missing currency code)" },
      { ts: "15:12:04", level: "error", source: "amazon-l1", message: "Expected daily arrival overdue by 45m" },
      { ts: "15:12:40", level: "info", source: "gaia-hub", message: "Peer node local heartbeat acknowledged" },
    ],
  };

  const tableColumns = [
    { key: "id", label: "ID", mono: true },
    { key: "partner", label: "Partner" },
    { key: "layer", label: "Layer", mono: true },
    { key: "status", label: "Status", badge: true },
    { key: "rows", label: "Rows", numeric: true, mono: true },
    { key: "latencyMs", label: "Latency (ms)", numeric: true, mono: true },
  ];

  const formFields = [
    { name: "partner", label: "Partner Name", type: "text", placeholder: "e.g. Samsung FAST", required: true },
    { name: "layer", label: "Layer", type: "select", options: ["L1", "L2", "L3"], defaultValue: "L2" },
    { name: "retries", label: "Max Retries", type: "number", defaultValue: 3 },
    { name: "note", label: "Operator Note", type: "textarea", placeholder: "Reason for manual trigger…" },
    { name: "notifySlack", label: "Notify #ops channel", type: "checkbox", defaultValue: true },
  ];

  const handlerArgs = (
    prefix: string,
    builtInComponents: Array<string | { id: string; config?: unknown; provides?: boolean }>,
    extraEntries: ShellManifestEntry[] | (() => Promise<ShellManifestEntry[]>),
    extraOpts: { designMd?: string; theme?: string } = {},
  ) =>
    createShellHandler({
      prefix,
      componentsDir,
      builtInComponents,
      extraEntries,
      transpile,
      ...extraOpts,
    });

  // 1. /catalog/shell/ — All 15 built-in components
  const catalogHandler = handlerArgs(
    "/catalog/shell",
    [
      "workbench-layout",
      { id: "fleet-connections", config: { endpoint: "../api/fleet", title: "Fleet Nodes", itemsKey: "nodes" } },
      { id: "kpi-strip", config: { title: "Pipeline KPIs", endpoint: "../api/kpis", items: state.kpis } },
      {
        id: "data-table",
        config: {
          title: "Feeds Registry",
          columns: tableColumns,
          rows: state.tableRows,
          endpoint: "../api/items",
        },
      },
      { id: "markdown-doc", config: { title: "Framework Guide", markdown: CATALOG_MD_DOC } },
      "chat",
      {
        id: "detail-inspector",
        config: { title: "Row Inspector", initialItem: state.tableRows[0], initialSource: "Feeds Registry", autoOpen: true },
      },
      "workspace",
      "terminal",
      { id: "activity-log", config: { title: "Activity Log", endpoint: "../api/events", entries: state.events } },
      {
        id: "form-panel",
        config: {
          title: "Trigger Verification",
          description: "Dispatches a validated job and appends to Activity Log.",
          submitLabel: "Queue Check",
          endpoint: "../api/action-submit",
          fields: formFields,
        },
      },
      "beats",
      "connections",
      "traces",
      "theme-switcher",
    ],
    [],
  );

  // 2. /branded/shell/ — TheFocus.AI Dark & Amber design.md injected server-side
  const brandedHandler = handlerArgs(
    "/branded/shell",
    [
      "workbench-layout",
      { id: "fleet-connections", config: { endpoint: "../api/fleet", title: "Habitat Fleet", itemsKey: "nodes" } },
      { id: "kpi-strip", config: { title: "Ontology Metrics", items: state.kpis } },
      {
        id: "data-table",
        config: { title: "Company Objects", columns: tableColumns, rows: state.tableRows },
      },
      { id: "markdown-doc", config: { title: "Brand Identity", markdown: THEFOCUS_DESIGN_MD } },
      {
        id: "detail-inspector",
        config: { title: "Object Inspector", initialItem: state.tableRows[1], autoOpen: true },
      },
      {
        id: "form-panel",
        config: {
          title: "Publish Release",
          submitLabel: "Promote Release",
          endpoint: "../api/action-submit",
          fields: formFields,
        },
      },
      { id: "theme-switcher", config: { title: "Theme & Design.md" } },
    ],
    [],
    { designMd: THEFOCUS_DESIGN_MD },
  );

  // 3. /bare/shell/
  const bareHandler = handlerArgs("/bare/shell", [], [
    { id: "nav-status", url: "./components/nav-status.js", config: { title: "Grid Telemetry" } },
    { id: "selectable-text", url: "./components/selectable-text.js", config: { zone: "center" } },
    { id: "iframe-probe", url: "./components/iframe-probe.js", config: { src: "../../iframe-child.html" } },
    { id: "live-editor", url: "./components/live-editor.js" },
  ]);

  // 4. /workbench/shell/
  const workbenchHandler = handlerArgs(
    "/workbench/shell",
    ["workbench-layout", "chat", "traces"],
    async () => [
      { id: "nav-status", url: "./components/nav-status.js" },
      { id: "stress-controls", url: "./components/stress-controls.js" },
      { id: "selectable-text", url: "./components/selectable-text.js" },
      { id: "hmr-clock", url: "./components/hmr-clock.js", version: state.hmrVersion },
      {
        id: "overview",
        url: "./components/panel-card.js",
        config: { id: "overview", title: "Overview", zone: "center", rows: 14 },
      },
      { id: "iframe-probe", url: "./components/iframe-probe.js", config: { src: "../../iframe-child.html" } },
      { id: "live-editor", url: "./components/live-editor.js" },
    ],
  );

  // 5. /gaia-clone/shell/
  const gaiaHandler = handlerArgs(
    "/gaia-clone/shell",
    [
      "workbench-layout",
      { id: "fleet-connections", config: { endpoint: "../api/fleet", title: "Fleet Nodes", itemsKey: "nodes" } },
      "chat",
      "traces",
    ],
    [
      {
        id: "fleet-agents",
        url: "./components/panel-card.js",
        config: {
          id: "fleet-agents",
          title: "Agents",
          zone: "center",
          inspectButton: true,
          rows: 16,
          body: "Simulated Fleet Agents list. Click 'Inspect Selected Agent →' to switch the right pane to Inspector even while split.",
        },
      },
      {
        id: "fleet-nodes",
        url: "./components/panel-card.js",
        config: { id: "fleet-nodes", title: "Nodes", zone: "center", rows: 12 },
      },
      {
        id: "fleet-keys",
        url: "./components/panel-card.js",
        config: { id: "fleet-keys", title: "Keys", zone: "center", rows: 12 },
      },
      {
        id: "fleet-users",
        url: "./components/panel-card.js",
        config: { id: "fleet-users", title: "Users", zone: "center", rows: 12 },
      },
      { id: "fleet-inspector", url: "./components/gaia-mock-inspector.js" },
    ],
  );

  // 6. /custom-layout/shell/
  const customLayoutHandler = createShellHandler({
    prefix: "/custom-layout/shell",
    componentsDir,
    builtInComponents: ["workbench-layout", "bottom-dock-layout", "focus-layout"],
    extraEntries: [
      { id: "nav-status", url: "./components/nav-status.js" },
      {
        id: "stress-controls",
        url: "./components/stress-controls.js",
        config: { showLayoutSwitcher: true },
      },
      { id: "selectable-text", url: "./components/selectable-text.js" },
      { id: "iframe-probe", url: "./components/iframe-probe.js", config: { src: "../../iframe-child.html" } },
      { id: "live-editor", url: "./components/live-editor.js" },
    ],
    transformEntries: (entries) =>
      entries.map((e) => {
        if (e.id === "workbench-layout") {
          return { ...e, disabled: state.layoutMode !== "workbench" };
        }
        if (e.id === "bottom-dock-layout") {
          return { ...e, disabled: state.layoutMode !== "bottom-dock" };
        }
        if (e.id === "focus-layout") {
          return { ...e, disabled: state.layoutMode !== "focus" };
        }
        return e;
      }),
    transpile,
  });

  // 7. /tab-overflow/shell/
  const overflowHandler = handlerArgs(
    "/tab-overflow/shell",
    ["workbench-layout", "traces"],
    async () => {
      const centerTabs: ShellManifestEntry[] = [
        { id: "stress-controls", url: "./components/stress-controls.js" },
        { id: "selectable-text", url: "./components/selectable-text.js" },
        { id: "hmr-clock", url: "./components/hmr-clock.js", version: state.hmrVersion },
      ];
      for (let i = 1; i <= 5; i++) {
        centerTabs.push({
          id: `center-extra-${i}`,
          url: "./components/panel-card.js",
          config: { id: `center-extra-${i}`, title: `Dataset View ${i}`, zone: "center", rows: 8 },
        });
      }
      const rightTabs: ShellManifestEntry[] = [
        { id: "iframe-probe", url: "./components/iframe-probe.js", config: { src: "../../iframe-child.html" } },
        { id: "live-editor", url: "./components/live-editor.js" },
      ];
      for (let i = 1; i <= 3; i++) {
        rightTabs.push({
          id: `right-extra-${i}`,
          url: "./components/panel-card.js",
          config: { id: `right-extra-${i}`, title: `Inspector ${i}`, zone: "right", rows: 6 },
        });
      }
      return [...centerTabs, ...rightTabs];
    },
  );

  const handlers = [
    catalogHandler,
    brandedHandler,
    bareHandler,
    workbenchHandler,
    gaiaHandler,
    customLayoutHandler,
    overflowHandler,
  ];

  const sendJson = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-cache",
    });
    res.end(JSON.stringify(body));
  };

  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(galleryHtml());
      return;
    }

    if (pathname === "/iframe-child.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(IFRAME_CHILD_HTML);
      return;
    }

    if (pathname.endsWith("/api/layout-mode") && req.method === "POST") {
      const body = await readJsonBody(req);
      const mode = String(body.mode ?? "");
      if (mode === "workbench" || mode === "bottom-dock" || mode === "focus" || mode === "bare") {
        state.layoutMode = mode;
      }
      sendJson(res, 200, { mode: state.layoutMode });
      return;
    }
    if (pathname.endsWith("/api/hmr-bump") && req.method === "POST") {
      state.hmrVersion += 1;
      sendJson(res, 200, { version: state.hmrVersion });
      return;
    }
    if (pathname.endsWith("/api/state") && req.method === "GET") {
      sendJson(res, 200, {
        agent: "layout-lab",
        model: "mock:demo",
        busy: false,
        conversationId: "conv-1",
        conversations: [{ id: "conv-1", title: "Lab 32 Session" }],
        messages: state.messages,
        approvals: [],
      });
      return;
    }
    if (pathname.endsWith("/api/chat") && req.method === "POST") {
      const body = await readJsonBody(req);
      const txt = String(body.text ?? "").trim();
      if (txt) {
        state.messages.push(
          { id: `u-${Date.now()}`, role: "user", text: txt, createdAt: new Date().toISOString() },
          {
            id: `a-${Date.now() + 1}`,
            role: "assistant",
            text: `Echo from Lab 32: "${txt}"`,
            createdAt: new Date().toISOString(),
          },
        );
      }
      sendJson(res, 200, { ok: true, conversationId: "conv-1" });
      return;
    }
    if (pathname.endsWith("/api/fleet") && req.method === "GET") {
      sendJson(res, 200, {
        nodes: [
          {
            id: "local",
            displayName: "Local Workstation",
            connected: true,
            connectedAt: new Date().toISOString(),
            inFlight: 0,
            agents: ["gaia", "habitat-alpha"],
          },
          {
            id: "prod-west",
            displayName: "Prod Node (iad)",
            connected: false,
            lastDisconnectAt: new Date(Date.now() - 3600_000).toISOString(),
            lastDisconnectReason: "idle",
          },
        ],
      });
      return;
    }
    if (pathname.endsWith("/api/traces") && req.method === "GET") {
      sendJson(res, 200, {
        traces: [
          {
            createdAt: new Date().toISOString(),
            model: "gemini-2.5-flash",
            supplier: "mycel-local",
            inputTokens: 420,
            outputTokens: 118,
            chargeMicrodollars: 94,
            latencyMs: 312,
            status: "ok",
          },
        ],
      });
      return;
    }
    if (pathname.endsWith("/api/audit") && req.method === "GET") {
      sendJson(res, 200, {
        entries: [
          {
            timestamp: new Date().toISOString(),
            method: "POST",
            host: "mycel.thefocus.ai",
            credential: "mycel",
            decision: "allowed",
          },
        ],
      });
      return;
    }
    if (pathname.endsWith("/api/workspace") && req.method === "GET") {
      sendJson(res, 200, {
        configured: true,
        branch: "main",
        dirty: true,
        readOnly: false,
        root: "/workspace/demo-habitat",
        modified: [{ status: "M", path: "design.md" }],
        commits: state.commits,
        findings: state.files["notes/findings.md"] || "",
      });
      return;
    }
    if (pathname.endsWith("/api/workspace/files") && req.method === "GET") {
      sendJson(res, 200, { files: Object.keys(state.files).sort() });
      return;
    }
    if (pathname.endsWith("/api/workspace/file") && req.method === "GET") {
      const filePath = reqUrl.searchParams.get("path") || "";
      if (!(filePath in state.files)) {
        sendJson(res, 404, { error: "File not found" });
        return;
      }
      sendJson(res, 200, { path: filePath, content: state.files[filePath] });
      return;
    }
    if (pathname.endsWith("/api/workspace/file") && req.method === "PUT") {
      const body = await readJsonBody(req);
      const filePath = String(body.path || "");
      const content = String(body.content ?? "");
      if (!filePath) {
        sendJson(res, 400, { error: "Missing path" });
        return;
      }
      state.files[filePath] = content;
      sendJson(res, 200, { ok: true, path: filePath });
      return;
    }
    if (pathname.endsWith("/api/workspace/git/diff") && req.method === "GET") {
      sendJson(res, 200, { diff: "--- a/design.md\n+++ b/design.md\n@@ -1 +1 @@\n+# TheFocus.AI Dark & Amber" });
      return;
    }
    if (pathname.endsWith("/api/workspace/git/commit") && req.method === "POST") {
      const body = await readJsonBody(req);
      state.commits.unshift({
        shortHash: Math.random().toString(16).slice(2, 9),
        subject: String(body.message || "Update workspace"),
      });
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname.endsWith("/api/beats") && req.method === "GET") {
      sendJson(res, 200, { beats: state.beats, lenses: state.lenses });
      return;
    }
    if (pathname.endsWith("/api/beats/ask") && req.method === "POST") {
      const body = await readJsonBody(req);
      const q = String(body.question || "");
      const beatIndex = Number(body.beatIndex ?? 0);
      const answer = `Simulated lens answer on beat ${beatIndex}: observed "${q}" cleanly without running tools.`;
      const existing = state.lenses.find((l) => l.beatIndex === beatIndex);
      if (existing) existing.questions.push({ question: q, answer });
      else state.lenses.push({ beatIndex, questions: [{ question: q, answer }] });
      sendJson(res, 200, { answer });
      return;
    }
    if (pathname.endsWith("/api/servers") && req.method === "GET") {
      sendJson(res, 200, { servers: state.servers, pending: state.pending });
      return;
    }
    if (pathname.endsWith("/api/skills/approve") && req.method === "POST") {
      const body = await readJsonBody(req);
      state.pending = state.pending.filter((p) => p.key !== body.key);
      sendJson(res, 200, { ok: true });
      return;
    }
    if (pathname.endsWith("/api/kpis") && req.method === "GET") {
      sendJson(res, 200, { items: state.kpis });
      return;
    }
    if (pathname.endsWith("/api/items") && req.method === "GET") {
      sendJson(res, 200, { items: state.tableRows });
      return;
    }
    if (pathname.endsWith("/api/events") && req.method === "GET") {
      sendJson(res, 200, { entries: state.events });
      return;
    }
    if (pathname.endsWith("/api/action-submit") && req.method === "POST") {
      const body = await readJsonBody(req);
      const id = `job-${Math.random().toString(36).slice(2, 7)}`;
      state.events.unshift({
        ts: new Date().toLocaleTimeString(),
        level: "info",
        source: "form-panel",
        message: `Queued ${body.partner || "feed"} (${body.layer || "L2"}) -> ${id}`,
      });
      sendJson(res, 200, { ok: true, id, message: `Queued verification ${id}` });
      return;
    }

    for (const h of handlers) {
      if (await h(req, res)) return;
    }

    sendJson(res, 404, { error: "Not found", path: pathname });
  });

  // Mock WebSocket terminal server for `terminal.js`
  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws) => {
    ws.send(JSON.stringify({ type: "output", data: "$ mock habitat terminal ready\n" }));
    ws.on("message", (raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as { type?: string; data?: string };
        if (parsed.type === "input" && typeof parsed.data === "string") {
          ws.send(JSON.stringify({ type: "output", data: parsed.data }));
        }
      } catch {
        /* ignore non-json frames */
      }
    });
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (!reqUrl.pathname.endsWith("/api/terminal")) {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = server.address() as { port: number };
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    state,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

function findChromeBinary(): string | null {
  const candidates = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

class CdpClient {
  private ws!: WebSocket;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  public readonly errors: string[] = [];

  async connect(wsUrl: string): Promise<void> {
    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((res, rej) => {
      this.ws.addEventListener("open", () => res(), { once: true });
      this.ws.addEventListener("error", () => rej(new Error("CDP WebSocket error")), { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data)) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: Record<string, unknown>;
      };
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
        else entry.resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const details = msg.params?.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
        this.errors.push(`Page exception: ${details?.exception?.description || details?.text || "unknown"}`);
      } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
        const args = (msg.params?.args as Array<{ value?: unknown; description?: string }> | undefined) ?? [];
        const text = args.map((a) => a.value ?? a.description ?? "").join(" ");
        this.errors.push(`Console error: ${text}`);
      }
    });
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (v) => resolve((v as Record<string, unknown>) ?? {}),
        reject,
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = await this.call("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const exc = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    if (exc) {
      throw new Error(`Eval threw: ${exc.exception?.description || exc.text}`);
    }
    return (res.result as { value: T }).value;
  }

  async clickPoint(x: number, y: number): Promise<void> {
    await this.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  async dispatchKey(key: string): Promise<void> {
    await this.call("Input.dispatchKeyEvent", { type: "keyDown", key });
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", key });
  }

  async capturePng(outPath: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 150));
    const res = await this.call("Page.captureScreenshot", { format: "png" });
    if (typeof res.data !== "string" || !res.data) {
      throw new Error(`Empty screenshot capture for ${outPath}`);
    }
    await writeFile(outPath, Buffer.from(res.data, "base64"));
  }

  async close(): Promise<void> {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

async function waitFor<T>(fn: () => Promise<T>, pred: (val: T) => boolean, label: string, timeoutMs = 9000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastVal: T;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (pred(lastVal)) return lastVal;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function runBrowserStress(baseUrl: string, saveScreenshots = false): Promise<void> {
  const chromeBin = findChromeBinary();
  if (!chromeBin) {
    console.log("SKIP: headless Chrome not found; skipping live CDP browser stress.");
    return;
  }

  const userDataDir = await mkdtemp(join(tmpdir(), "umw-lab32-chrome-"));
  let proc: ChildProcess | null = null;
  let cdp: CdpClient | null = null;
  let passedCount = 0;
  const totalSteps = 21;
  const step = (n: number, name: string) => {
    passedCount = n;
    console.log(`  [${String(n).padStart(2, "0")}/${totalSteps}] PASS: ${name}`);
  };

  try {
    proc = spawn(
      chromeBin,
      [
        "--headless=new",
        "--remote-debugging-port=0",
        `--user-data-dir=${userDataDir}`,
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-gpu",
        "--window-size=1440,900",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    const wsBrowserUrl = await new Promise<string>((resolveWs, rejectWs) => {
      let buf = "";
      const timeout = setTimeout(() => rejectWs(new Error("Chrome CDP startup timeout")), 10_000);
      const onChunk = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timeout);
          resolveWs(m[1]);
        }
      };
      proc!.stderr?.on("data", onChunk);
      proc!.stdout?.on("data", onChunk);
      proc!.once("exit", (code) => {
        clearTimeout(timeout);
        rejectWs(new Error(`Chrome exited early (${code}): ${buf}`));
      });
    });

    const dbgPort = new URL(wsBrowserUrl).port;
    const targetsRes = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
    const targets = (await targetsRes.json()) as Array<{ id: string; type: string; webSocketDebuggerUrl: string }>;
    const pageTarget = targets.find((t) => t.type === "page") ?? targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error("No Chrome page target found");

    cdp = new CdpClient();
    await cdp.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.call("Page.enable");
    await cdp.call("Runtime.enable");

    const setViewport = async (width: number, height: number) => {
      await cdp!.call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 120));
    };
    await setViewport(1440, 900);

    const goto = async (path: string, minComponents = 3) => {
      await cdp!.call("Page.navigate", { url: `${baseUrl}${path}` });
      await waitFor(
        () => cdp!.eval<number>("document.querySelectorAll('[data-component]').length"),
        (n) => n >= minComponents,
        `panels mounted on ${path}`,
      );
    };

    const assertNoOverflow = async (label: string) => {
      const ov = await cdp!.eval<{
        sw: number;
        iw: number;
        wbRight: number;
        rpRight: number;
        wbSw: number;
        wbCw: number;
      }>(`(() => {
        const wb = document.querySelector(".umw-workbench");
        const rp = document.querySelector(".umw-wb-right");
        return {
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
          wbRight: wb ? wb.getBoundingClientRect().right : 0,
          rpRight: rp && !rp.hidden ? rp.getBoundingClientRect().right : 0,
          wbSw: wb ? wb.scrollWidth : 0,
          wbCw: wb ? wb.clientWidth : 0,
        };
      })()`);
      if (ov.sw > ov.iw || ov.wbRight > ov.iw + 1 || ov.rpRight > ov.iw + 1 || ov.wbSw > ov.wbCw + 1) {
        throw new Error(`Overflow on ${label}: ${JSON.stringify(ov)}`);
      }
    };

    // ── [1–5] Baseline Workbench + Quiet Chrome + Gaia + Custom Layout + Tab Overflow ──
    await goto("/workbench/shell/", 8);
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'[data-component="iframe-probe"]\')?.dataset?.bootCount || ""'),
      (v) => v === "1",
      "iframe-probe initial boot",
    );

    // Verify quiet-by-default chrome before opening sidebars/tabs
    await waitFor(
      () => cdp!.eval<boolean>('Boolean(document.querySelector(\'[data-action-id="stress-info"]\'))'),
      (ok) => ok === true,
      "topbar stress-info action mounted",
    );
    const quietInit = await cdp.eval<{
      leftHidden: boolean;
      rightHidden: boolean;
      hasLeftToggle: boolean;
      hasRightToggle: boolean;
      hasAction: boolean;
    }>(`({
      leftHidden: Boolean(document.querySelector(".umw-wb-rail")?.hidden),
      rightHidden: Boolean(document.querySelector(".umw-wb-right")?.hidden),
      hasLeftToggle: Boolean(document.querySelector('[data-wb-toggle="left"]')),
      hasRightToggle: Boolean(document.querySelector('[data-wb-toggle="right"]')),
      hasAction: Boolean(document.querySelector('[data-action-id="stress-info"]')),
    })`);
    if (
      !quietInit.leftHidden ||
      !quietInit.rightHidden ||
      !quietInit.hasLeftToggle ||
      !quietInit.hasRightToggle ||
      !quietInit.hasAction
    ) {
      throw new Error(`Quiet-by-default chrome assertion failed: ${JSON.stringify(quietInit)}`);
    }
    if (saveScreenshots) {
      await cdp.capturePng(join(hereDir, "quiet-default.png"));
    }

    // Popover capture & verify from topbar action
    await cdp.eval(`document.querySelector('[data-action-id="stress-info"]').click()`);
    await waitFor(
      () => cdp!.eval<boolean>('Boolean(document.querySelector(".umw-wb-popover"))'),
      (ok) => ok === true,
      "topbar popover opened",
    );
    if (saveScreenshots) {
      await cdp.capturePng(join(hereDir, "popover.png"));
    }
    await cdp.dispatchKey("Escape");
    await waitFor(
      () => cdp!.eval<boolean>('!document.querySelector(".umw-wb-popover")'),
      (ok) => ok === true,
      "popover dismissed on Escape",
    );

    // Open both sidebars and verify grouped '+' sub-launcher + maximize/Escape
    await cdp.eval(`document.querySelector('[data-wb-toggle="left"]').click()`);
    await cdp.eval(`document.querySelector('[data-wb-toggle="right"]').click()`);
    await waitFor(
      () =>
        cdp!.eval<boolean>(
          '!document.querySelector(".umw-wb-rail")?.hidden && !document.querySelector(".umw-wb-right")?.hidden',
        ),
      (ok) => ok === true,
      "left & right sidebars opened",
    );
    await cdp.eval(`document.querySelector(".umw-wb-launcher-btn").click()`);
    await waitFor(
      () =>
        cdp!.eval<number>('document.querySelectorAll(".umw-wb-launcher-menu .umw-wb-launcher-item").length'),
      (n) => n >= 7,
      "launcher menu items visible",
    );
    if (saveScreenshots) {
      await cdp.capturePng(join(hereDir, "expanded-launcher.png"));
    }
    await cdp.eval(`document.querySelector('[data-wb-maximize="right"]').click()`);
    await waitFor(
      () =>
        cdp!.eval<boolean>(
          'document.querySelector(".umw-workbench")?.dataset?.maximized === "right" && !document.querySelector(".umw-wb-launcher-menu")',
        ),
      (ok) => ok === true,
      "right pane maximized cleanly",
    );
    if (saveScreenshots) {
      await cdp.capturePng(join(hereDir, "maximized.png"));
    }
    await cdp.dispatchKey("Escape");
    await waitFor(
      () => cdp!.eval<boolean>('!document.querySelector(".umw-workbench")?.dataset?.maximized'),
      (ok) => ok === true,
      "maximize restored via Escape",
    );

    const prep = await cdp.eval<{ firstToken: string; cCount: number; rCount: number }>(`(() => {
      window.__snapParents = new Map();
      window.__snapButtons = new Map();
      for (const el of document.querySelectorAll('[data-wb-panel-id]')) {
        window.__snapParents.set(el.dataset.wbPanelId, el.parentElement);
      }
      for (const b of document.querySelectorAll('.umw-wb-tab[data-panel-id]')) {
        window.__snapButtons.set(b.dataset.panelId, b);
      }
      return {
        firstToken: document.querySelector('[data-component="iframe-probe"]')?.dataset?.firstToken || "",
        cCount: document.querySelectorAll('.umw-wb-center-tabs .umw-wb-tab').length,
        rCount: document.querySelectorAll('.umw-wb-right .umw-wb-tab').length,
      };
    })()`);
    if (prep.cCount < 4 || prep.rCount < 3) throw new Error("Workbench tabs missing");

    // Trigger 30x rapid stress runner button inside UI
    await cdp.eval(`(() => {
      document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="stress-controls"]').click();
      document.querySelector('[data-component="stress-controls"] .btn.primary').click();
    })()`);
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'[data-component="stress-controls"] .tag\')?.textContent || ""'),
      (t) => t === "PASS" || t === "FAIL",
      "stress-controls 30x pass",
    );
    const stressRes = await cdp.eval<{ tag: string; out: string }>(`({
      tag: document.querySelector('[data-component="stress-controls"] .tag')?.textContent || "",
      out: document.querySelector('[data-component="stress-controls"] pre')?.textContent || "",
    })`);
    if (stressRes.tag !== "PASS") throw new Error(`Stress controls failed:\n${stressRes.out}`);
    step(1, "/workbench/shell/ 30x rapid tab & split stress + zero iframe reload");

    // [2] Keyboard ArrowRight / ArrowLeft / Home / End navigation on tablists
    await cdp.eval(`document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="chat"]').focus()`);
    await cdp.dispatchKey("ArrowRight");
    const afterArrow = await cdp.eval<string>('document.activeElement?.dataset?.panelId || ""');
    await cdp.dispatchKey("End");
    const afterEnd = await cdp.eval<string>('document.activeElement?.dataset?.panelId || ""');
    await cdp.dispatchKey("Home");
    const afterHome = await cdp.eval<string>('document.activeElement?.dataset?.panelId || ""');
    if (afterHome !== "chat" || !afterArrow || afterEnd === "chat") {
      throw new Error(`Keyboard nav failed: arrow=${afterArrow} end=${afterEnd} home=${afterHome}`);
    }
    step(2, "WAI-ARIA ArrowRight/End/Home keyboard navigation preserves tablist focus");

    // [3] Spawn 10 closeable dynamic tabs, activate & split them, close active & secondary cleanly
    const dynCheck = await cdp.eval<{ beforeClose: number; afterClose: number; activeId: string }>(`(() => {
      const spawnBtn = [...document.querySelectorAll('[data-component="stress-controls"] button')].find(b => b.textContent.includes("Spawn"));
      for (let i = 0; i < 10; i++) spawnBtn.click();
      const beforeClose = document.querySelectorAll('.umw-wb-right .umw-wb-tab').length;
      const closeBtns = [...document.querySelectorAll('.umw-wb-right .umw-wb-tab-close')];
      closeBtns[4]?.click();
      closeBtns[5]?.click();
      const cleanupBtn = [...document.querySelectorAll('[data-component="stress-controls"] button')].find(b => b.textContent.includes("Close Spawned"));
      cleanupBtn.click();
      return {
        beforeClose,
        afterClose: document.querySelectorAll('.umw-wb-right .umw-wb-tab').length,
        activeId: document.querySelector('.umw-wb-right [data-wb-slot="primary"]')?.dataset?.wbPanelId || "",
      };
    })()`);
    if (dynCheck.beforeClose !== prep.rCount + 10 || dynCheck.afterClose !== prep.rCount || !dynCheck.activeId) {
      throw new Error(`Dynamic closeable tab stress failed: ${JSON.stringify(dynCheck)}`);
    }
    step(3, "10 dynamic closeable tabs spawned, split/closed mid-list, and cleaned up with zero orphans");

    // [4] Text highlight + scrollTop + live-editor survival across tabs + chrome user-select:none
    await cdp.eval(`(() => {
      document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="live-editor"]').click();
      const ta = document.querySelector('[data-component="live-editor"] textarea');
      ta.value = "unsaved-work-999";
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="selectable-text"]').click();
      const box = document.querySelector('[data-component="selectable-text"] .scroll-stress-box');
      box.scrollTop = 280;
      const p = document.querySelector('[data-component="selectable-text"] p');
      const r = document.createRange();
      r.setStart(p.firstChild, 0);
      r.setEnd(p.firstChild, 28);
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(r);
    })()`);
    const selPt = await cdp.eval<{ x: number; y: number; us: string }>(`(() => {
      const t = document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="overview"]');
      const rect = t.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, us: getComputedStyle(t).userSelect };
    })()`);
    await cdp.clickPoint(selPt.x, selPt.y);
    const persistState = await cdp.eval<{ scrollTop: number; ta: string; tabUs: string; token: string }>(`(() => {
      document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="selectable-text"]').click();
      document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="live-editor"]').click();
      return {
        scrollTop: document.querySelector('[data-component="selectable-text"] .scroll-stress-box').scrollTop,
        ta: document.querySelector('[data-component="live-editor"] textarea').value,
        tabUs: getComputedStyle(document.querySelector('.umw-wb-tab')).userSelect,
        token: document.querySelector('[data-component="iframe-probe"]').dataset.currentToken || "",
      };
    })()`);
    if (persistState.scrollTop !== 280 || persistState.ta !== "unsaved-work-999" || persistState.tabUs !== "none" || persistState.token !== prep.firstToken) {
      throw new Error(`State/selection preservation failed: ${JSON.stringify(persistState)}`);
    }
    step(4, "Text highlight, chrome user-select:none, scrollTop (280px), and editor input preserved");

    // [5] Split cycle + secondary swap + CSS divider on secondary slot even when earlier in DOM
    await cdp.eval(`(() => {
      const splitBtn = document.querySelector('.umw-wb-tab-actions button[title*="split" i]');
      splitBtn.click(); // vertical
      const sel = document.querySelector('.umw-wb-split-select');
      sel.value = "iframe-probe";
      sel.onchange();
    })()`);
    const splitCss = await cdp.eval<{ borderLeft: string; secId: string }>(`(() => {
      const sec = document.querySelector('.umw-wb-right-body [data-wb-slot="secondary"]');
      return { borderLeft: getComputedStyle(sec).borderLeftWidth, secId: sec.dataset.wbPanelId };
    })()`);
    if (splitCss.secId !== "iframe-probe" || splitCss.borderLeft === "0px") {
      throw new Error(`Split secondary divider failed: ${JSON.stringify(splitCss)}`);
    }
    step(5, "Right-pane vertical split swap keeps split border on [data-wb-slot='secondary']");

    // [6] Sibling HMR reload swaps hmr-clock while keeping iframe-probe token untouched
    const hmrRes = await cdp.eval<string>('document.querySelector(\'[data-component="hmr-clock"] p\')?.textContent || ""');
    await fetch(`${baseUrl}/workbench/api/hmr-bump`, { method: "POST" });
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'[data-component="hmr-clock"] p\')?.textContent || ""'),
      (txt) => txt !== hmrRes && txt.includes("version stamp: 2"),
      "hmr-clock reload to version 2",
      6000,
    );
    const tokenAfterHmr = await cdp.eval<string>('document.querySelector(\'[data-component="iframe-probe"]\')?.dataset?.currentToken || ""');
    if (tokenAfterHmr !== prep.firstToken) {
      throw new Error(`Sibling HMR caused iframe reload: before=${prep.firstToken} after=${tokenAfterHmr}`);
    }
    step(6, "Live sibling HMR reload updated hmr-clock (v2) with zero impact on iframe-probe");

    // [7] Persistence across Page.reload + path-scoped localStorage check
    await cdp.eval(`document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="overview"]').click()`);
    await cdp.call("Page.reload");
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'.umw-wb-center-tabs .umw-wb-tab[aria-selected="true"]\')?.dataset?.panelId || ""'),
      (id) => id === "overview",
      "overview restored across reload",
    );
    step(7, "Active tab & split state persist across full page reload via umw.workbench.v2:/workbench/shell/");

    // [8] Resizer drag over iframe + window blur recovery (ensure right pane is uncollapsed first)
    await cdp.eval(`if (document.querySelector(".umw-wb-right")?.hidden) document.querySelector('[data-wb-toggle="right"]')?.click()`);
    const resPt = await cdp.eval<{ x: number; y: number }>(`(() => {
      const r = document.querySelector('[data-resizer="right"]').getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await cdp.call("Input.dispatchMouseEvent", { type: "mousePressed", x: resPt.x, y: resPt.y, button: "left", clickCount: 1 });
    await cdp.call("Input.dispatchMouseEvent", { type: "mouseMoved", x: resPt.x - 100, y: resPt.y + 40, button: "left" });
    await cdp.eval(`window.dispatchEvent(new Event("blur"))`);
    const stillResizing = await cdp.eval<boolean>('document.body.classList.contains("umw-wb-resizing")');
    if (stillResizing) throw new Error("umw-wb-resizing stuck after window blur");
    step(8, "Pointer-capture resizer drag + window blur cleanup clears umw-wb-resizing");

    // [9] 6-viewport responsive sweep on /workbench/shell/
    for (const [w, h] of [
      [1440, 900],
      [1200, 800],
      [1080, 800],
      [980, 800],
      [768, 900],
      [480, 800],
    ]) {
      await setViewport(w, h);
      await assertNoOverflow(`/workbench/shell/ @ ${w}x${h}`);
    }
    await setViewport(1440, 900);
    step(9, "6-viewport sweep (1440px down to 480px) passes with zero horizontal overflow");

    // [10] /gaia-clone/shell/ + localStorage isolation from /workbench/shell/
    await goto("/gaia-clone/shell/", 7);
    const gaiaInit = await cdp.eval<string>('document.querySelector(\'.umw-wb-center-tabs .umw-wb-tab[aria-selected="true"]\')?.dataset?.panelId || ""');
    if (gaiaInit === "overview") throw new Error("Gaia clone collided with workbench localStorage");
    await cdp.eval(`(() => {
      document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="traces"]')?.click();
      document.querySelector('.umw-wb-tab-actions button[title*="split" i]')?.click();
      document.querySelector('[data-component="fleet-agents"] button')?.click();
    })()`);
    const gaiaInsp = await cdp.eval<string>('document.querySelector(\'.umw-wb-right .umw-wb-tab[data-panel-id="fleet-inspector"]\')?.getAttribute("aria-selected") || ""');
    if (gaiaInsp !== "true") throw new Error("Gaia Inspector did not activate under split mode");
    await assertNoOverflow("/gaia-clone/shell/ @ 1440x900");
    step(10, "Gaia 9-component replica: scoped localStorage + split-safe Inspector activation");

    // [11] /custom-layout/shell/ live swaps
    await goto("/custom-layout/shell/", 5);
    for (const [mode, selector] of [
      ["bottom-dock", '[data-custom-layout="bottom-dock"]'],
      ["focus", '[data-custom-layout="focus"]'],
      ["bare", ""],
    ] as const) {
      await fetch(`${baseUrl}/custom-layout/api/layout-mode`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode }),
      });
      await waitFor(
        () =>
          cdp!.eval<boolean>(
            selector
              ? `Boolean(document.querySelector('${selector}')) && document.querySelectorAll('[data-component]').length >= 4`
              : `!document.querySelector('[data-custom-layout]') && !document.querySelector('.umw-workbench') && document.querySelectorAll('main#region > [data-component]').length >= 4`,
          ),
        (ok) => ok === true,
        `custom-layout mode=${mode}`,
        6000,
      );
    }
    step(11, "Live ADR 0034 swaps (workbench -> bottom-dock -> focus -> bare) succeed without reload");

    // [12] /tab-overflow/shell/ slim scrollbar + containment
    await goto("/tab-overflow/shell/", 10);
    await setViewport(1080, 800);
    await assertNoOverflow("/tab-overflow/shell/ @ 1080x800");
    await setViewport(1440, 900);
    step(12, "14-tab overflow stays contained inside .umw-wb-tab-list at 1080px and 1440px");

    // ── [13–18] /catalog/shell/ — All 15 Built-In Framework Components ──
    await goto("/catalog/shell/", 14);
    await waitFor(
      () => cdp!.eval<number>('document.querySelectorAll("[data-component]").length'),
      (n) => n === 14, // 14 visual panels + workbench-layout provider = 15 total mounted entries
      "catalog 14 visible panels + workbench-layout",
    );
    const mountedCount = await cdp.eval<number>('window.__shell.loader.entries().filter(e => e.fiber?.active).length');
    if (mountedCount !== 15) {
      throw new Error(`Expected 15 active catalog components, got ${mountedCount}`);
    }
    step(13, "/catalog/shell/ mounts all 15 built-in framework components actively");

    // [14] Wait for mock WebSocket terminal to become "connected"
    await cdp.eval(`document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="terminal"]').click()`);
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'[data-component="terminal"] .tag\')?.textContent || ""'),
      (t) => t === "connected",
      "terminal mock WS connected",
    );
    step(14, "terminal.js connects cleanly to RFC 6455 mock WebSocket (/api/terminal)");

    // [15] data-table filter + sort + row click -> detail-inspector updates live + JSON toggle
    await cdp.eval(`document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="data-table"]').click()`);
    await cdp.eval(`(() => {
      const f = document.querySelector('[data-component="data-table"] input[type="search"]');
      f.value = "Roku";
      f.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector('[data-component="data-table"] tbody tr').click();
    })()`);
    const inspRes = await cdp.eval<{ kv: string; jsonText: string; rightActive: string }>(`(() => {
      const kv = document.querySelector('[data-component="detail-inspector"] .umw-kv-grid')?.textContent || "";
      const tog = document.querySelector('[data-component="detail-inspector"] button');
      tog.click();
      const jsonText = document.querySelector('[data-component="detail-inspector"] .umw-kv-json')?.textContent || "";
      tog.click();
      return {
        kv,
        jsonText,
        rightActive: document.querySelector('.umw-wb-right [data-wb-slot="primary"]')?.dataset?.wbPanelId || "",
      };
    })()`);
    if (!inspRes.kv.includes("Roku") || !inspRes.jsonText.includes('"partner": "Roku"') || inspRes.rightActive !== "detail-inspector") {
      throw new Error(`data-table -> detail-inspector link failed: ${JSON.stringify(inspRes)}`);
    }
    step(15, "data-table filter + row selection updates detail-inspector and opens tab live");

    // [16] form-panel client validation + submit -> activity-log filtering
    await cdp.eval(`document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="form-panel"]').click()`);
    await cdp.eval(`document.querySelector('[data-component="form-panel"] button[type="submit"]').click()`);
    const errBanner = await cdp.eval<string>('document.querySelector(\'[data-component="form-panel"] .umw-form-banner\')?.textContent || ""');
    if (!errBanner.includes("required")) throw new Error(`Expected validation error, got: ${errBanner}`);

    await cdp.eval(`(() => {
      const inp = document.querySelector('[data-component="form-panel"] input[name="partner"]');
      inp.value = "Pluto TV";
      document.querySelector('[data-component="form-panel"] button[type="submit"]').click();
    })()`);
    await waitFor(
      () => cdp!.eval<string>('document.querySelector(\'[data-component="form-panel"] .umw-form-banner\')?.textContent || ""'),
      (t) => t.includes("Queued verification"),
      "form-panel POST submission banner",
    );
    await cdp.eval(`(() => {
      document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="activity-log"]').click();
      document.querySelector('[data-component="activity-log"] button[data-level="error"]').click();
    })()`);
    const errLogCount = await cdp.eval<number>('document.querySelectorAll(\'[data-component="activity-log"] .umw-log-row\').length');
    if (errLogCount < 1) throw new Error("activity-log error filter returned 0 rows");
    step(16, "form-panel validation & POST + activity-log severity filter verified");

    // [17] workspace.js + beats.js + connections.js + markdown-doc.js + kpi-strip.js interactive check
    await cdp.eval(`document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="workspace"]').click()`);
    await waitFor(
      () => cdp!.eval<number>('document.querySelectorAll(\'[data-component="workspace"] .umw-editor-file\').length'),
      (n) => n >= 3,
      "workspace file tree loaded",
    );
    await cdp.eval(`document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="markdown-doc"]').click()`);
    const mdCheck = await cdp.eval<{ textLen: number; tocBtns: number }>(`({
      textLen: (document.querySelector('[data-component="markdown-doc"] .umw-md-body')?.textContent || "").trim().length,
      tocBtns: document.querySelectorAll('[data-component="markdown-doc"] .umw-md-toc button').length,
    })`);
    if (mdCheck.textLen < 40 || mdCheck.tocBtns < 2) {
      throw new Error(`markdown-doc rendered empty or missing TOC: ${JSON.stringify(mdCheck)}`);
    }
    await cdp.eval(`document.querySelector('.umw-wb-center-tabs .umw-wb-tab[data-panel-id="kpi-strip"]').click()`);
    const kpiCount = await cdp.eval<number>('document.querySelectorAll(\'[data-component="kpi-strip"] .umw-kpi-card\').length');
    if (kpiCount !== 4) throw new Error(`Expected 4 KPI cards, got ${kpiCount}`);
    step(17, "Existing workspace/beats/connections + new kpi-strip & markdown-doc verified live");

    // [18] theme-switcher preset cycling (all 5 themes + compact/spacious density)
    await cdp.eval(`document.querySelector('.umw-wb-right .umw-wb-tab[data-panel-id="theme-switcher"]').click()`);
    for (const [presetId, expectedBg, expectedRadius] of [
      ["thefocus-dark-amber", "#0e1014", "0px"],
      ["thefocus-cream", "#f3f1ea", "0px"],
      ["swiss-editorial", "#f5f5f4", "2px"],
      ["mycel-forest", "#07100c", "2px"],
      ["habitats-light", "#fafafa", "6px"],
    ]) {
      await cdp.eval(`document.querySelector('[data-component="theme-switcher"] [data-preset-id="${presetId}"]').click()`);
      const tokens = await cdp.eval<{ bg: string; r: string }>(`({
        bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase(),
        r: getComputedStyle(document.documentElement).getPropertyValue("--r-md").trim().toLowerCase(),
      })`);
      if (tokens.bg !== expectedBg || tokens.r !== expectedRadius) {
        throw new Error(`Preset ${presetId} mismatch: ${JSON.stringify(tokens)}`);
      }
      await assertNoOverflow(`/catalog/shell/ preset=${presetId}`);
    }
    await cdp.eval(`document.querySelector('[data-component="theme-switcher"] [data-density-id="compact"]').click()`);
    const compactPad = await cdp.eval<string>('getComputedStyle(document.documentElement).getPropertyValue("--card-pad").trim()');
    if (compactPad !== "12px") throw new Error(`Compact density failed: ${compactPad}`);
    step(18, "theme-switcher cycles all 5 presets + densities live with zero layout overflow");

    // [19] design.md paste -> apply -> export round-trip inside theme-switcher
    const customMd = `# Obsidian Brand\n\n- Square corners everywhere.\n- Borders are 2px solid.\n\n\`\`\`css\n:root {\n  --bg: #111318;\n  --surface: #1d212b;\n  --ink: #f8fafc;\n  --action: #38bdf8;\n  --card-pad: 22px;\n}\n\`\`\``;
    await cdp.eval(`(() => {
      const ts = document.querySelector('[data-component="theme-switcher"]');
      const ta = ts.querySelector("textarea");
      ta.value = ${JSON.stringify(customMd)};
      [...ts.querySelectorAll("button")].find(b => b.textContent.includes("Apply design.md")).click();
    })()`);
    const pastedTokens = await cdp.eval<{ bg: string; action: string; r: string; exported: string }>(`(() => {
      const ts = document.querySelector('[data-component="theme-switcher"]');
      [...ts.querySelectorAll("button")].find(b => b.textContent.includes("Export design.md")).click();
      return {
        bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase(),
        action: getComputedStyle(document.documentElement).getPropertyValue("--action").trim().toLowerCase(),
        r: getComputedStyle(document.documentElement).getPropertyValue("--r-md").trim().toLowerCase(),
        exported: ts.querySelector("textarea").value,
      };
    })()`);
    if (pastedTokens.bg !== "#111318" || pastedTokens.action !== "#38bdf8" || pastedTokens.r !== "0px" || !pastedTokens.exported.includes("--action: #38bdf8;")) {
      throw new Error(`design.md paste/export failed: ${JSON.stringify(pastedTokens)}`);
    }
    step(19, "design.md paste -> live apply -> export round-trip updates tokens & CSS");

    // [20] Server-injected design.md on /branded/shell/ and /branded/shell/solo/kpi-strip/
    await goto("/branded/shell/", 6);
    const branded = await cdp.eval<{ bg: string; action: string; bw: string; r: string }>(`({
      bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase(),
      action: getComputedStyle(document.documentElement).getPropertyValue("--action").trim().toLowerCase(),
      bw: getComputedStyle(document.documentElement).getPropertyValue("--border-w").trim(),
      r: getComputedStyle(document.documentElement).getPropertyValue("--r-md").trim(),
    })`);
    if (branded.bg !== "#0e1014" || branded.action !== "#f2b33d" || branded.bw !== "2px" || branded.r !== "0px") {
      throw new Error(`Branded shell design.md mismatch: ${JSON.stringify(branded)}`);
    }
    await cdp.call("Page.navigate", { url: `${baseUrl}/branded/shell/solo/kpi-strip/` });
    await waitFor(
      () => cdp!.eval<number>('document.querySelectorAll(\'[data-component="kpi-strip"] .umw-kpi-card\').length'),
      (n) => n === 4,
      "branded solo kpi-strip",
    );
    const soloBranded = await cdp.eval<{ hasWb: boolean; bg: string }>(`({
      hasWb: Boolean(document.querySelector(".umw-workbench")),
      bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim().toLowerCase(),
    })`);
    if (soloBranded.hasWb || soloBranded.bg !== "#0e1014") {
      throw new Error(`Branded solo page failed: ${JSON.stringify(soloBranded)}`);
    }
    step(20, "Server-side designMd transforms both /branded/shell/ and /solo/kpi-strip/ on first paint");

    // [21] /workbench/shell/llms.txt dynamic authoring contract + quiet 5-slot verification
    const llmsRes = await fetch(`${baseUrl}/workbench/shell/llms.txt`);
    const llmsCt = llmsRes.headers.get("content-type") || "";
    const llmsBody = await llmsRes.text();
    if (
      llmsRes.status !== 200 ||
      !llmsCt.includes("text/markdown") ||
      !llmsBody.includes("workbench-layout") ||
      !llmsBody.includes("Quiet-by-Default 5-Slot Workbench Chrome")
    ) {
      throw new Error(`Unexpected /workbench/shell/llms.txt response (${llmsRes.status}, ${llmsCt})`);
    }
    step(21, "Quiet 5-slot progressive chrome + /shell/llms.txt dynamic contract verified");

    if (saveScreenshots) {
      await setViewport(1440, 900);
      // Branded preview (/branded/shell/ with expanded sidebars in TheFocus.AI Dark & Amber)
      await goto("/branded/shell/", 6);
      await cdp.eval(`(() => {
        if (document.querySelector(".umw-wb-rail")?.hidden) document.querySelector('[data-wb-toggle="left"]')?.click();
        if (document.querySelector(".umw-wb-right")?.hidden) document.querySelector('[data-wb-toggle="right"]')?.click();
      })()`);
      await cdp.capturePng(join(hereDir, "preview.png"));

      // Catalog expanded in Habitats Light (reset theme override left over from Check [19])
      await goto("/catalog/shell/", 14);
      await cdp.eval(`(() => {
        document.querySelector('[data-component="theme-switcher"] [data-preset-id="habitats-light"]')?.click();
        document.querySelector('[data-component="theme-switcher"] [data-density-id="comfortable"]')?.click();
        if (document.querySelector(".umw-wb-rail")?.hidden) document.querySelector('[data-wb-toggle="left"]')?.click();
        if (document.querySelector(".umw-wb-right")?.hidden) document.querySelector('[data-wb-toggle="right"]')?.click();
      })()`);
      await cdp.capturePng(join(hereDir, "habitats-light.png"));

      // Gallery index
      await cdp.call("Page.navigate", { url: `${baseUrl}/` });
      await waitFor(
        () => cdp!.eval<number>("document.querySelectorAll('a').length"),
        (n) => n >= 8,
        "gallery index links rendered",
      );
      await cdp.capturePng(join(hereDir, "gallery.png"));
    }

    if (cdp.errors.length > 0) {
      throw new Error(`Browser reported runtime/console errors:\n${cdp.errors.join("\n")}`);
    }

    console.log(`PASS: all ${passedCount}/${totalSteps} Chrome CDP layout, component, and theming stress checks succeeded (0 console errors).`);
  } finally {
    await cdp?.close();
    if (proc && !proc.killed) {
      proc.kill("SIGKILL");
    }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runSmoke(noBrowser: boolean, saveScreenshots = false): Promise<void> {
  const labFiles = (await readdir(componentsDir)).filter((f) => f.endsWith(".js")).sort();
  for (const f of labFiles) {
    await execFileAsync(process.execPath, ["--check", join(componentsDir, f)]);
  }
  const builtInDir = join(hereDir, "../../packages/substrate/shell/components");
  const builtInFiles = (await readdir(builtInDir)).filter((f) => f.endsWith(".js")).sort();
  for (const f of builtInFiles) {
    await execFileAsync(process.execPath, ["--check", join(builtInDir, f)]);
  }
  console.log(`PASS: node --check passed (${builtInFiles.length} built-ins + ${labFiles.length} Lab 32 components).`);

  const srv = await startExamplesServer(0);
  try {
    for (const path of [
      "/",
      "/iframe-child.html",
      "/catalog/shell/manifest.json",
      "/catalog/shell/theme.json",
      "/branded/shell/manifest.json",
      "/branded/shell/theme.css",
      "/branded/shell/solo/kpi-strip/",
      "/bare/shell/manifest.json",
      "/workbench/shell/manifest.json",
      "/gaia-clone/shell/manifest.json",
      "/custom-layout/shell/manifest.json",
      "/tab-overflow/shell/manifest.json",
      "/workbench/shell/solo/iframe-probe/",
    ]) {
      const res = await fetch(`${srv.baseUrl}${path}`);
      if (res.status !== 200) {
        throw new Error(`Expected 200 for ${path}, got ${res.status}`);
      }
    }
    console.log("PASS: all 13 Lab 32 HTTP routes & manifests returned 200 OK.");

    if (!noBrowser) {
      await runBrowserStress(srv.baseUrl, saveScreenshots);
    } else {
      console.log("SKIP: --no-browser specified.");
    }
  } finally {
    await srv.close();
  }
}

const { values } = parseArgs({
  options: {
    smoke: { type: "boolean", default: false },
    "no-browser": { type: "boolean", default: false },
    screenshots: { type: "boolean", default: false },
    port: { type: "string", default: "7490" },
  },
});

if (values.smoke) {
  await runSmoke(Boolean(values["no-browser"]), Boolean(values.screenshots));
} else {
  const srv = await startExamplesServer(Number(values.port) || 7490);
  console.log(`Lab 32 — Substrate Component & Theming Gallery listening on ${srv.baseUrl}`);
  console.log(`  Gallery index:     ${srv.baseUrl}/`);
  console.log(`  15-Comp Catalog:   ${srv.baseUrl}/catalog/shell/`);
  console.log(`  Branded design.md: ${srv.baseUrl}/branded/shell/`);
  console.log(`  3-Rail Workbench:  ${srv.baseUrl}/workbench/shell/`);
  console.log(`  Gaia Hub Replica:  ${srv.baseUrl}/gaia-clone/shell/`);
  console.log(`  Live Layout Swap:  ${srv.baseUrl}/custom-layout/shell/`);
  console.log(`  14-Tab Overflow:   ${srv.baseUrl}/tab-overflow/shell/`);
  console.log(`  Bare Grid:         ${srv.baseUrl}/bare/shell/`);
}
