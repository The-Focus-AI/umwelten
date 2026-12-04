/**
 * Umwelten Shell built-in component: `data-table`
 *
 * Config: `{ title?, columns, rows?, endpoint?, itemsKey?, pollMs?, zone?, exportCsv? }`
 * Emits `shell:select` CustomEvent and writes `serviceKey("shell:selection")` if present.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const selectionKey = serviceKey("shell:selection");

function csvEscape(v) {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export default {
  name: "data-table",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "data-table";
    const title = config?.title || "Data Explorer";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    const columns = Array.isArray(config?.columns) ? config.columns : [];
    let allRows = Array.isArray(config?.rows) ? [...config.rows] : [];
    let query = "";
    let sortKey = columns[0]?.key || null;
    let sortDir = "asc";
    let selectedIdx = -1;
    let disposed = false;
    let pollTimer;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "center";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const countTag = document.createElement("span");
    countTag.className = "tag";
    head.append(h2, countTag);

    const toolbar = document.createElement("div");
    toolbar.className = "umw-dt-toolbar";
    const filterIn = document.createElement("input");
    filterIn.type = "search";
    filterIn.className = "input";
    filterIn.placeholder = "Filter rows…";
    filterIn.setAttribute("aria-label", `Filter ${title}`);

    const csvBtn = document.createElement("button");
    csvBtn.type = "button";
    csvBtn.className = "btn secondary sm";
    csvBtn.textContent = "Export CSV";
    csvBtn.hidden = config?.exportCsv === false;

    toolbar.append(filterIn, csvBtn);

    const wrap = document.createElement("div");
    wrap.className = "umw-dt-wrap";
    const table = document.createElement("table");
    table.className = "umw-dt-table";
    const thead = document.createElement("thead");
    const tbody = document.createElement("tbody");
    table.append(thead, tbody);
    wrap.append(table);

    card.append(head, toolbar, wrap);
    region.append(card);

    function inferColumns(rows) {
      if (columns.length > 0) return columns;
      const first = rows[0];
      if (!first || typeof first !== "object") return [];
      return Object.keys(first).map((k) => ({ key: k, label: k }));
    }

    function visibleRows(cols) {
      const q = query.trim().toLowerCase();
      let filtered = allRows.map((row, idx) => ({ row, idx }));
      if (q) {
        filtered = filtered.filter(({ row }) =>
          cols.some((c) => String(row[c.key] ?? "").toLowerCase().includes(q)),
        );
      }
      if (sortKey) {
        const colDef = cols.find((c) => c.key === sortKey);
        const dir = sortDir === "desc" ? -1 : 1;
        filtered.sort((a, b) => {
          const av = a.row[sortKey];
          const bv = b.row[sortKey];
          if (colDef?.numeric || (typeof av === "number" && typeof bv === "number")) {
            return ((Number(av) || 0) - (Number(bv) || 0)) * dir;
          }
          return String(av ?? "").localeCompare(String(bv ?? "")) * dir;
        });
      }
      return filtered;
    }

    function selectRow(row, origIdx) {
      selectedIdx = origIdx;
      render();
      const selService = ctx.get(selectionKey);
      if (selService && typeof selService.set === "function") {
        selService.set({ source: id, title, item: row });
      }
      window.dispatchEvent(
        new CustomEvent("shell:select", { detail: { source: id, title, item: row } }),
      );
    }

    function render() {
      const cols = inferColumns(allRows);
      const rows = visibleRows(cols);
      countTag.textContent = `${rows.length} / ${allRows.length}`;

      const thr = document.createElement("tr");
      for (const col of cols) {
        const th = document.createElement("th");
        th.setAttribute(
          "aria-sort",
          sortKey === col.key ? (sortDir === "asc" ? "ascending" : "descending") : "none",
        );
        const sortBtn = document.createElement("button");
        sortBtn.type = "button";
        sortBtn.className = "umw-dt-sort";
        const arrow = sortKey === col.key ? (sortDir === "asc" ? " ↑" : " ↓") : "";
        sortBtn.textContent = `${col.label || col.key}${arrow}`;
        sortBtn.onclick = () => {
          if (sortKey === col.key) {
            sortDir = sortDir === "asc" ? "desc" : "asc";
          } else {
            sortKey = col.key;
            sortDir = "asc";
          }
          render();
        };
        th.append(sortBtn);
        thr.append(th);
      }
      thead.replaceChildren(thr);

      if (rows.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = Math.max(1, cols.length);
        td.className = "note";
        td.textContent = "No matching rows.";
        tr.append(td);
        tbody.replaceChildren(tr);
        return;
      }

      tbody.replaceChildren(
        ...rows.map(({ row, idx }) => {
          const tr = document.createElement("tr");
          tr.dataset.rowIdx = String(idx);
          tr.setAttribute("aria-selected", idx === selectedIdx ? "true" : "false");
          tr.onclick = () => selectRow(row, idx);
          for (const col of cols) {
            const td = document.createElement("td");
            const raw = row[col.key];
            if (col.badge) {
              const s = String(raw ?? "—");
              const span = document.createElement("span");
              const low = s.toLowerCase();
              const cls =
                low === "ok" || low === "pass" || low === "online" || low === "live"
                  ? "tag live"
                  : low === "warn" || low === "degraded"
                    ? "tag warn"
                    : low === "fail" || low === "error" || low === "offline"
                      ? "tag danger"
                      : "tag";
              span.className = cls;
              span.textContent = s;
              td.append(span);
            } else {
              if (col.mono) td.className = "mono";
              td.textContent = String(raw ?? "—");
            }
            tr.append(td);
          }
          return tr;
        }),
      );
    }

    filterIn.oninput = () => {
      query = filterIn.value;
      render();
    };

    csvBtn.onclick = () => {
      const cols = inferColumns(allRows);
      const rows = visibleRows(cols);
      const lines = [
        cols.map((c) => csvEscape(c.label || c.key)).join(","),
        ...rows.map(({ row }) => cols.map((c) => csvEscape(row[c.key])).join(",")),
      ];
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${id}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };

    async function poll() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (res.ok) {
          const data = await res.json();
          const key = config?.itemsKey || "items";
          allRows = Array.isArray(data) ? data : Array.isArray(data[key]) ? data[key] : [];
          render();
        }
      } catch {
        /* ignore */
      } finally {
        if (!disposed && config?.pollMs) {
          pollTimer = setTimeout(poll, Math.max(1500, config.pollMs));
        }
      }
    }

    render();
    if (config?.endpoint) void poll();

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      card.remove();
    };
  },
};
