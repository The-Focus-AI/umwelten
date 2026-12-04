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
 * Respects ADR 0034 (`custom:layout`): panels live in permanent zone containers
 * and never re-parent on tab switches or split toggles (iframes, WebSockets,
 * scroll positions, and text selections survive intact); disposal restores
 * adopted elements cleanly back to `shell:region`.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
export const workbenchKey = serviceKey("shell:workbench");

const LEGACY_STORAGE_KEY = "umw.workbench.v1";

const MIN_LEFT = 160;
const MAX_LEFT = 440;
const MIN_RIGHT = 260;
const MAX_RIGHT = 980;
const MIN_CENTER = 260;
const RESIZER_PX = 12;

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

const IGNORED_TAGS = new Set(["STYLE", "SCRIPT", "LINK", "TEMPLATE", "DIALOG"]);

function clamp(n, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, n));
}

function resolveStorageKey(base, config) {
  if (typeof config?.storageKey === "string" && config.storageKey) {
    return config.storageKey;
  }
  let scope = "/shell/";
  if (base) {
    try {
      scope = new URL(String(base), "http://localhost").pathname || "/shell/";
    } catch {
      scope = String(base);
    }
  }
  return `umw.workbench.v2:${scope}`;
}

function normalizeState(parsed, defaults) {
  return {
    leftWidth:
      typeof parsed?.leftWidth === "number"
        ? clamp(parsed.leftWidth, MIN_LEFT, MAX_LEFT)
        : defaults.leftWidth,
    rightWidth:
      typeof parsed?.rightWidth === "number"
        ? clamp(parsed.rightWidth, MIN_RIGHT, MAX_RIGHT)
        : defaults.rightWidth,
    leftCollapsed: Boolean(parsed?.leftCollapsed),
    rightCollapsed: Boolean(parsed?.rightCollapsed),
    splitMode:
      parsed?.splitMode === "vertical" || parsed?.splitMode === "horizontal"
        ? parsed.splitMode
        : "none",
    activeCenterId: typeof parsed?.activeCenterId === "string" ? parsed.activeCenterId : null,
    activeRightId: typeof parsed?.activeRightId === "string" ? parsed.activeRightId : null,
    secondaryRightId:
      typeof parsed?.secondaryRightId === "string" ? parsed.secondaryRightId : null,
  };
}

function readStoredState(storageKey, config) {
  const defaults = {
    ...DEFAULT_STATE,
    leftWidth:
      typeof config?.defaultLeftWidth === "number"
        ? clamp(config.defaultLeftWidth, MIN_LEFT, MAX_LEFT)
        : DEFAULT_STATE.leftWidth,
    rightWidth:
      typeof config?.defaultRightWidth === "number"
        ? clamp(config.defaultRightWidth, MIN_RIGHT, MAX_RIGHT)
        : DEFAULT_STATE.rightWidth,
  };
  try {
    const raw = globalThis.localStorage?.getItem(storageKey);
    if (raw) {
      return normalizeState(JSON.parse(raw), defaults);
    }
    if (!config?.storageKey) {
      const legacy = globalThis.localStorage?.getItem(LEGACY_STORAGE_KEY);
      if (legacy) {
        return normalizeState(JSON.parse(legacy), defaults);
      }
    }
  } catch {
    // Ignore storage errors or corrupt JSON
  }
  return defaults;
}

function writeStoredState(storageKey, state) {
  try {
    globalThis.localStorage?.setItem(storageKey, JSON.stringify(state));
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
  if (comp === "chat" || comp === "kpi-strip" || comp === "data-table" || comp === "markdown-doc") {
    return "center";
  }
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
    "kpi-strip": 15,
    "data-table": 20,
    "markdown-doc": 25,
    workspace: 10,
    "detail-inspector": 15,
    terminal: 20,
    "activity-log": 25,
    beats: 30,
    "form-panel": 35,
    connections: 40,
    traces: 50,
    "theme-switcher": 60,
  };
  return defaults[id] ?? (zone === "right" ? 80 : 50);
}

