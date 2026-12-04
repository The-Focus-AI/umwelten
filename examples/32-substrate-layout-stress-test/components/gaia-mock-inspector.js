/**
 * Lab 32 Gaia Clone component: `gaia-mock-inspector`
 *
 * Reproduces Gaia Hub's right-pane `fleet-inspector` pattern: selects an agent,
 * switches between Workspace / Terminal / Chat sub-views inside an embedded iframe,
 * and activates its own workbench tab cleanly via `serviceKey("shell:workbench")`.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "gaia-mock-inspector",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "fleet-inspector";
    card.dataset.zone = "right";
    card.dataset.title = "Inspector";
    card.dataset.fill = "true";
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;height:100%;min-height:420px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
    const title = document.createElement("h2");
    title.style.margin = "0";
    title.textContent = "Inspector";

    const tabs = document.createElement("div");
    tabs.style.cssText = "display:flex;gap:4px;";
    const views = [
      { id: "workspace", label: "Workspace" },
      { id: "terminal", label: "Terminal (pi)" },
      { id: "chat", label: "Chat" },
    ];
    let activeView = "workspace";
    const tabBtns = new Map();

    let disposed = false;
    const frame = document.createElement("iframe");
    frame.style.cssText =
      "width:100%;flex:1;min-height:280px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--surface);";
    queueMicrotask(() => {
      if (!disposed) {
        frame.src = new URL("../../iframe-child.html?panel=workspace", base).href;
      }
    });

    const updateTabs = () => {
      for (const [id, btn] of tabBtns.entries()) {
        btn.className = id === activeView ? "btn primary sm" : "btn secondary sm";
      }
    };

    for (const v of views) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn secondary sm";
      btn.textContent = v.label;
      btn.onclick = () => {
        activeView = v.id;
        frame.src = new URL(`../../iframe-child.html?panel=${v.id}`, base).href;
        updateTabs();
      };
      tabBtns.set(v.id, btn);
      tabs.append(btn);
    }
    updateTabs();

    head.append(title, tabs);
    card.append(head, frame);
    region.append(card);

    const onInspect = () => {
      const wb = ctx.get(workbenchKey);
      if (wb?.openRightTab) wb.openRightTab("fleet-inspector");
      else document.querySelector('.umw-wb-tab[data-panel-id="fleet-inspector"]')?.click();
    };
    window.addEventListener("gaia:inspect-agent", onInspect);

    return () => {
      disposed = true;
      window.removeEventListener("gaia:inspect-agent", onInspect);
      card.remove();
    };
  },
};
