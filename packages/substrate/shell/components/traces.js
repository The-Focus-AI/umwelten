/**
 * Umwelten Shell built-in component: `traces`
 *
 * Mycel cross-session LLM traces/cost table (`/api/traces`) and
 * auth-proxy egress audit table (`/api/audit`).
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-traces { grid-column: 1 / -1; display: flex; flex-direction: column; gap: 10px; }
.umw-traces-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-traces-head h2 { margin: 0; }
.umw-traces-tabs { display: inline-flex; border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; }
.umw-traces-tabs button {
  border: 0; background: var(--surface); color: var(--ink-3);
  padding: 4px 10px; font-size: 12.5px; cursor: pointer; font-family: var(--font-sans);
}
.umw-traces-tabs button + button { border-left: 1px solid var(--border); }
.umw-traces-tabs button[aria-selected="true"] { background: var(--bg-subtle); color: var(--ink); font-weight: 600; }
.umw-table-wrap { overflow-x: auto; max-height: 320px; overflow-y: auto; border: 1px solid var(--border); border-radius: var(--r-md); }
.umw-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.umw-table th, .umw-table td { padding: 6px 10px; border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; }
.umw-table th { background: var(--bg-subtle); font-weight: 600; color: var(--ink-2); position: sticky; top: 0; }
.umw-table tr:last-child td { border-bottom: 0; }
`;

function formatTime(val) {
  if (!val) return "—";
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleTimeString();
}

function formatCost(trace) {
  if (typeof trace.chargeMicrodollars === "number") {
    return `$${(trace.chargeMicrodollars / 1_000_000).toFixed(5)}`;
  }
  if (typeof trace.costUsd === "number") return `$${trace.costUsd.toFixed(5)}`;
  if (typeof trace.cost === "number") return `$${trace.cost.toFixed(5)}`;
  return "—";
}

export default {
  name: "traces",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-traces";
    card.dataset.component = "traces";

    const head = document.createElement("div");
    head.className = "umw-traces-head";
    const heading = document.createElement("h2");
    heading.textContent = "Traces & Audit";

    const tabs = document.createElement("div");
    tabs.className = "umw-traces-tabs";
    tabs.setAttribute("role", "tablist");
    const tabTraces = document.createElement("button");
    tabTraces.type = "button";
    tabTraces.setAttribute("role", "tab");
    tabTraces.textContent = "LLM Traces";
    const tabAudit = document.createElement("button");
    tabAudit.type = "button";
    tabAudit.setAttribute("role", "tab");
    tabAudit.textContent = "Egress Audit";
    tabs.append(tabTraces, tabAudit);

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.textContent = "Refresh";

    head.append(heading, tabs, refreshBtn);

    const body = document.createElement("div");
    card.append(head, body);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let activeTab = "traces";
    let lastData = { traces: [], audit: [] };
    let lastSig = "";

    function makeTable(headers, rows) {
      const wrap = document.createElement("div");
      wrap.className = "umw-table-wrap";
      const table = document.createElement("table");
      table.className = "umw-table";
      const thead = document.createElement("thead");
      const thr = document.createElement("tr");
      for (const h of headers) {
        const th = document.createElement("th");
        th.textContent = h;
        thr.append(th);
      }
      thead.append(thr);
      const tbody = document.createElement("tbody");
      for (const row of rows) {
        const tr = document.createElement("tr");
        for (const cell of row) {
          const td = document.createElement("td");
          if (cell && typeof cell === "object" && cell.mono) {
            td.className = "mono";
            td.textContent = String(cell.text ?? "—");
          } else {
            td.textContent = String(cell ?? "—");
          }
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.append(thead, tbody);
      wrap.append(table);
      return wrap;
    }

    function render() {
      tabTraces.setAttribute("aria-selected", String(activeTab === "traces"));
      tabAudit.setAttribute("aria-selected", String(activeTab === "audit"));
      body.replaceChildren();

      if (activeTab === "traces") {
        const traces = Array.isArray(lastData.traces) ? lastData.traces : [];
        if (!traces.length) {
          const p = document.createElement("p");
          p.className = "note";
          p.textContent = "No LLM traces available yet.";
          body.append(p);
          return;
        }
        const rows = traces.map((t) => {
          const tokIn = t.inputTokens ?? t.promptTokens ?? 0;
          const tokOut = t.outputTokens ?? t.completionTokens ?? 0;
          return [
            { mono: true, text: formatTime(t.createdAt ?? t.timestamp ?? t.ts) },
            { mono: true, text: t.model ?? t.modelId ?? "—" },
            { mono: true, text: t.supplier ?? t.supplierId ?? "—" },
            { mono: true, text: `${tokIn}/${tokOut}` },
            { mono: true, text: formatCost(t) },
            { mono: true, text: typeof t.latencyMs === "number" ? `${t.latencyMs}ms` : "—" },
            t.status ?? (t.error ? "error" : "ok"),
          ];
        });
        body.append(
          makeTable(["Time", "Model", "Supplier", "Tokens (in/out)", "Cost", "Latency", "Status"], rows),
        );
      } else {
        const entries = Array.isArray(lastData.audit) ? lastData.audit : [];
        if (!entries.length) {
          const p = document.createElement("p");
          p.className = "note";
          p.textContent = "No egress audit entries recorded.";
          body.append(p);
          return;
        }
        const rows = entries.map((e) => [
          { mono: true, text: formatTime(e.timestamp ?? e.ts ?? e.at) },
          { mono: true, text: e.method ?? "—" },
          { mono: true, text: e.host ?? e.target ?? e.url ?? "—" },
          { mono: true, text: e.credential ?? e.key ?? e.secret ?? "—" },
          e.decision ?? e.status ?? "allowed",
        ]);
        body.append(makeTable(["Time", "Method", "Target", "Credential", "Status"], rows));
      }
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const [trRes, auRes] = await Promise.all([
          fetch(apiUrl("/api/traces"), { signal: abort.signal }).then((r) => r.json()).catch(() => ({ traces: [] })),
          fetch(apiUrl("/api/audit"), { signal: abort.signal }).then((r) => r.json()).catch(() => ({ entries: [] })),
        ]);
        const next = {
          traces: Array.isArray(trRes.traces) ? trRes.traces : [],
          audit: Array.isArray(auRes.entries) ? auRes.entries : [],
        };
        const sig = JSON.stringify(next);
        if (sig !== lastSig) {
          lastSig = sig;
          lastData = next;
          render();
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 4000);
    }

    tabTraces.onclick = () => {
      activeTab = "traces";
      render();
    };
    tabAudit.onclick = () => {
      activeTab = "audit";
      render();
    };
    refreshBtn.onclick = () => {
      lastSig = "";
      void poll();
    };

    render();
    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      abort?.abort();
      card.remove();
      style.remove();
    };
  },
};
