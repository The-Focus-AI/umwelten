/**
 * Lab 32 component: `live-editor` (Right Pane — Input & Timer State Survival)
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");

export default {
  name: "live-editor",
  inject: [regionKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const id = config?.id || "live-editor";
    const title = config?.title || "Live Editor";

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
    const h2 = document.createElement("h2");
    h2.style.margin = "0";
    h2.textContent = title;
    const tickTag = document.createElement("span");
    tickTag.className = "tag";
    tickTag.textContent = "uptime: 0s";
    head.append(h2, tickTag);

    const note = document.createElement("p");
    note.className = "note";
    note.textContent =
      "Edit text below, switch tabs or toggle splits, and verify both your unsaved text and live timer keep running uninterrupted.";

    const textarea = document.createElement("textarea");
    textarea.className = "input mono";
    textarea.rows = 8;
    textarea.style.cssText = "width:100%;resize:vertical;";
    textarea.value = config?.initialText || "Initial draft note — edit me and switch tabs.";

    const counter = document.createElement("span");
    counter.className = "tag";
    const updateCount = () => {
      counter.textContent = `${textarea.value.length} chars`;
    };
    textarea.addEventListener("input", updateCount);
    updateCount();

    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      tickTag.textContent = `uptime: ${ticks}s`;
    }, 1000);

    card.append(head, note, textarea, counter);
    region.append(card);

    return () => {
      clearInterval(timer);
      card.remove();
    };
  },
};