function cleanPanelAttributes(el) {
  if (!el) return;
  if (el.dataset) {
    delete el.dataset.wbSlot;
    delete el.dataset.wbPanelId;
  }
  el.removeAttribute?.("aria-hidden");
  if (el.getAttribute?.("role") === "tabpanel") {
    el.removeAttribute?.("role");
  }
}

/**
 * Reconcile child element order in place without calling replaceChildren(),
 * so existing buttons keep their DOM identity and keyboard focus across renders.
 */
function reconcileOrder(container, desiredNodes) {
  const wantSet = new Set(desiredNodes);
  for (const child of [...container.children]) {
    if (!wantSet.has(child)) {
      child.remove();
    }
  }
  for (let i = 0; i < desiredNodes.length; i++) {
    const want = desiredNodes[i];
    const current = container.children[i];
    if (current !== want) {
      if (typeof container.insertBefore === "function") {
        container.insertBefore(want, current ?? null);
      } else {
        container.append(want);
      }
    }
  }
}

export default {
  name: "workbench-layout",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const topbar = document.querySelector("header.topbar");

    // Solo pages (/shell/solo/<id>/) have no header.topbar; keep them clean.
    if (!topbar && !config?.forceMount) {
      return () => {};
    }

    const storageKey = resolveStorageKey(base, config);
    const state = readStoredState(storageKey, config);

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
    leftTitle.textContent =
      typeof config?.leftTitle === "string" && config.leftTitle
        ? config.leftTitle
        : "Workbench";
    const leftCollapseBtn = document.createElement("button");
    leftCollapseBtn.type = "button";
    leftCollapseBtn.className = "btn ghost sm";
    leftCollapseBtn.title = "Collapse left rail";
    leftCollapseBtn.setAttribute("aria-label", "Collapse left rail");
    leftCollapseBtn.textContent = "‹";
    leftHead.append(leftTitle, leftCollapseBtn);

    const navSection = document.createElement("div");
    navSection.className = "umw-wb-nav";
    const navCenterGroup = document.createElement("div");
    navCenterGroup.className = "umw-wb-nav-group";
    navCenterGroup.hidden = true;
    const navCenterLabel = document.createElement("div");
    navCenterLabel.className = "umw-wb-nav-label";
    navCenterLabel.textContent = "Views";
    const navCenterList = document.createElement("div");
    navCenterList.className = "umw-wb-nav-items";
    navCenterGroup.append(navCenterLabel, navCenterList);

    const navRightGroup = document.createElement("div");
    navRightGroup.className = "umw-wb-nav-group";
    navRightGroup.hidden = true;
    const navRightLabel = document.createElement("div");
    navRightLabel.className = "umw-wb-nav-label";
    navRightLabel.textContent = "Panels";
    const navRightList = document.createElement("div");
    navRightList.className = "umw-wb-nav-items";
    navRightGroup.append(navRightLabel, navRightList);

    navSection.append(navCenterGroup, navRightGroup);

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
    const centerTabList = document.createElement("div");
    centerTabList.className = "umw-wb-tab-list";
    centerTabList.setAttribute("role", "tablist");
    centerTabList.setAttribute("aria-label", "Center views");
    centerTabs.append(centerTabList);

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
    rightTabList.setAttribute("aria-label", "Right panels");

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
    rightCollapseBtn.setAttribute("aria-label", "Collapse right pane");
    rightCollapseBtn.textContent = "›";

    rightActions.append(secondarySelect, splitBtn, rightCollapseBtn);
    rightBar.append(rightTabList, rightActions);

    const rightBody = document.createElement("div");
    rightBody.className = "umw-wb-right-body";
    rightPane.append(rightBar, rightBody);

    wb.append(leftRail, resizerLeft, centerStage, resizerRight, rightPane);
    region.append(wb);

    // Topbar toggles so collapsed rails can always be re-opened cleanly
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
    const centerTabEls = new Map();
    const rightTabItems = new Map();
    const navCenterEls = new Map();
    const navRightEls = new Map();
    const secondaryOptionEls = new Map();
    let seq = 0;

    function panelsIn(zone) {
      return [...panels.values()]
        .filter((p) => p.zone === zone)
        .sort((a, b) => a.order - b.order || a.seq - b.seq);
    }

    function zoneContainer(zone) {
      if (zone === "left") return leftPanelsWrap;
      if (zone === "center") return centerBody;
      return rightBody;
    }

    function moveIntoZone(el, zone) {
      const target = zoneContainer(zone);
      if (el.parentElement !== target) {
        target.append(el);
      }
    }

    function computeEffectiveWidths() {
      let leftW = clamp(state.leftWidth, MIN_LEFT, MAX_LEFT);
      let rightW = clamp(state.rightWidth, MIN_RIGHT, MAX_RIGHT);
      const totalWidth = typeof wb.clientWidth === "number" ? wb.clientWidth : 0;
      if (totalWidth > 0) {
        const resizers =
          (state.leftCollapsed ? 0 : RESIZER_PX) + (state.rightCollapsed ? 0 : RESIZER_PX);
        const maxSides = Math.max(0, totalWidth - resizers - MIN_CENTER);
        if (!state.leftCollapsed && !state.rightCollapsed) {
          if (leftW + rightW > maxSides) {
            const excess = leftW + rightW - maxSides;
            const rightSlack = Math.max(0, rightW - MIN_RIGHT);
            const cutRight = Math.min(rightSlack, excess);
            rightW -= cutRight;
            const rem = excess - cutRight;
            if (rem > 0) {
              const leftSlack = Math.max(0, leftW - MIN_LEFT);
              const cutLeft = Math.min(leftSlack, rem);
              leftW -= cutLeft;
              const stillOver = rem - cutLeft;
              if (stillOver > 0 && leftW + rightW > 0) {
                const ratio = maxSides / (leftW + rightW);
                leftW = Math.floor(leftW * ratio);
                rightW = Math.max(0, maxSides - leftW);
              }
            }
          }
        } else if (!state.leftCollapsed) {
          leftW = Math.min(leftW, Math.max(MIN_LEFT, maxSides));
        } else if (!state.rightCollapsed) {
          rightW = Math.min(rightW, Math.max(MIN_RIGHT, maxSides));
        }
      }
      return { leftW, rightW };
    }

    function applyGeometry() {
      const { leftW, rightW } = computeEffectiveWidths();
      wb.style.setProperty("--wb-left-w", `${leftW}px`);
      wb.style.setProperty("--wb-right-w", `${rightW}px`);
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

    function effectiveSelections(centerList, rightList) {
      const activeCenterId =
        centerList.length === 0
          ? null
          : centerList.some((p) => p.id === state.activeCenterId)
            ? state.activeCenterId
            : centerList[0].id;

      const activeRightId =
        rightList.length === 0
          ? null
          : rightList.some((p) => p.id === state.activeRightId)
            ? state.activeRightId
            : rightList[0].id;

      let secondaryRightId = null;
      if (state.splitMode !== "none" && rightList.length > 1) {
        if (
          state.secondaryRightId &&
          state.secondaryRightId !== activeRightId &&
          rightList.some((p) => p.id === state.secondaryRightId)
        ) {
          secondaryRightId = state.secondaryRightId;
        } else {
          const fallback = rightList.find((p) => p.id !== activeRightId);
          secondaryRightId = fallback ? fallback.id : null;
        }
      }
      return { activeCenterId, activeRightId, secondaryRightId };
    }

    function reconcileCenterTabs(centerList, activeCenterId) {
      const ids = new Set(centerList.map((p) => p.id));
      for (const id of [...centerTabEls.keys()]) {
        if (!ids.has(id)) centerTabEls.delete(id);
      }
      const desired = [];
      for (const p of centerList) {
        let btn = centerTabEls.get(p.id);
        if (!btn) {
          btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-tab";
          btn.setAttribute("role", "tab");
          btn.dataset.panelId = p.id;
          centerTabEls.set(p.id, btn);
        }
        const selected = p.id === activeCenterId;
        btn.setAttribute("aria-selected", selected ? "true" : "false");
        btn.tabIndex = selected ? 0 : -1;
        btn.textContent = p.title;
        btn.onclick = () => api.activate("center", p.id);
        desired.push(btn);
      }
      reconcileOrder(centerTabList, desired);
      centerTabs.hidden = centerList.length <= 1;
    }

    function reconcileRightTabs(rightList, activeRightId, secondaryRightId) {
      const ids = new Set(rightList.map((p) => p.id));
      for (const id of [...rightTabItems.keys()]) {
        if (!ids.has(id)) rightTabItems.delete(id);
      }
      const desired = [];
      for (const p of rightList) {
        let item = rightTabItems.get(p.id);
        if (!item) {
          const wrap = document.createElement("div");
          wrap.className = "umw-wb-tab-wrap";
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-tab";
          btn.setAttribute("role", "tab");
          btn.dataset.panelId = p.id;
          wrap.append(btn);
          item = { wrap, btn, closeBtn: null };
          rightTabItems.set(p.id, item);
        }

        const isPrimary = p.id === activeRightId;
        const isSecondary =
          state.splitMode !== "none" &&
          Boolean(secondaryRightId) &&
          p.id === secondaryRightId;

        item.btn.setAttribute("aria-selected", isPrimary ? "true" : "false");
        item.btn.tabIndex = isPrimary ? 0 : -1;
        if (isSecondary) {
          item.btn.dataset.secondary = "true";
        } else {
          delete item.btn.dataset.secondary;
        }
        item.btn.textContent = isSecondary ? `${p.title} (2)` : p.title;
        item.btn.onclick = () => api.openRightTab(p.id);

        if (p.closeable) {
          if (!item.closeBtn) {
            const closeBtn = document.createElement("button");
            closeBtn.type = "button";
            closeBtn.className = "umw-wb-tab-close";
            closeBtn.textContent = "×";
            item.closeBtn = closeBtn;
            item.wrap.append(closeBtn);
          }
          item.closeBtn.title = `Close ${p.title}`;
          item.closeBtn.setAttribute("aria-label", `Close ${p.title}`);
          item.closeBtn.onclick = (e) => {
            e.stopPropagation();
            unregister(p.id);
          };
        } else if (item.closeBtn) {
          item.closeBtn.remove();
          item.closeBtn = null;
        }

        desired.push(item.wrap);
      }
      reconcileOrder(rightTabList, desired);
    }

    function reconcileNav(centerList, rightList, activeCenterId, activeRightId, secondaryRightId) {
      const cIds = new Set(centerList.map((p) => p.id));
      for (const id of [...navCenterEls.keys()]) {
        if (!cIds.has(id)) navCenterEls.delete(id);
      }
      const cDesired = [];
      for (const p of centerList) {
        let btn = navCenterEls.get(p.id);
        if (!btn) {
          btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-nav-item";
          btn.dataset.panelId = p.id;
          navCenterEls.set(p.id, btn);
        }
        btn.setAttribute("aria-current", p.id === activeCenterId ? "true" : "false");
        btn.textContent = p.title;
        btn.onclick = () => api.activate("center", p.id);
        cDesired.push(btn);
      }
      reconcileOrder(navCenterList, cDesired);
      navCenterGroup.hidden = centerList.length === 0;

      const rIds = new Set(rightList.map((p) => p.id));
      for (const id of [...navRightEls.keys()]) {
        if (!rIds.has(id)) navRightEls.delete(id);
      }
      const rDesired = [];
      for (const p of rightList) {
        let btn = navRightEls.get(p.id);
        if (!btn) {
          btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-wb-nav-item";
          btn.dataset.panelId = p.id;
          navRightEls.set(p.id, btn);
        }
        const activeInRight =
          !state.rightCollapsed &&
          (p.id === activeRightId ||
            (state.splitMode !== "none" && p.id === secondaryRightId));
        btn.setAttribute("aria-current", activeInRight ? "true" : "false");
        btn.textContent = p.title;
        btn.onclick = () => api.openRightTab(p.id);
        rDesired.push(btn);
      }
      reconcileOrder(navRightList, rDesired);
      navRightGroup.hidden = rightList.length === 0;
    }

    function reconcileSecondarySelect(rightList, showSplit, secondaryRightId) {
      secondarySelect.hidden = !showSplit;
      if (!showSplit) return;

      const ids = new Set(rightList.map((p) => p.id));
      for (const id of [...secondaryOptionEls.keys()]) {
        if (!ids.has(id)) secondaryOptionEls.delete(id);
      }
      const desired = [];
      for (const p of rightList) {
        let opt = secondaryOptionEls.get(p.id);
        if (!opt) {
          opt = document.createElement("option");
          opt.value = p.id;
          secondaryOptionEls.set(p.id, opt);
        }
        opt.textContent = `2: ${p.title}`;
        opt.selected = p.id === secondaryRightId;
        desired.push(opt);
      }
      reconcileOrder(secondarySelect, desired);
      if (secondaryRightId) {
        secondarySelect.value = secondaryRightId;
      }
    }

    function render() {
      applyGeometry();

      const leftList = panelsIn("left");
      const centerList = panelsIn("center");
      const rightList = panelsIn("right");

      // Compute display selections WITHOUT overwriting saved state while sibling modules are still booting
      const { activeCenterId, activeRightId, secondaryRightId } = effectiveSelections(
        centerList,
        rightList,
      );

      // Mount left panels into permanent leftPanelsWrap
      for (const p of leftList) {
        cleanPanelAttributes(p.element);
        p.element.dataset.wbPanelId = p.id;
        moveIntoZone(p.element, "left");
      }

      // Reconcile nav and tabs in-place (preserving button identity & focus)
      reconcileNav(centerList, rightList, activeCenterId, activeRightId, secondaryRightId);
      reconcileCenterTabs(centerList, activeCenterId);
      reconcileRightTabs(rightList, activeRightId, secondaryRightId);

      // Update Center Stage slot visibility WITHOUT moving DOM nodes between containers
      for (const p of centerList) {
        moveIntoZone(p.element, "center");
        const isActive = p.id === activeCenterId;
        p.element.dataset.wbPanelId = p.id;
        p.element.dataset.wbSlot = isActive ? "primary" : "hidden";
        p.element.setAttribute("role", "tabpanel");
        p.element.setAttribute("aria-hidden", isActive ? "false" : "true");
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
      const showSplit = canSplit && state.splitMode !== "none";
      rightBody.dataset.split = showSplit ? state.splitMode : "none";
      reconcileSecondarySelect(rightList, showSplit, secondaryRightId);

      // Update Right Pane slot visibility WITHOUT moving DOM nodes between containers
      for (const p of rightList) {
        moveIntoZone(p.element, "right");
        const isPrimary = p.id === activeRightId;
        const isSecondary = !isPrimary && showSplit && p.id === secondaryRightId;
        const slot = isPrimary ? "primary" : isSecondary ? "secondary" : "hidden";
        p.element.dataset.wbPanelId = p.id;
        p.element.dataset.wbSlot = slot;
        p.element.setAttribute("role", "tabpanel");
        p.element.setAttribute("aria-hidden", slot === "hidden" ? "true" : "false");
      }
    }

    function unregister(id) {
      const existing = panels.get(id);
      if (!existing) return;
      panels.delete(id);
      cleanPanelAttributes(existing.element);
      if (state.activeCenterId === id) state.activeCenterId = null;
      if (state.activeRightId === id) state.activeRightId = null;
      if (state.secondaryRightId === id) state.secondaryRightId = null;
      render();
    }

    function resolveZone(spec) {
      const override = config?.zones?.[spec.id];
      if (override === "left" || override === "center" || override === "right") {
        return override;
      }
      if (spec.zone === "left" || spec.zone === "center" || spec.zone === "right") {
        return spec.zone;
      }
      return inferZone(spec.element);
    }

    function resolveOrder(spec, zone) {
      const override = config?.order?.[spec.id];
      if (typeof override === "number") return override;
      if (typeof spec.order === "number") return spec.order;
      return inferOrder(spec.id, zone);
    }

    function registerPanelInternal(spec, adopted = false) {
      if (!spec || !spec.id || !spec.element) {
        throw new Error("registerPanel requires { id, element }");
      }
      const prev = panels.get(spec.id);
      if (prev && prev.element !== spec.element) {
        cleanPanelAttributes(prev.element);
      }
      const zone = resolveZone(spec);
      panels.set(spec.id, {
        id: spec.id,
        title: spec.title || inferTitle(spec.element, spec.id),
        zone,
        order: resolveOrder(spec, zone),
        element: spec.element,
        closeable: Boolean(spec.closeable),
        onActivate: typeof spec.onActivate === "function" ? spec.onActivate : undefined,
        adopted,
        seq: prev ? prev.seq : ++seq,
      });
      moveIntoZone(spec.element, zone);
      render();
      return () => unregister(spec.id);
    }

    const api = {
      registerPanel(spec) {
        return registerPanelInternal(spec, false);
      },
      movePanel(id, targetZone) {
        const panel = panels.get(id);
        if (!panel) return;
        if (targetZone !== "left" && targetZone !== "center" && targetZone !== "right") return;
        if (panel.zone === targetZone) return;
        if (state.activeCenterId === id) state.activeCenterId = null;
        if (state.activeRightId === id) state.activeRightId = null;
        if (state.secondaryRightId === id) state.secondaryRightId = null;
        panel.zone = targetZone;
        panel.order = resolveOrder({ id: panel.id }, targetZone);
        moveIntoZone(panel.element, targetZone);
        if (targetZone === "center") state.activeCenterId = id;
        if (targetZone === "right") {
          state.activeRightId = id;
          state.rightCollapsed = false;
        }
        writeStoredState(storageKey, state);
        render();
      },
      activate(zone, id) {
        const panel = panels.get(id);
        if (!panel) return;
        if (zone && (zone === "left" || zone === "center" || zone === "right") && zone !== panel.zone) {
          panel.zone = zone;
          moveIntoZone(panel.element, zone);
        }
        const effectiveZone = panel.zone;
        const cur = effectiveSelections(panelsIn("center"), panelsIn("right"));
        if (effectiveZone === "center") {
          state.activeCenterId = id;
        } else if (effectiveZone === "right") {
          if (state.splitMode !== "none" && cur.secondaryRightId === id) {
            state.secondaryRightId = cur.activeRightId;
          }
          state.activeRightId = id;
          state.rightCollapsed = false;
        } else if (effectiveZone === "left") {
          state.leftCollapsed = false;
        }
        writeStoredState(storageKey, state);
        render();
        const activeTabEl =
          effectiveZone === "center"
            ? centerTabEls.get(id)
            : effectiveZone === "right"
              ? rightTabItems.get(id)?.wrap || rightTabItems.get(id)?.btn
              : null;
        activeTabEl?.scrollIntoView?.({ inline: "center", block: "nearest" });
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
        writeStoredState(storageKey, state);
        render();
      },
      toggleRail(side, force) {
        if (side === "left") {
          state.leftCollapsed = typeof force === "boolean" ? force : !state.leftCollapsed;
        } else if (side === "right") {
          state.rightCollapsed = typeof force === "boolean" ? force : !state.rightCollapsed;
        }
        writeStoredState(storageKey, state);
        render();
      },
      getState() {
        const cur = effectiveSelections(panelsIn("center"), panelsIn("right"));
        return {
          ...state,
          activeCenterId: cur.activeCenterId,
          activeRightId: cur.activeRightId,
          secondaryRightId: cur.secondaryRightId,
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

    // Keyboard navigation for WAI-ARIA tablists
    function handleTablistKeydown(zone, e) {
      const list = panelsIn(zone);
      if (list.length <= 1) return;
      const btn = e.target?.closest?.('[role="tab"]') || (e.target?.dataset?.panelId ? e.target : null);
      const currentId = btn?.dataset?.panelId;
      const idx = Math.max(
        0,
        list.findIndex((p) => p.id === currentId),
      );
      let nextIdx = -1;
      if (e.key === "ArrowRight") nextIdx = (idx + 1) % list.length;
      else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + list.length) % list.length;
      else if (e.key === "Home") nextIdx = 0;
      else if (e.key === "End") nextIdx = list.length - 1;
      else return;

      e.preventDefault();
      const targetPanel = list[nextIdx];
      if (!targetPanel) return;
      api.activate(zone, targetPanel.id);
      const tabEl =
        zone === "center"
          ? centerTabEls.get(targetPanel.id)
          : rightTabItems.get(targetPanel.id)?.btn;
      tabEl?.focus?.();
    }

    centerTabList.onkeydown = (e) => handleTablistKeydown("center", e);
    rightTabList.onkeydown = (e) => handleTablistKeydown("right", e);

    // Wire UI controls
    leftCollapseBtn.onclick = () => api.toggleRail("left", true);
    rightCollapseBtn.onclick = () => api.toggleRail("right", true);
    topLeftBtn.onclick = () => api.toggleRail("left");
    topRightBtn.onclick = () => api.toggleRail("right");
    splitBtn.onclick = () => api.toggleSplit();
    secondarySelect.onchange = () => {
      const next = secondarySelect.value;
      if (!next) return;
      const cur = effectiveSelections(panelsIn("center"), panelsIn("right"));
      if (next === cur.activeRightId) {
        state.activeRightId = cur.secondaryRightId;
      }
      state.secondaryRightId = next;
      writeStoredState(storageKey, state);
      render();
      panels.get(next)?.onActivate?.();
    };

    // Drag-resizers with pointer capture & guaranteed cleanup
    let activeDrag = null;
    function maxDragWidth(side) {
      const totalWidth = typeof wb.clientWidth === "number" ? wb.clientWidth : 0;
      if (totalWidth <= 0) return side === "left" ? MAX_LEFT : MAX_RIGHT;
      const resizers =
        (state.leftCollapsed ? 0 : RESIZER_PX) + (state.rightCollapsed ? 0 : RESIZER_PX);
      const otherWidth =
        side === "left"
          ? state.rightCollapsed
            ? 0
            : MIN_RIGHT
          : state.leftCollapsed
            ? 0
            : Math.min(state.leftWidth, MAX_LEFT);
      const room = Math.max(side === "left" ? MIN_LEFT : MIN_RIGHT, totalWidth - resizers - MIN_CENTER - otherWidth);
      return Math.min(side === "left" ? MAX_LEFT : MAX_RIGHT, room);
    }

    function onPointerMove(e) {
      if (!activeDrag) return;
      if (
        activeDrag.pointerId !== undefined &&
        e.pointerId !== undefined &&
        e.pointerId !== activeDrag.pointerId
      ) {
        return;
      }
      const dx = e.clientX - activeDrag.startX;
      if (activeDrag.side === "left") {
        state.leftWidth = clamp(activeDrag.startW + dx, MIN_LEFT, maxDragWidth("left"));
      } else {
        state.rightWidth = clamp(activeDrag.startW - dx, MIN_RIGHT, maxDragWidth("right"));
      }
      applyGeometry();
    }

    function endDrag(save = true) {
      if (!activeDrag) return;
      const drag = activeDrag;
      activeDrag = null;
      if (drag.pointerId !== undefined) {
        try {
          drag.target?.releasePointerCapture?.(drag.pointerId);
        } catch {
          // Ignore if capture was already released
        }
      }
      document.body.classList.remove("umw-wb-resizing");
      if (save) writeStoredState(storageKey, state);
    }

    function onPointerUp(e) {
      if (!activeDrag) return;
      if (
        activeDrag.pointerId !== undefined &&
        e?.pointerId !== undefined &&
        e.pointerId !== activeDrag.pointerId
      ) {
        return;
      }
      endDrag(true);
    }

    function onWindowBlur() {
      endDrag(true);
    }

    resizerLeft.onpointerdown = (e) => {
      e.preventDefault();
      if (e.pointerId !== undefined) {
        try {
          resizerLeft.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore on synthetic events
        }
      }
      activeDrag = {
        side: "left",
        startX: e.clientX,
        startW: state.leftWidth,
        pointerId: e.pointerId,
        target: resizerLeft,
      };
      document.body.classList.add("umw-wb-resizing");
    };

    resizerRight.onpointerdown = (e) => {
      e.preventDefault();
      if (e.pointerId !== undefined) {
        try {
          resizerRight.setPointerCapture?.(e.pointerId);
        } catch {
          // Ignore on synthetic events
        }
      }
      activeDrag = {
        side: "right",
        startX: e.clientX,
        startW: state.rightWidth,
        pointerId: e.pointerId,
        target: resizerRight,
      };
      document.body.classList.add("umw-wb-resizing");
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onWindowBlur);

    let resizeObserver = null;
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => applyGeometry());
      resizeObserver.observe(wb);
    }

    // Adopt any existing children in shell:region (excluding wb and non-panel elements)
    function adoptElement(el) {
      if (!el || el === wb || el.nodeType !== 1) return;
      if (el.dataset?.workbenchShell === "true") return;
      if (el.dataset?.workbenchIgnore === "true") return;
      if (IGNORED_TAGS.has(el.tagName)) return;
      const id = el.dataset?.component || el.id || `panel-${seq + 1}`;
      registerPanelInternal(
        {
          id,
          title: inferTitle(el, id),
          zone: resolveZone({ id, element: el }),
          order: resolveOrder({ id }, resolveZone({ id, element: el })),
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

    // Detect external removals (e.g. component unmount / HMR reload) from zone containers
    const removalObserver = new MutationObserver((records) => {
      for (const rec of records) {
        for (const node of rec.removedNodes) {
          if (node.nodeType !== 1) continue;
          for (const [id, p] of panels.entries()) {
            if (p.element === node && (!p.element.isConnected || !wb.contains(p.element))) {
              unregister(id);
            }
          }
        }
      }
    });
    for (const container of [leftPanelsWrap, centerBody, rightBody]) {
      removalObserver.observe(container, { childList: true });
    }

    render();

    return () => {
      endDrag(false);
      regionObserver.disconnect();
      removalObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onWindowBlur);
      document.body.classList.remove("umw-wb-resizing");
      document.body.classList.remove("umw-wb-active");

      // Restore adopted elements cleanly back to shell:region
      for (const p of [...panels.values()]) {
        cleanPanelAttributes(p.element);
        if (p.adopted) {
          region.append(p.element);
        }
      }

      topbarActions.remove();
      wb.remove();
    };
  },
};
