/**
 * Custom Substrate component: `route-inventory` (right workbench pane)
 *
 * Fetches `GET /api/inventory` and renders every intent route, submodel,
 * classifier criterion, clarifying question, and clickable chip set that
 * Lab 38 can surface, with one-click live test triggers and UI state previews.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-inv-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding: 14px 16px;
}
.umw-inv-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.umw-inv-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-inv-meta {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
  line-height: 1.45;
}
.umw-inv-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.umw-inv-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-inv-card.active {
  border-color: var(--live);
  box-shadow: 0 0 0 1px var(--live);
  background: var(--surface);
}
.umw-inv-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-inv-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-inv-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.umw-inv-try {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--ink-2);
  font-size: var(--text-xs);
  text-align: left;
  cursor: pointer;
}
.umw-inv-try:hover {
  border-color: var(--ink);
  color: var(--ink);
}
.umw-inv-error {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
  font-size: var(--text-xs);
  color: var(--ink-2);
}
`;

export default {
  name: "route-inventory",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "shell-card umw-inv-panel";
    root.dataset.component = "custom:route-inventory";
    root.dataset.zone = "right";
    root.dataset.order = "10";
    root.dataset.title = "Route Inventory";

    const head = document.createElement("div");
    head.className = "umw-inv-head";

    const headRow = document.createElement("div");
    headRow.className = "umw-inv-head-row";
    const heading = document.createElement("strong");
    heading.textContent = "Route Inventory";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.textContent = "Refresh";
    headRow.append(heading, refreshBtn);

    const tagsEl = document.createElement("div");
    tagsEl.className = "umw-inv-tags";
    const ruleMeta = document.createElement("div");
    ruleMeta.className = "umw-inv-meta";
    head.append(headRow, tagsEl, ruleMeta);

    const listEl = document.createElement("div");
    listEl.className = "umw-inv-list";
    listEl.textContent = "Loading route inventory…";

    root.append(head, listEl);
    region.append(root);

    let disposed = false;
    let fetchAbort = null;
    let inventoryData = null;
    let loadError = "";
    let latestClassification = null;

    function renderError(message) {
      heading.textContent = "Route Inventory";
      tagsEl.replaceChildren();
      ruleMeta.textContent = "";
      const errBox = document.createElement("div");
      errBox.className = "umw-inv-error";
      const msg = document.createElement("div");
      msg.textContent = `Could not load GET /api/inventory: ${message}`;
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "btn secondary sm";
      retryBtn.style.alignSelf = "flex-start";
      retryBtn.textContent = "Retry";
      retryBtn.onclick = () => void loadInventory();
      errBox.append(msg, retryBtn);
      listEl.replaceChildren(errBox);
    }

    function render() {
      if (loadError) {
        renderError(loadError);
        return;
      }
      if (!inventoryData) {
        listEl.textContent = "Loading route inventory…";
        return;
      }

      const routes = inventoryData.routes ?? [];
      const clf = inventoryData.classifier ?? {};
      const clar = inventoryData.questions?.needs_clarification;

      heading.textContent = `Route Inventory (${routes.length})`;

      const clfTag = document.createElement("span");
      clfTag.className = "tag info mono";
      clfTag.textContent = `${clf.model || "unknown"} (${clf.mode || "auto"})`;
      const fbTag = document.createElement("span");
      fbTag.className = "tag mono";
      fbTag.textContent = `fallback: ${clf.fallback || "none"}`;
      tagsEl.replaceChildren(clfTag, fbTag);

      ruleMeta.textContent = clar?.instructions
        ? `Clarification gate: ${clar.instructions}`
        : "";

      const cards = routes.map((route) => {
        const isActive = latestClassification?.intent === route.id;
        const card = document.createElement("div");
        card.className = `umw-inv-card${isActive ? " active" : ""}`;

        const cardHead = document.createElement("div");
        cardHead.className = "umw-inv-card-head";

        const left = document.createElement("div");
        left.className = "umw-inv-tags";
        const dot = document.createElement("span");
        dot.style.cssText = `width:8px;height:8px;border-radius:50%;display:inline-block;background:${route.accent || "var(--ink-3)"};`;
        const title = document.createElement("strong");
        title.textContent = route.label;
        const widgetTag = document.createElement("span");
        widgetTag.className = "tag mono";
        widgetTag.textContent = route.widget || route.mode;
        left.append(dot, title, widgetTag);

        const right = document.createElement("div");
        right.className = "umw-inv-tags";
        const probs = latestClassification?.probabilities;
        if (probs && typeof probs[route.id] === "number") {
          const probTag = document.createElement("span");
          probTag.className = `tag mono${isActive ? " info" : ""}`;
          probTag.textContent = `${Math.round(probs[route.id] * 100)}%`;
          right.append(probTag);
        }
        const subTag = document.createElement("span");
        subTag.className = "tag info mono";
        subTag.textContent = route.submodel;
        right.append(subTag);

        cardHead.append(left, right);

        const criteriaEl = document.createElement("div");
        criteriaEl.className = "umw-inv-meta";
        criteriaEl.textContent = `Criteria: ${route.criteria}`;

        const questionEl = document.createElement("div");
        questionEl.style.cssText = "font-size:var(--text-xs);color:var(--ink-2);line-height:1.4;";
        questionEl.textContent = route.question
          ? `Question: "${route.question}" · Chips: ${(route.chips ?? []).join(" | ")}`
          : "Question: none (answers immediately with no chips)";

        const actionsEl = document.createElement("div");
        actionsEl.className = "umw-inv-actions";
        for (const sample of route.samplePrompts ?? []) {
          const tryBtn = document.createElement("button");
          tryBtn.type = "button";
          tryBtn.className = "umw-inv-try";
          tryBtn.textContent = `Try: "${sample}"`;
          tryBtn.onclick = () => {
            window.dispatchEvent(
              new CustomEvent("lab38:try-prompt", { detail: { text: sample } }),
            );
          };
          actionsEl.append(tryBtn);
        }

        const previewBtn = document.createElement("button");
        previewBtn.type = "button";
        previewBtn.className = "btn ghost sm";
        previewBtn.textContent = "Preview widget";
        previewBtn.onclick = () => {
          window.dispatchEvent(
            new CustomEvent("lab38:preview-route", {
              detail: { route, routes },
            }),
          );
        };
        actionsEl.append(previewBtn);

        card.append(cardHead, criteriaEl, questionEl, actionsEl);
        return card;
      });

      listEl.replaceChildren(...cards);
    }

    async function loadInventory() {
      fetchAbort?.abort();
      fetchAbort = new AbortController();
      loadError = "";
      refreshBtn.disabled = true;
      try {
        const res = await fetch(apiUrl("/api/inventory"), {
          signal: fetchAbort.signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} (restart Lab 38 server if updated)`);
        }
        const data = await res.json();
        if (!disposed) {
          inventoryData = data;
          render();
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        loadError = err?.message || "Failed to fetch inventory";
        render();
      } finally {
        if (!disposed) refreshBtn.disabled = false;
      }
    }

    const onClassified = (ev) => {
      latestClassification = ev?.detail ?? null;
      if (inventoryData && !loadError) render();
    };

    refreshBtn.onclick = () => void loadInventory();
    window.addEventListener("lab38:classified", onClassified);
    void loadInventory();

    return () => {
      disposed = true;
      fetchAbort?.abort();
      window.removeEventListener("lab38:classified", onClassified);
      root.remove();
      style.remove();
    };
  },
};
