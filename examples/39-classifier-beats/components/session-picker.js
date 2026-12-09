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
.umw-sp-scope {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
}
.umw-sp-scope-btn {
  padding: 4px 8px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  text-align: center;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.umw-sp-scope-btn[aria-pressed="true"] {
  background: var(--ink);
  color: var(--on-action);
  border-color: var(--ink);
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

function formatTimestamp(iso) {
  const ts = Date.parse(iso || "");
  if (!Number.isFinite(ts)) return "";
  const ms = Date.now() - ts;
  if (ms < 0 || ms < 60_000) return "just now";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  const dt = new Date(ts);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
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

    const scopeRow = document.createElement("div");
    scopeRow.className = "umw-sp-scope";
    let activeScope = "all";
    let workspaceLabel = "This workspace";

    const filterRow = document.createElement("div");
    filterRow.className = "umw-sp-filters";
    let activeSource = "all";
    let countsBySource = {};
    let totalAvailable = 0;

    const searchInput = document.createElement("input");
    searchInput.type = "search";
    searchInput.className = "input";
    searchInput.placeholder = "Filter historical sessions…";
    searchInput.style.cssText = "padding:6px 10px;font-size:12px;";

    const sectionTitle = document.createElement("div");
    sectionTitle.className = "umw-sp-meta";
    const sectionLabel = document.createElement("span");
    sectionLabel.textContent = "HISTORICAL SESSIONS";
    const sectionActions = document.createElement("span");
    sectionActions.style.cssText = "display:flex;align-items:center;gap:4px;";
    const sortSelect = document.createElement("select");
    sortSelect.setAttribute("aria-label", "Sort sessions");
    sortSelect.style.cssText =
      "font:inherit;font-size:10.5px;color:var(--ink-2);background:var(--surface);border:1px solid var(--border);border-radius:var(--r-sm);padding:1px 4px;cursor:pointer;";
    for (const [val, label] of [
      ["recent", "Newest"],
      ["messages", "Most active"],
      ["oldest", "Oldest"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = label;
      sortSelect.append(opt);
    }
    let activeSort = "recent";
    sortSelect.onchange = () => {
      activeSort = sortSelect.value;
      void loadSessions();
    };
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.style.cssText = "padding:1px 6px;font-size:11px;";
    refreshBtn.textContent = "Refresh";
    sectionActions.append(sortSelect, refreshBtn);
    sectionTitle.append(sectionLabel, sectionActions);

    const listEl = document.createElement("div");
    listEl.className = "umw-sp-list";
    listEl.textContent = "Discovering sessions…";

    root.append(liveBtn, scopeRow, searchInput, filterRow, sectionTitle, listEl);
    region.append(root);

    let disposed = false;
    let fetchAbort = null;
    let debounceTimer = null;
    let sessions = [];
    let selectedMode = "live";
    let selectedHistoryKey = "";

    function renderScopeToggle() {
      const options = [
        { id: "all", label: "All workspaces" },
        { id: "workspace", label: workspaceLabel },
      ];
      scopeRow.replaceChildren(
        ...options.map((opt) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-sp-scope-btn";
          btn.textContent = opt.label;
          btn.title = opt.id === "workspace" ? `Scope to ${workspaceLabel}` : "Discover sessions across all local workspaces";
          btn.setAttribute("aria-pressed", String(activeScope === opt.id));
          btn.onclick = () => {
            if (activeScope === opt.id) return;
            activeScope = opt.id;
            renderScopeToggle();
            void loadSessions();
          };
          return btn;
        }),
      );
    }

    function renderFilterPills() {
      const dynamicSources = Object.keys(countsBySource).sort(
        (a, b) => (countsBySource[b] ?? 0) - (countsBySource[a] ?? 0) || a.localeCompare(b),
      );
      const pillKeys = ["all", ...dynamicSources];
      if (activeSource !== "all" && !pillKeys.includes(activeSource)) {
        pillKeys.push(activeSource);
      }

      filterRow.replaceChildren(
        ...pillKeys.map((src) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-sp-pill";
          const count = src === "all" ? totalAvailable : (countsBySource[src] ?? 0);
          btn.textContent = src === "all" ? `All (${count})` : `${src} (${count})`;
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
        empty.textContent =
          activeScope === "workspace"
            ? "No matching sessions found in this workspace — try switching to All workspaces."
            : "No matching sessions found.";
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
          const leftMeta = document.createElement("span");
          leftMeta.style.cssText = "display:flex;align-items:center;gap:4px;min-width:0;";
          const srcTag = document.createElement("span");
          srcTag.className = "tag";
          srcTag.style.cssText = "padding:1px 5px;font-size:10px;flex-shrink:0;";
          srcTag.textContent = s.source;
          leftMeta.append(srcTag);

          if (activeScope === "all" && s.projectName) {
            const projSpan = document.createElement("span");
            projSpan.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:0.85;";
            projSpan.textContent = s.projectName;
            projSpan.title = s.projectPath || s.projectName;
            leftMeta.append(projSpan);
          }

          const right = document.createElement("span");
          right.style.cssText = "flex-shrink:0;";
          right.textContent = `${s.messageCount}m · ${formatTimestamp(s.modified)}`;
          if (s.modified) {
            const parsed = Date.parse(s.modified);
            if (Number.isFinite(parsed)) right.title = new Date(parsed).toLocaleString();
          }
          meta.append(leftMeta, right);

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

    async function loadSessions(forceRefresh = false) {
      fetchAbort?.abort();
      fetchAbort = new AbortController();
      try {
        const params = new URLSearchParams();
        params.set("scope", activeScope);
        params.set("sort", activeSort);
        if (forceRefresh) params.set("refresh", "1");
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
        countsBySource = data.countsBySource && typeof data.countsBySource === "object" ? data.countsBySource : {};
        totalAvailable = typeof data.totalAvailable === "number" ? data.totalAvailable : sessions.length;
        if (typeof data.workspaceName === "string" && data.workspaceName) {
          workspaceLabel = data.workspaceName;
        }
        sectionLabel.textContent =
          totalAvailable > sessions.length
            ? `HISTORICAL (${sessions.length} of ${totalAvailable})`
            : `HISTORICAL (${sessions.length})`;
        renderScopeToggle();
        renderFilterPills();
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

    refreshBtn.onclick = () => void loadSessions(true);
    searchInput.addEventListener("input", () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => void loadSessions(), 80);
    });

    const onBeatsUpdated = (ev) => {
      const detail = ev?.detail;
      if (detail?.mode === "live" && Array.isArray(detail.beats)) {
        liveCountTag.textContent = String(detail.beats.length);
      }
    };
    window.addEventListener("lab39:beats-updated", onBeatsUpdated);

    renderScopeToggle();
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
