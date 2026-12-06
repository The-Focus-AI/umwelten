/**
 * Umwelten Shell built-in component: `bottom-dock-layout`
 *
 * Alternate ADR 0034 layout component replacing `workbench-layout` without
 * editing any panel component:
 * - Full-width Top Center Stage with horizontal tabs
 * - Collapsible, vertically drag-resizable Bottom Dock Drawer for tool/right panels
 * - Zero DOM re-parenting when switching tabs (iframes & scroll state survive)
 * - Clean LIFO disposal returning all adopted panels back to `shell:region`
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

const IGNORED_TAGS = new Set(["STYLE", "SCRIPT", "LINK", "TEMPLATE", "DIALOG"]);

const CSS = `
body.umw-dock-active {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100vh;
  height: 100dvh;
  padding: var(--gutter);
  gap: var(--gutter);
  overflow: hidden;
}
body.umw-dock-active > main#region {
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  overflow: hidden;
}
body.umw-dock-resizing { user-select: none; cursor: row-resize; }
body.umw-dock-resizing iframe { pointer-events: none; }
.umw-dock {
  --dock-h: 280px;
  display: flex;
  flex-direction: column;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 0;
}
.umw-dock-main {
  flex: 1;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  overflow: hidden;
}
.umw-dock-resizer {
  height: var(--gutter);
  flex-shrink: 0;
  cursor: row-resize;
  position: relative;
}
.umw-dock-resizer::after {
  content: "";
  position: absolute;
  left: 24px;
  right: 24px;
  top: 50%;
  height: 2px;
  transform: translateY(-50%);
  background: var(--border);
}
.umw-dock-drawer {
  height: var(--dock-h);
  min-height: 140px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-lg);
  overflow: hidden;
}
.umw-dock-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.umw-dock-body > [data-dock-slot="hidden"] { display: none !important; }
.umw-dock-body > [data-dock-slot="active"] {
  flex: 1 1 0;
  min-height: 0;
  overflow-y: auto;
  border: 0;
  border-radius: 0;
  padding: 14px 18px;
}
`;

function panelZone(el) {
  const z = el?.dataset?.zone;
  if (z === "left" || z === "center" || z === "right") return z;
  const c = el?.dataset?.component || "";
  if (c === "chat" || c === "kpi-strip" || c === "data-table" || c === "markdown-doc") {
    return "center";
  }
  return "right";
}

function panelTitle(el, id) {
  return el?.dataset?.title || el?.querySelector?.("h2, h1")?.textContent?.trim() || id;
}

export default {
  name: "bottom-dock-layout",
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
    document.body.classList.add("umw-dock-active");

    const root = document.createElement("div");
    root.className = "umw-dock";
    root.dataset.customLayout = "bottom-dock";

    const main = document.createElement("section");
    main.className = "umw-dock-main";
    const mainBar = document.createElement("div");
    mainBar.className = "umw-wb-tabs";
    const mainTabList = document.createElement("div");
    mainTabList.className = "umw-wb-tab-list";
    mainTabList.setAttribute("role", "tablist");
    const dockToggle = document.createElement("button");
    dockToggle.type = "button";
    dockToggle.className = "btn secondary sm";
    mainBar.append(mainTabList, dockToggle);
    const mainBody = document.createElement("div");
    mainBody.className = "umw-dock-body";
    main.append(mainBar, mainBody);

    const resizer = document.createElement("div");
    resizer.className = "umw-dock-resizer";

    const drawer = document.createElement("section");
    drawer.className = "umw-dock-drawer";
    const drawerBar = document.createElement("div");
    drawerBar.className = "umw-wb-tabs";
    const drawerTabList = document.createElement("div");
    drawerTabList.className = "umw-wb-tab-list";
    drawerTabList.setAttribute("role", "tablist");
    drawerBar.append(drawerTabList);
    const drawerBody = document.createElement("div");
    drawerBody.className = "umw-dock-body";
    drawer.append(drawerBar, drawerBody);

    root.append(main, resizer, drawer);
    region.append(root);

    const panels = new Map();
    const mainBtns = new Map();
    const drawerBtns = new Map();
    let dockOpen = true;
    let dockHeight = 290;
    let activeMainId = null;
    let activeDrawerId = null;
    let seq = 0;

    function render() {
      root.style.setProperty("--dock-h", `${dockHeight}px`);
      drawer.hidden = !dockOpen;
      resizer.hidden = !dockOpen;
      dockToggle.textContent = dockOpen ? "Hide Bottom Dock" : "Show Bottom Dock";

      const mainList = [...panels.values()].filter((p) => p.group === "main");
      const drawerList = [...panels.values()].filter((p) => p.group === "drawer");

      if (mainList.length && !mainList.some((p) => p.id === activeMainId)) {
        activeMainId = mainList[0].id;
      }
      if (drawerList.length && !drawerList.some((p) => p.id === activeDrawerId)) {
        activeDrawerId = drawerList[0].id;
      }

      for (const [list, container, btnMap, activeId, setActive] of [
        [mainList, mainTabList, mainBtns, activeMainId, (id) => { activeMainId = id; render(); }],
        [drawerList, drawerTabList, drawerBtns, activeDrawerId, (id) => { activeDrawerId = id; dockOpen = true; render(); }],
      ]) {
        const ids = new Set(list.map((p) => p.id));
        for (const [id, b] of [...btnMap.entries()]) {
          if (!ids.has(id)) {
            b.remove();
            btnMap.delete(id);
          }
        }
        for (const p of list) {
          let b = btnMap.get(p.id);
          if (!b) {
            b = document.createElement("button");
            b.type = "button";
            b.className = "umw-wb-tab";
            b.setAttribute("role", "tab");
            b.dataset.panelId = p.id;
            btnMap.set(p.id, b);
            container.append(b);
          }
          b.textContent = p.title;
          b.setAttribute("aria-selected", p.id === activeId ? "true" : "false");
          b.onclick = () => setActive(p.id);

          const slotHost = p.group === "main" ? mainBody : drawerBody;
          if (p.element.parentElement !== slotHost) slotHost.append(p.element);
          p.element.dataset.dockSlot = p.id === activeId ? "active" : "hidden";
        }
      }
    }

    const api = {
      activate(zone, id) {
        const p = panels.get(id);
        if (!p) return;
        if (p.group === "main") activeMainId = id;
        else { activeDrawerId = id; dockOpen = true; }
        render();
      },
      openRightTab(id) { api.activate("right", id); },
      toggleSplit() {},
      toggleRail() { dockOpen = !dockOpen; render(); },
      getState() {
        return {
          leftWidth: 0,
          rightWidth: dockHeight,
          leftCollapsed: true,
          rightCollapsed: !dockOpen,
          splitMode: "bottom-dock",
          activeCenterId: activeMainId,
          activeRightId: activeDrawerId,
          secondaryRightId: null,
          panels: [...panels.values()].map((p) => ({ id: p.id, title: p.title, zone: p.zone, order: p.seq })),
        };
      },
    };
    ctx.provide(workbenchKey, api);

    dockToggle.onclick = () => {
      dockOpen = !dockOpen;
      render();
    };

    let drag = null;
    const onMove = (e) => {
      if (!drag) return;
      const dy = drag.startY - e.clientY;
      dockHeight = Math.max(140, Math.min(520, drag.startH + dy));
      root.style.setProperty("--dock-h", `${dockHeight}px`);
    };
    const endDrag = () => {
      if (!drag) return;
      drag = null;
      document.body.classList.remove("umw-dock-resizing");
    };
    resizer.onpointerdown = (e) => {
      e.preventDefault();
      drag = { startY: e.clientY, startH: dockHeight };
      document.body.classList.add("umw-dock-resizing");
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", endDrag);
    window.addEventListener("pointercancel", endDrag);
    window.addEventListener("blur", endDrag);

    function adopt(el) {
      if (!el || el === root || el.nodeType !== 1) return;
      if (el.dataset?.customLayout || el.dataset?.workbenchIgnore === "true" || IGNORED_TAGS.has(el.tagName)) return;
      const id = el.dataset?.component || el.id || `panel-${++seq}`;
      const z = panelZone(el);
      panels.set(id, {
        id,
        title: panelTitle(el, id),
        zone: z,
        group: z === "center" ? "main" : "drawer",
        element: el,
        seq: ++seq,
      });
      render();
    }

    for (const child of [...region.children]) adopt(child);
    const obs = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) adopt(n);
    });
    obs.observe(region, { childList: true });
    render();

    return () => {
      endDrag();
      obs.disconnect();
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", endDrag);
      window.removeEventListener("pointercancel", endDrag);
      window.removeEventListener("blur", endDrag);
      document.body.classList.remove("umw-dock-active");
      for (const p of panels.values()) {
        delete p.element.dataset.dockSlot;
        region.append(p.element);
      }
      root.remove();
      style.remove();
    };
  },
};
