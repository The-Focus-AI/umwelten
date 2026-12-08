/**
 * Custom Substrate component: `session-picker` (left rail)
 *
 * Lets the user switch between the live `serveAgent` conversation (`chat`) and
 * historical cross-harness sessions discovered by `@umwelten/sessions`.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-sp-wrap {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  height: 100%;
  padding: 10px;
}
.umw-sp-live {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 9px 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
  font: inherit;
  font-size: var(--text-sm);
  text-align: left;
}
.umw-sp-live[aria-current="true"] {
  border-color: var(--ink);
  box-shadow: inset 3px 0 0 var(--live);
}
.umw-sp-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.umw-sp-pill {
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-2);
  font-size: 11px;
  cursor: pointer;
}
.umw-sp-pill[aria-pressed="true"] {
  background: var(--ink);
  color: var(--on-action);
  border-color: var(--ink);
}
.umw-sp-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
.umw-sp-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--ink);
  cursor: pointer;
  text-align: left;
  font: inherit;
}
.umw-sp-item:hover {
  border-color: var(--border-strong);
  background: var(--surface);
}
.umw-sp-item[aria-current="true"] {
  border-color: var(--ink);
  box-shadow: inset 3px 0 0 var(--ink);
  background: var(--surface);
}
.umw-sp-title {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.umw-sp-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--ink-3);
}
`;

function relativeAge(iso) {
  const ms = Date.now() - Date.parse(iso || "");
  if (!Number.isFinite(ms) || ms < 0) return "";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${Math.max(1, mins)}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export default {
  name: "session-picker",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "umw-sp-wrap";
    root.dataset.component = "custom:session-picker";
    root.dataset.zone = "left";
    root.dataset.order = "10";
    root.dataset.title = "Sessions";

    const liveBtn = document.createElement("button");
    liveBtn.type = "button";
    liveBtn.className = "umw-sp-live";
    liveBtn.setAttribute("aria-current", "true");
    const liveLeft = document.createElement("span");
    liveLeft.style.cssText = "display:flex;align-items:center;gap:8px;font-weight:600;";
    const liveDot = document.createElement("span");
    liveDot.className = "live-dot";
    const liveLabel = document.createElement("span");
    liveLabel.textContent = "Live Conversation";
    liveLeft.append(liveDot, liveLabel);
    const liveCountTag = document.createElement("span");
    liveCountTag.className = "tag mono";
    liveCountTag.textContent = "0";
    liveBtn.append(liveLeft, liveCountTag);

    const filterRow = document.createElement("div");
    filterRow.className = "umw-sp-filters";
    const sources = ["all", "pi", "claude-code", "cursor", "pi-durable"];
    let activeSource = "all";

    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "input";
    searchInput.placeholder = "Filter historical sessions…";
    searchInput.style.cssText = "padding:6px 10px;font-size:12px;";

    const sectionTitle = document.createElement("div");
    sectionTitle.className = "umw-sp-meta";
    const sectionLabel = document.createElement("span");
    sectionLabel.textContent = "HISTORICAL SESSIONS";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.style.cssText = "padding:1px 6px;font-size:11px;";
    refreshBtn.textContent = "Refresh";
    sectionTitle.append(sectionLabel, refreshBtn);

    const listEl = document.createElement("div");
    listEl.className = "umw-sp-list";
    listEl.textContent = "Discovering sessions…";

    root.append(liveBtn, searchInput, filterRow, sectionTitle, listEl);
    region.append(root);

    let disposed = false;
    let fetchAbort = null;
    let debounceTimer = null;
    let sessions = [];
    let selectedMode = "live";
    let selectedHistoryKey = "";

    function renderFilterPills() {
      filterRow.replaceChildren(
        ...sources.map((src) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-sp-pill";
          btn.textContent = src === "all" ? "All" : src;
          btn.setAttribute("aria-pressed", String(activeSource === src));
          btn.onclick = () => {
            activeSource = src;
            renderFilterPills();
            void loadSessions();
          };
          return btn;
        }),
      );
    }

    function renderList() {
      liveBtn.setAttribute("aria-current", String(selectedMode === "live"));
      if (!sessions.length) {
        const empty = document.createElement("div");
        empty.className = "note";
        empty.textContent = "No matching sessions found for this workspace.";
        listEl.replaceChildren(empty);
        return;
      }

      listEl.replaceChildren(
        ...sessions.map((s) => {
          const key = `${s.source}::${s.id}`;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-sp-item";
          btn.setAttribute(
            "aria-current",
            String(selectedMode === "history" && selectedHistoryKey === key),
          );

          const titleEl = document.createElement("div");
          titleEl.className = "umw-sp-title";
          titleEl.textContent = s.title || s.id;

          const meta = document.createElement("div");
          meta.className = "umw-sp-meta";
          const srcTag = document.createElement("span");
          srcTag.className = "tag";
          srcTag.style.cssText = "padding:1px 5px;font-size:10px;";
          srcTag.textContent = s.source;
          const right = document.createElement("span");
          right.textContent = `${s.messageCount}m · ${relativeAge(s.modified)}`;
          meta.append(srcTag, right);

          btn.append(titleEl, meta);
          btn.onclick = () => {
            selectedMode = "history";
            selectedHistoryKey = key;
            renderList();
            const wb = ctx.get(workbenchKey);
            wb?.activate?.("center", "custom:session-transcript");
            window.dispatchEvent(
              new CustomEvent("lab39:select-session", {
                detail: {
                  mode: "history",
                  source: s.source,
                  sessionId: s.id,
                  title: s.title,
                },
              }),
            );
          };
          return btn;
        }),
      );
    }

    async function loadSessions() {
      fetchAbort?.abort();
      fetchAbort = new AbortController();
      try {
        const params = new URLSearchParams();
        if (activeSource !== "all") params.set("source", activeSource);
        const q = searchInput.value.trim();
        if (q) params.set("q", q);
        const res = await fetch(apiUrl(`/api/clf-beats/sessions?${params.toString()}`), {
          signal: fetchAbort.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (disposed) return;
        sessions = Array.isArray(data.sessions) ? data.sessions : [];
        sectionLabel.textContent = `HISTORICAL (${sessions.length})`;
        renderList();
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        listEl.textContent = `Session load error: ${err.message}`;
      }
    }

    liveBtn.onclick = () => {
      selectedMode = "live";
      selectedHistoryKey = "";
      renderList();
      const wb = ctx.get(workbenchKey);
      wb?.activate?.("center", "chat");
      window.dispatchEvent(
        new CustomEvent("lab39:select-session", { detail: { mode: "live" } }),
      );
    };

    refreshBtn.onclick = () => void loadSessions();
    searchInput.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => void loadSessions(), 180);
    });

    const onBeatsUpdated = (ev) => {
      const detail = ev?.detail;
      if (detail?.mode === "live" && Array.isArray(detail.beats)) {
        liveCountTag.textContent = String(detail.beats.length);
      }
    };
    window.addEventListener("lab39:beats-updated", onBeatsUpdated);

    renderFilterPills();
    void loadSessions();

    return () => {
      disposed = true;
      clearTimeout(debounceTimer);
      fetchAbort?.abort();
      window.removeEventListener("lab39:beats-updated", onBeatsUpdated);
      root.remove();
      style.remove();
    };
  },
};
