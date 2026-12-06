/**
 * Umwelten Shell built-in component: `focus-layout`
 *
 * Distraction-free single-stage centered reading layout (ADR 0034). Keeps
 * every adopted panel live in the DOM via `[data-focus-slot="hidden"]` and
 * exposes a compact pill bar at the top for switching between any panel, with
 * clean LIFO disposal back to `shell:region`.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

const IGNORED_TAGS = new Set(["STYLE", "SCRIPT", "LINK", "TEMPLATE", "DIALOG"]);

const CSS = `
body.umw-focus-active {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  padding: var(--gutter);
  gap: var(--gutter);
}
body.umw-focus-active > main#region {
  flex: 1;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  padding: 0;
}
.umw-focus-wrap {
  width: min(940px, 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 1;
}
.umw-focus-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  user-select: none;
}
.umw-focus-stage {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.umw-focus-stage > [data-focus-slot="hidden"] { display: none !important; }
.umw-focus-stage > [data-focus-slot="active"] { flex: 1; }
`;

export default {
  name: "focus-layout",
  inject: [regionKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const topbar = document.querySelector("header.topbar");

    // Solo pages (/shell/solo/<id>/) have no header.topbar; keep them clean.
    if (!topbar && !config?.forceMount) {
      return () => {};
    }

    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.append(style);
    document.body.classList.add("umw-focus-active");

    const wrap = document.createElement("div");
    wrap.className = "umw-focus-wrap";
    wrap.dataset.customLayout = "focus";

    const bar = document.createElement("nav");
    bar.className = "umw-focus-bar";
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "Focus panel switcher");

    const stage = document.createElement("div");
    stage.className = "umw-focus-stage";

    wrap.append(bar, stage);
    region.append(wrap);

    const panels = new Map();
    const btns = new Map();
    let activeId = null;
    let seq = 0;

    function render() {
      const list = [...panels.values()];
      if (list.length && !list.some((p) => p.id === activeId)) {
        activeId = list[0].id;
      }
      const ids = new Set(list.map((p) => p.id));
      for (const [id, b] of [...btns.entries()]) {
        if (!ids.has(id)) {
          b.remove();
          btns.delete(id);
        }
      }
      for (const p of list) {
        let b = btns.get(p.id);
        if (!b) {
          b = document.createElement("button");
          b.type = "button";
          b.className = "umw-wb-tab";
          b.setAttribute("role", "tab");
          b.dataset.panelId = p.id;
          btns.set(p.id, b);
          bar.append(b);
        }
        b.textContent = p.title;
        b.setAttribute("aria-selected", p.id === activeId ? "true" : "false");
        b.onclick = () => {
          activeId = p.id;
          render();
        };
        if (p.element.parentElement !== stage) stage.append(p.element);
        p.element.dataset.focusSlot = p.id === activeId ? "active" : "hidden";
      }
    }

    ctx.provide(workbenchKey, {
      activate(_z, id) {
        if (panels.has(id)) {
          activeId = id;
          render();
        }
      },
      openRightTab(id) {
        if (panels.has(id)) {
          activeId = id;
          render();
        }
      },
      toggleSplit() {},
      toggleRail() {},
      getState() {
        return {
          leftWidth: 0,
          rightWidth: 0,
          leftCollapsed: true,
          rightCollapsed: true,
          splitMode: "focus",
          activeCenterId: activeId,
          activeRightId: null,
          secondaryRightId: null,
          panels: [...panels.values()].map((p) => ({ id: p.id, title: p.title, zone: "center", order: p.seq })),
        };
      },
    });

    function adopt(el) {
      if (!el || el === wrap || el.nodeType !== 1) return;
      if (el.dataset?.customLayout || el.dataset?.workbenchIgnore === "true" || IGNORED_TAGS.has(el.tagName)) return;
      const id = el.dataset?.component || el.id || `panel-${++seq}`;
      const title = el.dataset?.title || el.querySelector?.("h2, h1")?.textContent?.trim() || id;
      panels.set(id, { id, title, element: el, seq: ++seq });
      render();
    }

    for (const child of [...region.children]) adopt(child);
    const obs = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) adopt(n);
    });
    obs.observe(region, { childList: true });
    render();

    return () => {
      obs.disconnect();
      document.body.classList.remove("umw-focus-active");
      for (const p of panels.values()) {
        delete p.element.dataset.focusSlot;
        region.append(p.element);
      }
      wrap.remove();
      style.remove();
    };
  },
};
