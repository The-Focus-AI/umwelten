/**
 * Lab 32 component: `selectable-text` (Center Stage — Selection & Scroll Retention)
 *
 * Rich selectable prose + long scrollable log container to stress-test:
 * 1. Clicking and highlighting text inside panels vs. tab chrome.
 * 2. Preserving exact scrollTop across center tab switches and right splits.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");

export default {
  name: "selectable-text",
  inject: [regionKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const id = config?.id || "selectable-text";
    const title = config?.title || "Selectable Text";
    const zone = config?.zone || "center";

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = zone;
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
    const h2 = document.createElement("h2");
    h2.style.margin = "0";
    h2.textContent = title;
    const selTag = document.createElement("span");
    selTag.className = "tag";
    selTag.textContent = "selection: 0 chars";
    head.append(h2, selTag);

    const prose = document.createElement("p");
    prose.style.margin = "0";
    prose.textContent =
      "Try clicking tabs, splitting the right pane, and dragging selection across any sentence here. Tabs and nav chrome use user-select: none so double-clicks or drags near tabs never glitch layout chrome, while panel text highlights freely and keeps its scroll position.";

    const scrollBox = document.createElement("div");
    scrollBox.className = "scroll-stress-box";
    scrollBox.style.cssText =
      "max-height:240px;overflow-y:auto;border:1px solid var(--border);border-radius:var(--r-md);padding:10px 12px;background:var(--bg-subtle);font-family:var(--font-mono);font-size:12px;line-height:1.6;";

    for (let i = 1; i <= 80; i++) {
      const line = document.createElement("div");
      line.textContent = `[line ${String(i).padStart(2, "0")}] Spatiotemporal composability invariant: panel DOM stays anchored in zone container across tab changes.`;
      scrollBox.append(line);
    }

    const onSelectionChange = () => {
      const sel = window.getSelection?.();
      const text = sel ? sel.toString() : "";
      selTag.textContent = text ? `selection: ${text.length} chars` : "selection: 0 chars";
      selTag.className = text ? "tag info" : "tag";
    };
    document.addEventListener("selectionchange", onSelectionChange);

    card.append(head, prose, scrollBox);
    region.append(card);

    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      card.remove();
    };
  },
};
