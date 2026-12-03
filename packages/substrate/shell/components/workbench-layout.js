/**
 * Umwelten Shell built-in component: `workbench-layout`
 *
 * Open 3-rail IDE workbench layout (Left Rail | Center Stage | Right Pane with
 * Tabs & Splits). Plain ESM, zero build step.
 *
 * Provides `serviceKey("shell:workbench")` for programmatic panel registration
 * AND observes `shell:region` so standard/custom components (`chat`, `workspace`,
 * `terminal`, `beats`, `connections`, `traces`, `fleet-connections`, `custom:*`)
 * automatically land in sensible zones without needing to know about the workbench.
 *
 * Respects ADR 0034 (`custom:layout`): disposal cleanly restores `shell:region`.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
export const workbenchKey = serviceKey("shell:workbench");

const STORAGE_KEY = "umw.workbench.v1";

const DEFAULT_STATE = {
  leftWidth: 230,
  rightWidth: 520,
  leftCollapsed: false,
  rightCollapsed: false,
  splitMode: "none",
  activeCenterId: null,
  activeRightId: null,
  secondaryRightId: null,
};

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function readStoredState() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    return {
      leftWidth:
        typeof parsed.leftWidth === "number" ? clamp(parsed.leftWidth, 160, 440) : DEFAULT_STATE.leftWidth,
      rightWidth:
        typeof parsed.rightWidth === "number" ? clamp(parsed.rightWidth, 280, 980) : DEFAULT_STATE.rightWidth,
      leftCollapsed: Boolean(parsed.leftCollapsed),
      rightCollapsed: Boolean(parsed.rightCollapsed),
      splitMode:
        parsed.splitMode === "vertical" || parsed.splitMode === "horizontal" ? parsed.splitMode : "none",
      activeCenterId: typeof parsed.activeCenterId === "string" ? parsed.activeCenterId : null,
      activeRightId: typeof parsed.activeRightId === "string" ? parsed.activeRightId : null,
      secondaryRightId: typeof parsed.secondaryRightId === "string" ? parsed.secondaryRightId : null,
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function writeStoredState(state) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage errors (e.g. private browsing or restricted contexts)
  }
}

export function inferZone(el) {
  const explicit = el?.dataset?.zone;
  if (explicit === "left" || explicit === "center" || explicit === "right") {
    return explicit;
  }
  const comp = el?.dataset?.component || el?.id || "";
  if (comp === "chat") return "center";
  if (comp === "fleet-connections" || comp === "sessions" || comp === "nav") return "left";
  return "right";
}

function inferTitle(el, id) {
  if (el?.dataset?.title) return el.dataset.title;
  const heading = el?.querySelector?.("h2, h1");
  const text = heading?.textContent?.trim();
  if (text) return text;
  return id
    .replace(/^custom:/, "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function inferOrder(id, zone) {
  const defaults = {
    "fleet-connections": 10,
    sessions: 20,
    chat: 10,
    workspace: 10,
    terminal: 20,
    beats: 30,
    connections: 40,
    traces: 50,
  };
  return defaults[id] ?? (zone === "right" ? 80 : 50);
}

export default {
  name: "workbench-layout",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const state = readStoredState();

    document.body.classList.add("umw-wb-active");

    const wb = document.createElement("div");
    wb.className = "umw-workbench";
    wb.dataset.workbenchShell = "true";

    // ── Left Rail ──
    const leftRail = document.createElement("aside");
    leftRail.className = "umw-wb-rail";
    leftRail.setAttribute("aria-label", "Workbench navigation");

    const leftHead = document.createElement("div");
    leftHead.className = "umw-wb-pane-head";
    const leftTitle = document.createElement("span");
    leftTitle.className = "umw-wb-pane-title";
    leftTitle.textContent = "Workbench";
    const leftCollapseBtn = document.createElement("button");
    leftCollapseBtn.type = "button";
    leftCollapseBtn.className = "btn ghost sm";
    leftCollapseBtn.title = "Collapse left rail";
    leftCollapseBtn.textContent = "‹";
    leftHead.append(leftTitle, leftCollapseBtn);

    const navSection = document.createElement("div");
    navSection.className = "umw-wb-nav";
    const leftPanelsWrap = document.createElement("div");
    leftPanelsWrap.className = "umw-wb-left-panels";
    leftRail.append(leftHead, navSection, leftPanelsWrap);

    // ── Resizer Left ──
    const resizerLeft = document.createElement("div");
    resizerLeft.className = "umw-wb-resizer";
    resizerLeft.dataset.resizer = "left";
    resizerLeft.setAttribute("role", "separator");
    resizerLeft.setAttribute("aria-orientation", "vertical");
    resizerLeft.title = "Drag to resize left rail";

    // ── Center Stage ──
    const centerStage = document.createElement("section");
    centerStage.className = "umw-wb-center";
    centerStage.setAttribute("aria-label", "Main stage");

    const centerTabs = document.createElement("div");
    centerTabs.className = "umw-wb-tabs umw-wb-center-tabs";
    centerTabs.hidden = true;
    const centerBody = document.createElement("div");
    centerBody.className = "umw-wb-center-body";
    centerStage.append(centerTabs, centerBody);

    // ── Resizer Right ──
    const resizerRight = document.createElement("div");
    resizerRight.className = "umw-wb-resizer";
    resizerRight.dataset.resizer = "right";
    resizerRight.setAttribute("role", "separator");
    resizerRight.setAttribute("aria-orientation", "vertical");
    resizerRight.title = "Drag to resize right pane";

    // ── Right Pane (Tabs & Splits) ──
    const rightPane = document.createElement("aside");
    rightPane.className = "umw-wb-right";
    rightPane.setAttribute("aria-label", "Tools and inspector");

    const rightBar = document.createElement("div");
    rightBar.className = "umw-wb-tabs";
    const rightTabList = document.createElement("div");
    rightTabList.className = "umw-wb-tab-list";
    rightTabList.setAttribute("role", "tablist");

    const rightActions = document.createElement("div");
    rightActions.className = "umw-wb-tab-actions";

    const secondarySelect = document.createElement("select");
    secondarySelect.className = "umw-wb-split-select";
    secondarySelect.setAttribute("aria-label", "Secondary split panel");
    secondarySelect.hidden = true;

    const splitBtn = document.createElement("button");
    splitBtn.type = "button";
    splitBtn.className = "btn ghost sm";
    splitBtn.title = "Toggle split view (Single / Columns / Rows)";

    const rightCollapseBtn = document.createElement("button");
    rightCollapseBtn.type = "button";
    rightCollapseBtn.className = "btn ghost sm";
    rightCollapseBtn.title = "Collapse right pane";
    rightCollapseBtn.textContent = "›";

    rightActions.append(secondarySelect, splitBtn, rightCollapseBtn);
    rightBar.append(rightTabList, rightActions);

    const rightBody = document.createElement("div");
    rightBody.className = "umw-wb-right-body";
    const slotPrimary = document.createElement("div");
    slotPrimary.className = "umw-wb-slot";
    slotPrimary.dataset.slot = "primary";
    const slotSecondary = document.createElement("div");
    slotSecondary.className = "umw-wb-slot";
    slotSecondary.dataset.slot = "secondary";
    slotSecondary.hidden = true;
    rightBody.append(slotPrimary, slotSecondary);
    rightPane.append(rightBar, rightBody);

    // Hidden parking area for inactive panels so live state/WebSockets stay mounted
    const parking = document.createElement("div");
    parking.className = "umw-wb-parking";
    parking.hidden = true;

    wb.append(leftRail, resizerLeft, centerStage, resizerRight, rightPane, parking);
    region.append(wb);

    // Topbar toggles so collapsed rails can always be re-opened cleanly
    const topbar = document.querySelector("header.topbar");
    const topbarActions = document.createElement("div");
    topbarActions.className = "umw-wb-topbar-actions";
    const topLeftBtn = document.createElement("button");
    topLeftBtn.type = "button";
    topLeftBtn.className = "btn secondary sm";
    const topRightBtn = document.createElement("button");
    topRightBtn.type = "button";
    topRightBtn.className = "btn secondary sm";
    topbarActions.append(topLeftBtn, topRightBtn);
    if (topbar) topbar.append(topbarActions);

    /** @type {Map<string, { id: string; title: string; zone: "left"|"center"|"right"; order: number; element: HTMLElement; closeable: boolean; onActivate?: () => void; adopted: boolean; seq: number }>} */
    const panels = new Map();
    let seq = 0;
    let movingDom = false;

    function panelsIn(zone) {
      return [...panels.values()]
        .filter((p) => p.zone === zone)
        .sort((a, b) => a.order - b.order || a.seq - b.seq);
    }

    function applyGeometry() {
      wb.style.setProperty("--wb-left-w", `${state.leftWidth}px`);
      wb.style.setProperty("--wb-right-w", `${state.rightWidth}px`);
      wb.classList.toggle("is-left-collapsed", state.leftCollapsed);
      wb.classList.toggle("is-right-collapsed", state.rightCollapsed);
      leftRail.hidden = state.leftCollapsed;
      resizerLeft.hidden = state.leftCollapsed;
      rightPane.hidden = state.rightCollapsed;
      resizerRight.hidden = state.rightCollapsed;
      topLeftBtn.textContent = state.leftCollapsed ? "Show rail" : "Hide rail";
      topLeftBtn.setAttribute("aria-expanded", String(!state.leftCollapsed));
      topRightBtn.textContent = state.rightCollapsed ? "Show panels" : "Hide panels";
      topRightBtn.setAttribute("aria-expanded", String(!state.rightCollapsed));
    }

    function moveElement(el, targetParent) {
      if (el.parentElement === targetParent) return;
      movingDom = true;
      try {
        targetParent.append(el);
      } finally {
        movingDom = false;
      }
    }

    function render() {
      applyGeometry();

      const leftList = panelsIn("left");
      const centerList = panelsIn("center");
      const rightList = panelsIn("right");

      // Ensure valid active selections
      if (centerList.length && !centerList.some((p) => p.id === state.activeCenterId)) {
        state.activeCenterId = centerList[0].id;
      }
      if (!centerList.length) state.activeCenterId = null;

      if (rightList.length && !rightList.some((p) => p.id === state.activeRightId)) {
        state.activeRightId = rightList[0].id;
      }
      if (!rightList.length) state.activeRightId = null;

      if (state.splitMode !== "none" && rightList.length > 1) {
        if (
          !state.secondaryRightId ||
          !rightList.some((p) => p.id === state.secondaryRightId) ||
          state.secondaryRightId === state.activeRightId
        ) {
          const fallback = rightList.find((p) => p.id !== state.activeRightId);
          state.secondaryRightId = fallback ? fallback.id : null;
        }
      } else if (rightList.length <= 1) {
        state.secondaryRightId = null;
      }

      // Render Left Rail panels
      for (const p of leftList) {
        p.element.hidden = false;
        moveElement(p.element, leftPanelsWrap);
      }

      // Render Left Rail workbench navigator
      navSection.replaceChildren();
      if (centerList.length > 0) {
        const grp = document.createElement("div");
        grp.className = "umw-wb-nav-group";
        const lbl = document.createElement("div");
        lbl.className = "umw-wb-nav-label";
        lbl.textContent = "Views";
        grp.append(lbl);
        for (const p of centerList) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-nav-item";
          btn.setAttribute("aria-current", p.id === state.activeCenterId ? "true" : "false");
          btn.textContent = p.title;
          btn.onclick = () => api.activate("center", p.id);
          grp.append(btn);
        }
        navSection.append(grp);
      }
      if (rightList.length > 0) {
        const grp = document.createElement("div");
        grp.className = "umw-wb-nav-group";
        const lbl = document.createElement("div");
        lbl.className = "umw-wb-nav-label";
        lbl.textContent = "Panels";
        grp.append(lbl);
        for (const p of rightList) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-nav-item";
          const activeInRight =
            !state.rightCollapsed &&
            (p.id === state.activeRightId ||
              (state.splitMode !== "none" && p.id === state.secondaryRightId));
          btn.setAttribute("aria-current", activeInRight ? "true" : "false");
          btn.textContent = p.title;
          btn.onclick = () => api.openRightTab(p.id);
          grp.append(btn);
        }
        navSection.append(grp);
      }

      // Render Center Stage tabs & active panel
      centerTabs.replaceChildren();
      centerTabs.hidden = centerList.length <= 1;
      for (const p of centerList) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "umw-wb-tab";
        tab.setAttribute("aria-selected", p.id === state.activeCenterId ? "true" : "false");
        tab.textContent = p.title;
        tab.onclick = () => api.activate("center", p.id);
        centerTabs.append(tab);

        if (p.id === state.activeCenterId) {
          p.element.hidden = false;
          moveElement(p.element, centerBody);
        } else {
          p.element.hidden = true;
          moveElement(p.element, parking);
        }
      }

      // Render Right Pane tabs & split slots
      rightTabList.replaceChildren();
      for (const p of rightList) {
        const tab = document.createElement("div");
        tab.className = "umw-wb-tab-wrap";
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "umw-wb-tab";
        btn.setAttribute("role", "tab");
        const isPrimary = p.id === state.activeRightId;
        const isSecondary =
          state.splitMode !== "none" &&
          state.secondaryRightId &&
          p.id === state.secondaryRightId;
        btn.setAttribute("aria-selected", isPrimary ? "true" : "false");
        if (isSecondary) btn.dataset.secondary = "true";
        btn.textContent = isSecondary ? `${p.title} (2)` : p.title;
        btn.onclick = () => api.openRightTab(p.id);
        tab.append(btn);

        if (p.closeable) {
          const closeBtn = document.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "umw-wb-tab-close";
          closeBtn.title = `Close ${p.title}`;
          closeBtn.textContent = "×";
          closeBtn.onclick = (e) => {
            e.stopPropagation();
            unregister(p.id);
          };
          tab.append(closeBtn);
        }
        rightTabList.append(tab);
      }

      // Split controls
      const canSplit = rightList.length > 1;
      splitBtn.disabled = !canSplit;
      splitBtn.textContent =
        state.splitMode === "vertical"
          ? "Split |"
          : state.splitMode === "horizontal"
            ? "Split —"
            : "Split";
      rightBody.dataset.split = canSplit ? state.splitMode : "none";

      secondarySelect.replaceChildren();
      const showSplit = canSplit && state.splitMode !== "none";
      secondarySelect.hidden = !showSplit;
      slotSecondary.hidden = !showSplit;
      if (showSplit) {
        for (const p of rightList) {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = `2: ${p.title}`;
          opt.selected = p.id === state.secondaryRightId;
          secondarySelect.append(opt);
        }
      }

      for (const p of rightList) {
        if (p.id === state.activeRightId) {
          p.element.hidden = false;
          moveElement(p.element, slotPrimary);
        } else if (showSplit && p.id === state.secondaryRightId) {
          p.element.hidden = false;
          moveElement(p.element, slotSecondary);
        } else {
          p.element.hidden = true;
          moveElement(p.element, parking);
        }
      }
    }

    function unregister(id) {
      const existing = panels.get(id);
      if (!existing) return;
      panels.delete(id);
      if (state.activeCenterId === id) state.activeCenterId = null;
      if (state.activeRightId === id) state.activeRightId = null;
      if (state.secondaryRightId === id) state.secondaryRightId = null;
      render();
    }

    function registerPanelInternal(spec, adopted = false) {
      if (!spec || !spec.id || !spec.element) {
        throw new Error("registerPanel requires { id, element }");
      }
      const zone =
        spec.zone === "left" || spec.zone === "center" || spec.zone === "right"
          ? spec.zone
          : inferZone(spec.element);
      const prev = panels.get(spec.id);
      panels.set(spec.id, {
        id: spec.id,
        title: spec.title || inferTitle(spec.element, spec.id),
        zone,
        order: typeof spec.order === "number" ? spec.order : inferOrder(spec.id, zone),
        element: spec.element,
        closeable: Boolean(spec.closeable),
        onActivate: typeof spec.onActivate === "function" ? spec.onActivate : undefined,
        adopted,
        seq: prev ? prev.seq : ++seq,
      });
      render();
      return () => unregister(spec.id);
    }

    const api = {
      registerPanel(spec) {
        return registerPanelInternal(spec, false);
      },
      activate(zone, id) {
        const panel = panels.get(id);
        if (!panel) return;
        if (zone === "center" || panel.zone === "center") {
          state.activeCenterId = id;
        } else if (zone === "right" || panel.zone === "right") {
          if (state.splitMode !== "none" && state.secondaryRightId === id) {
            state.secondaryRightId = state.activeRightId;
          }
          state.activeRightId = id;
          state.rightCollapsed = false;
        } else if (zone === "left" || panel.zone === "left") {
          state.leftCollapsed = false;
        }
        writeStoredState(state);
        render();
        panel.onActivate?.();
      },
      openRightTab(id) {
        api.activate("right", id);
      },
      toggleSplit(mode) {
        if (mode === "none" || mode === "vertical" || mode === "horizontal") {
          state.splitMode = mode;
        } else {
          state.splitMode =
            state.splitMode === "none"
              ? "vertical"
              : state.splitMode === "vertical"
                ? "horizontal"
                : "none";
        }
        writeStoredState(state);
        render();
      },
      toggleRail(side, force) {
        if (side === "left") {
          state.leftCollapsed = typeof force === "boolean" ? force : !state.leftCollapsed;
        } else if (side === "right") {
          state.rightCollapsed = typeof force === "boolean" ? force : !state.rightCollapsed;
        }
        writeStoredState(state);
        render();
      },
      getState() {
        return {
          ...state,
          panels: [...panels.values()].map((p) => ({
            id: p.id,
            title: p.title,
            zone: p.zone,
            order: p.order,
          })),
        };
      },
    };

    ctx.provide(workbenchKey, api);

    // Wire UI controls
    leftCollapseBtn.onclick = () => api.toggleRail("left", true);
    rightCollapseBtn.onclick = () => api.toggleRail("right", true);
    topLeftBtn.onclick = () => api.toggleRail("left");
    topRightBtn.onclick = () => api.toggleRail("right");
    splitBtn.onclick = () => api.toggleSplit();
    secondarySelect.onchange = () => {
      const next = secondarySelect.value;
      if (next === state.activeRightId) {
        state.secondaryRightId = state.activeRightId;
      }
      state.secondaryRightId = next;
      writeStoredState(state);
      render();
      panels.get(next)?.onActivate?.();
    };

    // Drag-resizers
    let activeDrag = null;
    function onPointerMove(e) {
      if (!activeDrag) return;
      const dx = e.clientX - activeDrag.startX;
      if (activeDrag.side === "left") {
        state.leftWidth = clamp(activeDrag.startW + dx, 160, 440);
      } else {
        state.rightWidth = clamp(activeDrag.startW - dx, 280, 980);
      }
      applyGeometry();
    }
    function onPointerUp() {
      if (!activeDrag) return;
      activeDrag = null;
      document.body.classList.remove("umw-wb-resizing");
      writeStoredState(state);
    }
    resizerLeft.onpointerdown = (e) => {
      e.preventDefault();
      activeDrag = { side: "left", startX: e.clientX, startW: state.leftWidth };
      document.body.classList.add("umw-wb-resizing");
    };
    resizerRight.onpointerdown = (e) => {
      e.preventDefault();
      activeDrag = { side: "right", startX: e.clientX, startW: state.rightWidth };
      document.body.classList.add("umw-wb-resizing");
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);

    // Adopt any existing children in shell:region (excluding wb itself)
    function adoptElement(el) {
      if (!el || el === wb || el.nodeType !== 1) return;
      if (el.dataset?.workbenchShell === "true") return;
      const id = el.dataset?.component || el.id || `panel-${seq + 1}`;
      registerPanelInternal(
        {
          id,
          title: inferTitle(el, id),
          zone: inferZone(el),
          order: inferOrder(id, inferZone(el)),
          element: el,
        },
        true,
      );
    }

    for (const child of [...region.children]) {
      adoptElement(child);
    }

    const regionObserver = new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.addedNodes) {
          adoptElement(node);
        }
      }
    });
    regionObserver.observe(region, { childList: true });

    // Detect external removals (e.g. component unmount / HMR reload) from slots/parking
    const removalObserver = new MutationObserver((records) => {
      if (movingDom) return;
      for (const rec of records) {
        for (const node of rec.removedNodes) {
          if (node.nodeType !== 1) continue;
          for (const [id, p] of panels.entries()) {
            if (p.element === node) {
              unregister(id);
            }
          }
        }
      }
    });
    for (const container of [leftPanelsWrap, centerBody, slotPrimary, slotSecondary, parking]) {
      removalObserver.observe(container, { childList: true });
    }

    render();

    return () => {
      regionObserver.disconnect();
      removalObserver.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      document.body.classList.remove("umw-wb-resizing");
      document.body.classList.remove("umw-wb-active");

      // Restore adopted elements cleanly back to shell:region
      movingDom = true;
      try {
        for (const p of [...panels.values()]) {
          if (p.adopted) {
            p.element.hidden = false;
            region.append(p.element);
          }
        }
      } finally {
        movingDom = false;
      }

      topbarActions.remove();
      wb.remove();
    };
  },
};
