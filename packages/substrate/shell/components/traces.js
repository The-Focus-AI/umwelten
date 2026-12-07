/**
 * Umwelten Shell built-in component: `traces`
 *
 * Full-height Mycel cross-session LLM traces/cost table (`/api/traces`) and
 * auth-proxy egress audit table (`/api/audit`), with click-to-inspect row
 * details and 1-click Center / Full-screen expansion when mounted in Workbench.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-traces {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 10px;
  height: 100%;
  min-height: 0;
}
.umw-traces-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.umw-traces-head h2 { margin: 0; font-size: 15px; }
.umw-traces-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-traces-tabs {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  overflow: hidden;
}
.umw-traces-tabs button {
  border: 0;
  background: var(--surface);
  color: var(--ink-3);
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  font-family: var(--font-sans);
  white-space: nowrap;
}
.umw-traces-tabs button + button { border-left: 1px solid var(--border); }
.umw-traces-tabs button[aria-selected="true"] {
  background: var(--bg-subtle);
  color: var(--ink);
  font-weight: 600;
}
.umw-traces-body {
  flex: 1 1 0;
  min-height: 220px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}
.umw-table-wrap {
  flex: 1 1 0;
  min-height: 0;
  overflow: auto;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
}
.umw-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.umw-table th, .umw-table td {
  padding: 6px 9px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  white-space: nowrap;
}
.umw-table th {
  background: var(--bg-subtle);
  font-weight: 600;
  color: var(--ink-2);
  position: sticky;
  top: 0;
  z-index: 1;
}
.umw-table tbody tr {
  cursor: pointer;
}
.umw-table tbody tr:hover {
  background: color-mix(in srgb, var(--ink) 4%, transparent);
}
.umw-table tbody tr.is-selected {
  background: color-mix(in srgb, var(--action) 12%, var(--surface));
}
.umw-table tr:last-child td { border-bottom: 0; }
.umw-traces-detail {
  flex-shrink: 0;
  max-height: 210px;
  overflow: auto;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
  padding: 8px 10px;
  font-size: 11.5px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-traces-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.umw-traces-detail pre {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
  color: var(--ink);
}
`;

function formatTime(val) {
  if (val === undefined || val === null || val === "") return "—";
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? String(val) : d.toLocaleTimeString();
}

function formatCost(trace) {
  const micro =
    typeof trace.chargeMicroDollars === "number"
      ? trace.chargeMicroDollars
      : typeof trace.chargeMicrodollars === "number"
        ? trace.chargeMicrodollars
        : typeof trace.charge === "number"
          ? trace.charge
          : undefined;
  if (typeof micro === "number") {
    return micro === 0 ? "$0.0000" : `$${(micro / 1_000_000).toFixed(5)}`;
  }
  if (typeof trace.costUsd === "number") return `$${trace.costUsd.toFixed(5)}`;
  if (typeof trace.cost === "number") return `$${trace.cost.toFixed(5)}`;
  return "—";
}

export default {
  name: "traces",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-traces";
    card.dataset.component = "traces";
    card.dataset.title = "Traces & Audit";
    card.dataset.fill = "true";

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

    const actions = document.createElement("div");
    actions.className = "umw-traces-actions";

    const dockBtn = document.createElement("button");
    dockBtn.type = "button";
    dockBtn.className = "btn ghost sm";
    dockBtn.textContent = "⇄ Center";
    dockBtn.title = "Move Traces & Audit between Right Sidebar and full-width Center Stage";

    const fullBtn = document.createElement("button");
    fullBtn.type = "button";
    fullBtn.className = "btn ghost sm";
    fullBtn.textContent = "⤢ Full";
    fullBtn.title = "Maximize Traces & Audit across the window";

    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.textContent = "Refresh";

    actions.append(dockBtn, fullBtn, refreshBtn);
    head.append(heading, tabs, actions);

    const body = document.createElement("div");
    body.className = "umw-traces-body";
    card.append(head, body);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let activeTab = "traces";
    let currentZone = "right";
    let lastData = { traces: [], audit: [] };
    let selectedItem = null;
    let selectedIndex = -1;
    let lastSig = "";

    function syncWorkbenchButtons() {
      const wb = ctx.get(workbenchKey);
      dockBtn.hidden = !wb;
      fullBtn.hidden = !wb;
      if (!wb) return;
      const st = typeof wb.getState === "function" ? wb.getState() : null;
      const panelInfo = st?.panels?.find?.((p) => p.id === "traces");
      if (panelInfo?.zone === "center" || panelInfo?.zone === "right") {
        currentZone = panelInfo.zone;
      }
      dockBtn.textContent = currentZone === "center" ? "→ Right" : "⇄ Center";
      const isMax = st?.maximizedZone === currentZone;
      fullBtn.textContent = isMax ? "↙ Restore" : "⤢ Full";
    }

    dockBtn.onclick = () => {
      const wb = ctx.get(workbenchKey);
      if (!wb || typeof wb.movePanel !== "function") return;
      const nextZone = currentZone === "center" ? "right" : "center";
      currentZone = nextZone;
      wb.movePanel("traces", nextZone);
      if (typeof wb.activate === "function") wb.activate(nextZone, "traces");
      syncWorkbenchButtons();
    };

    fullBtn.onclick = () => {
      const wb = ctx.get(workbenchKey);
      if (!wb || typeof wb.toggleMaximize !== "function") return;
      wb.toggleMaximize(currentZone);
      syncWorkbenchButtons();
    };

    function makeTable(headers, rows, rawItems) {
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
      rows.forEach((row, idx) => {
        const tr = document.createElement("tr");
        if (idx === selectedIndex) tr.className = "is-selected";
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
        tr.onclick = () => {
          const item = rawItems[idx];
          if (selectedIndex === idx) {
            selectedIndex = -1;
            selectedItem = null;
          } else {
            selectedIndex = idx;
            selectedItem = item;
            window.dispatchEvent(
              new CustomEvent("shell:select", {
                detail: {
                  source: "traces",
                  kind: activeTab,
                  title: item?.id || item?.target || item?.model || `${activeTab} #${idx + 1}`,
                  item,
                },
              }),
            );
          }
          render();
        };
        tbody.append(tr);
      });
      table.append(thead, tbody);
      wrap.append(table);
      return wrap;
    }

    function renderDetailCard() {
      if (!selectedItem) return null;
      const box = document.createElement("div");
      box.className = "umw-traces-detail";
      const dHead = document.createElement("div");
      dHead.className = "umw-traces-detail-head";
      const title = document.createElement("strong");
      title.className = "mono";
      title.textContent =
        activeTab === "traces"
          ? `${selectedItem.model || "trace"} · ${selectedItem.id || ""}`
          : `${selectedItem.method || "REQ"} ${selectedItem.target || selectedItem.host || ""}`;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn ghost sm";
      closeBtn.textContent = "Close ×";
      closeBtn.onclick = () => {
        selectedIndex = -1;
        selectedItem = null;
        render();
      };
      dHead.append(title, closeBtn);
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(selectedItem, null, 2);
      box.append(dHead, pre);
      return box;
    }

    function render() {
      syncWorkbenchButtons();
      const traces = Array.isArray(lastData.traces) ? lastData.traces : [];
      const entries = Array.isArray(lastData.audit) ? lastData.audit : [];
      tabTraces.textContent = traces.length ? `LLM Traces (${traces.length})` : "LLM Traces";
      tabAudit.textContent = entries.length ? `Egress Audit (${entries.length})` : "Egress Audit";
      tabTraces.setAttribute("aria-selected", String(activeTab === "traces"));
      tabAudit.setAttribute("aria-selected", String(activeTab === "audit"));
      body.replaceChildren();

      if (activeTab === "traces") {
        if (!traces.length) {
          const p = document.createElement("p");
          p.className = "note";
          p.textContent = "No LLM traces available yet.";
          body.append(p);
          return;
        }
        const hasEndUser = traces.some((t) => t.endUser || t.subject);
        const headers = [
          "Time",
          ...(hasEndUser ? ["Agent"] : []),
          "Model",
          "Supplier",
          "Tokens (in/out)",
          "Cost",
          "Latency",
          "Status",
        ];
        const rows = traces.map((t) => {
          const tokIn = t.inputTokens ?? t.promptTokens ?? 0;
          const tokOut = t.outputTokens ?? t.completionTokens ?? 0;
          const ts = t.startedAt ?? t.finishedAt ?? t.createdAt ?? t.timestamp ?? t.ts ?? t.at;
          return [
            { mono: true, text: formatTime(ts) },
            ...(hasEndUser ? [{ mono: true, text: t.endUser ?? t.subject ?? "—" }] : []),
            { mono: true, text: t.model ?? t.modelId ?? "—" },
            { mono: true, text: t.supplier ?? t.supplierId ?? "—" },
            { mono: true, text: `${tokIn}/${tokOut}` },
            { mono: true, text: formatCost(t) },
            { mono: true, text: typeof t.latencyMs === "number" ? `${t.latencyMs}ms` : "—" },
            t.status ?? t.outcome ?? (t.error ? "error" : "ok"),
          ];
        });
        body.append(makeTable(headers, rows, traces));
      } else {
        if (!entries.length) {
          const p = document.createElement("p");
          p.className = "note";
          p.textContent = "No egress audit entries recorded.";
          body.append(p);
          return;
        }
        const rows = entries.map((e) => [
          { mono: true, text: formatTime(e.timestamp ?? e.ts ?? e.at ?? e.time) },
          { mono: true, text: e.method ?? "—" },
          { mono: true, text: e.target ?? e.host ?? e.upstream ?? e.url ?? "—" },
          { mono: true, text: e.credential ?? e.agentId ?? e.key ?? e.secret ?? "—" },
          String(e.status ?? e.statusCode ?? e.decision ?? e.action ?? "allowed"),
        ]);
        body.append(makeTable(["Time", "Method", "Target", "Credential", "Status"], rows, entries));
      }

      const detailEl = renderDetailCard();
      if (detailEl) body.append(detailEl);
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
          if (selectedIndex >= 0) {
            const list = activeTab === "traces" ? next.traces : next.audit;
            selectedItem = list[selectedIndex] ?? null;
            if (!selectedItem) selectedIndex = -1;
          }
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
      selectedIndex = -1;
      selectedItem = null;
      render();
    };
    tabAudit.onclick = () => {
      activeTab = "audit";
      selectedIndex = -1;
      selectedItem = null;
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
