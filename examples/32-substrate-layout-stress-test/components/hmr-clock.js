/**
 * Lab 32 component: `hmr-clock` (Sibling Hot-Reload Target)
 *
 * Bumping the version stamp on `/api/hmr-bump` causes shell.js to call
 * loader.reload("hmr-clock") without touching sibling panels (`iframe-probe`,
 * `live-editor`, `selectable-text`).
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "hmr-clock",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "hmr-clock";
    card.dataset.zone = "center";
    card.dataset.title = "HMR Sibling";
    card.style.cssText = "display:flex;flex-direction:column;gap:8px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
    const h2 = document.createElement("h2");
    h2.style.margin = "0";
    h2.textContent = "HMR Sibling Panel";
    const genTag = document.createElement("span");
    genTag.className = "tag live";
    genTag.textContent = `mounted @ ${new Date().toLocaleTimeString()}`;
    head.append(h2, genTag);

    const info = document.createElement("p");
    info.className = "note";
    info.textContent = "Checking manifest version…";

    card.append(head, info);
    region.append(card);

    fetch(new URL("manifest.json", base))
      .then((r) => r.json())
      .then((m) => {
        const entry = (m.entries || []).find((e) => e.id === "hmr-clock");
        info.textContent = `Manifest version stamp: ${entry?.version ?? 1}. Reloading only this module keeps iframe-probe and live-editor untouched.`;
      })
      .catch(() => {});

    return () => {
      card.remove();
    };
  },
};
