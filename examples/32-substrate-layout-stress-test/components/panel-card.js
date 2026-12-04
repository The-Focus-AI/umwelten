/**
 * Lab 32 component: `panel-card` (Configurable Center/Right Card)
 *
 * Mounts a realistic data/action panel parameterized via `config`:
 * `{ id, title, zone, body, rows, inspectButton }`.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");

export default {
  name: "panel-card",
  inject: [regionKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const id = config?.id || "panel-card";
    const title = config?.title || id;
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
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = config?.badge || zone;
    head.append(h2, tag);

    const p = document.createElement("p");
    p.className = "note";
    p.textContent =
      config?.body ||
      `Configured panel "${title}" mounted in ${zone}. Highlight text, scroll rows, or switch tabs — DOM state stays intact.`;

    card.append(head, p);

    if (config?.inspectButton) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn primary sm";
      btn.style.alignSelf = "flex-start";
      btn.textContent = "Inspect Selected Agent →";
      btn.onclick = () => {
        window.dispatchEvent(new CustomEvent("gaia:inspect-agent", { detail: { agentId: "habitat-alpha" } }));
      };
      card.append(btn);
    }

    const rowCount = typeof config?.rows === "number" ? config.rows : 6;
    if (rowCount > 0) {
      const ul = document.createElement("ul");
      ul.style.cssText = "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;";
      for (let i = 1; i <= rowCount; i++) {
        const li = document.createElement("li");
        li.className = "list-row";
        li.style.cursor = "default";
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = `${title} item #${i}`;
        const meta = document.createElement("span");
        meta.className = "meta";
        meta.textContent = `status: ok · rev-${i}`;
        li.append(name, meta);
        ul.append(li);
      }
      card.append(ul);
    }

    region.append(card);
    return () => card.remove();
  },
};
