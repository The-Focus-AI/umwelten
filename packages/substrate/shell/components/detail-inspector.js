/**
 * Umwelten Shell built-in component: `detail-inspector`
 *
 * Config: `{ title?, initialItem?, emptyText?, autoOpen?, zone? }`
 * Listens for `"shell:select"` CustomEvents from `data-table` or peer components.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "detail-inspector",
  inject: [regionKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const id = config?.id || "detail-inspector";
    const title = config?.title || "Detail Inspector";

    let currentItem = config?.initialItem ?? null;
    let sourceLabel = config?.initialSource || "selection";
    let mode = "kv";

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const actions = document.createElement("div");
    actions.className = "umw-panel-actions";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "btn secondary sm";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "btn ghost sm";
    copyBtn.textContent = "Copy JSON";
    actions.append(toggleBtn, copyBtn);
    head.append(h2, actions);

    const sourceTag = document.createElement("div");
    sourceTag.className = "note";
    const body = document.createElement("div");

    card.append(head, sourceTag, body);
    region.append(card);

    function render() {
      toggleBtn.textContent = mode === "kv" ? "Raw JSON" : "Formatted";
      if (!currentItem || typeof currentItem !== "object") {
        sourceTag.textContent = config?.emptyText || "Select any row in Data Table to inspect its properties.";
        copyBtn.disabled = true;
        body.replaceChildren();
        return;
      }
      copyBtn.disabled = false;
      sourceTag.textContent = `Source: ${sourceLabel}`;

      if (mode === "json") {
        const pre = document.createElement("pre");
        pre.className = "umw-kv-json";
        pre.textContent = JSON.stringify(currentItem, null, 2);
        body.replaceChildren(pre);
        return;
      }

      const dl = document.createElement("dl");
      dl.className = "umw-kv-grid";
      for (const [k, v] of Object.entries(currentItem)) {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.textContent = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "—");
        dl.append(dt, dd);
      }
      body.replaceChildren(dl);
    }

    toggleBtn.onclick = () => {
      mode = mode === "kv" ? "json" : "kv";
      render();
    };

    copyBtn.onclick = () => {
      if (!currentItem) return;
      const json = JSON.stringify(currentItem, null, 2);
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(json).catch(() => {});
      }
      copyBtn.textContent = "Copied";
      setTimeout(() => {
        copyBtn.textContent = "Copy JSON";
      }, 1200);
    };

    const onSelect = (e) => {
      const detail = e?.detail;
      if (!detail || !detail.item) return;
      currentItem = detail.item;
      sourceLabel = detail.title || detail.source || "selection";
      render();
      if (config?.autoOpen) {
        ctx.get(workbenchKey)?.openRightTab?.(id);
      }
    };
    window.addEventListener("shell:select", onSelect);
    render();

    return () => {
      window.removeEventListener("shell:select", onSelect);
      card.remove();
    };
  },
};
