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
  leftCollapsed: true,
  rightCollapsed: true,
  splitMode: "none",
  activeCenterId: null,
  activeRightId: null,
  secondaryRightId: null,
};

function sidebarIconSvg(side) {
  const dividerX = side === "left" ? 6 : 10;
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="11" rx="2"/><line x1="${dividerX}" y1="2.5" x2="${dividerX}" y2="13.5"/></svg>`;
}

function maximizeIconSvg(isMaximized) {
  if (isMaximized) {
    return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 2.5 6 6 2.5 6"/><polyline points="10 13.5 10 10 13.5 10"/><line x1="2.5" y1="2.5" x2="6" y2="6"/><line x1="13.5" y1="13.5" x2="10" y2="10"/></svg>`;
  }
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="10 2.5 13.5 2.5 13.5 6"/><polyline points="6 13.5 2.5 13.5 2.5 10"/><line x1="13.5" y1="2.5" x2="9.5" y2="6.5"/><line x1="2.5" y1="13.5" x2="6.5" y2="9.5"/></svg>`;
}

function launcherIconSvg() {
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><line x1="8" y1="3" x2="8" y2="13"/><line x1="3" y1="8" x2="13" y2="8"/></svg>`;
}

function positionFloating(el, anchor) {
  if (!el) return;
  if (typeof anchor?.getBoundingClientRect === "function") {
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement?.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement?.clientHeight || 800;
    const width = el.offsetWidth || 320;
    const height = el.offsetHeight || 240;
    const preferredLeft = rect.left > vw / 2 ? rect.right - width : rect.left;
    const left = clamp(preferredLeft, 8, Math.max(8, vw - width - 8));
    const spaceBelow = vh - rect.bottom - 8;
    const preferBelow = spaceBelow >= Math.min(height, 160) || rect.top < spaceBelow;
    const top = preferBelow
      ? clamp(rect.bottom + 6, 8, Math.max(8, vh - height - 8))
      : clamp(rect.top - height - 6, 8, Math.max(8, vh - height - 8));
    el.style.setProperty("position", "fixed");
    el.style.setProperty("top", `${Math.round(top)}px`);
    el.style.setProperty("left", `${Math.round(left)}px`);
    el.style.setProperty("right", "auto");
    return;
  }
  el.style.setProperty("top", "48px");
  el.style.setProperty("right", "16px");
}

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
    leftCollapsed:
      typeof parsed?.leftCollapsed === "boolean"
        ? parsed.leftCollapsed
        : defaults.leftCollapsed,
    rightCollapsed:
      typeof parsed?.rightCollapsed === "boolean"
        ? parsed.rightCollapsed
        : defaults.rightCollapsed,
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
    leftCollapsed:
      typeof config?.defaultLeftCollapsed === "boolean"
        ? config.defaultLeftCollapsed
        : DEFAULT_STATE.leftCollapsed,
    rightCollapsed:
      typeof config?.defaultRightCollapsed === "boolean"
        ? config.defaultRightCollapsed
        : DEFAULT_STATE.rightCollapsed,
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
    "classifier-beats": 28,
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
    const hideDefaultNav = config?.hideDefaultNav === true;
    const hideCenterTabs = config?.hideCenterTabs === true;
    let lastWorkbenchStateSig = "";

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
    const centerMaxBtn = document.createElement("button");
    centerMaxBtn.type = "button";
    centerMaxBtn.className = "btn ghost sm umw-wb-icon-btn";
    centerMaxBtn.dataset.wbMaximize = "center";
    centerTabs.append(centerTabList, centerMaxBtn);

    const centerFloatMaxBtn = document.createElement("button");
    centerFloatMaxBtn.type = "button";
    centerFloatMaxBtn.className = "btn ghost sm umw-wb-icon-btn umw-wb-center-expand-float";
    centerFloatMaxBtn.dataset.wbMaximize = "center";

    const centerBody = document.createElement("div");
    centerBody.className = "umw-wb-center-body";
    centerStage.append(centerTabs, centerFloatMaxBtn, centerBody);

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

    const launcherBtn = document.createElement("button");
    launcherBtn.type = "button";
    launcherBtn.className = "btn ghost sm umw-wb-icon-btn umw-wb-launcher-btn";
    launcherBtn.setAttribute("aria-haspopup", "menu");
    launcherBtn.setAttribute("aria-expanded", "false");
    launcherBtn.title = "Open panel or sub-view";
    launcherBtn.setAttribute("aria-label", "Open panel or sub-view");
    launcherBtn.innerHTML = launcherIconSvg();

    const rightMaxBtn = document.createElement("button");
    rightMaxBtn.type = "button";
    rightMaxBtn.className = "btn ghost sm umw-wb-icon-btn";
    rightMaxBtn.dataset.wbMaximize = "right";

    const rightCollapseBtn = document.createElement("button");
    rightCollapseBtn.type = "button";
    rightCollapseBtn.className = "btn ghost sm";
    rightCollapseBtn.title = "Collapse right pane";
    rightCollapseBtn.setAttribute("aria-label", "Collapse right pane");
    rightCollapseBtn.textContent = "›";

    rightActions.append(secondarySelect, splitBtn, launcherBtn, rightMaxBtn, rightCollapseBtn);
    rightBar.append(rightTabList, rightActions);

    const rightBody = document.createElement("div");
    rightBody.className = "umw-wb-right-body";
    rightPane.append(rightBar, rightBody);

    wb.append(leftRail, resizerLeft, centerStage, resizerRight, rightPane);
    region.append(wb);

    // Extensible topbar toggles & action containers
    const topLeftBtn = document.createElement("button");
    topLeftBtn.type = "button";
    topLeftBtn.className = "btn ghost sm umw-wb-icon-btn umw-wb-topbar-toggle-left";
    topLeftBtn.setAttribute("aria-label", "Toggle left sidebar");
    topLeftBtn.dataset.wbToggle = "left";
    topLeftBtn.innerHTML = sidebarIconSvg("left");

    const topbarLeft = document.createElement("div");
    topbarLeft.className = "umw-wb-topbar-left";
    topbarLeft.hidden = true;

    const topbarActions = document.createElement("div");
    topbarActions.className = "umw-wb-topbar-actions";

    const topbarRight = document.createElement("div");
    topbarRight.className = "umw-wb-topbar-right";
    topbarRight.hidden = true;

    const topRightBtn = document.createElement("button");
    topRightBtn.type = "button";
    topRightBtn.className = "btn ghost sm umw-wb-icon-btn";
    topRightBtn.setAttribute("aria-label", "Toggle right sidebar");
    topRightBtn.dataset.wbToggle = "right";
    topRightBtn.innerHTML = sidebarIconSvg("right");

    topbarActions.append(topbarRight, topRightBtn);
    if (topbar) topbar.append(topLeftBtn, topbarLeft, topbarActions);

    /** @type {Map<string, { id: string; title: string; zone: "left"|"center"|"right"; order: number; group: string | null; element: HTMLElement; closeable: boolean; onActivate?: () => void; adopted: boolean; seq: number }>} */
    const panels = new Map();
    const actions = new Map();
    const topbarAdopted = new Map();
    const launcherItems = new Map();
    const centerTabEls = new Map();
    const rightTabItems = new Map();
    const navCenterEls = new Map();
    const navRightEls = new Map();
    const secondaryOptionEls = new Map();
    let seq = 0;
    let actionSeq = 0;
    let launcherSeq = 0;
    let topbarAdoptedSeq = 0;
    let maximizedZone = null;
    let launcherOpen = false;
    let launcherMenuEl = null;
    let activePopover = null;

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

    function updateMaximizeButtons() {
      const isRightMax = maximizedZone === "right";
      rightMaxBtn.setAttribute("aria-pressed", String(isRightMax));
      rightMaxBtn.title = isRightMax ? "Restore right pane" : "Expand right pane";
      rightMaxBtn.setAttribute("aria-label", isRightMax ? "Restore right pane" : "Expand right pane");
      rightMaxBtn.innerHTML = maximizeIconSvg(isRightMax);

      const isCenterMax = maximizedZone === "center";
      const centerLabel = isCenterMax ? "Restore center stage" : "Expand center stage";
      const centerSvg = maximizeIconSvg(isCenterMax);
      for (const btn of [centerMaxBtn, centerFloatMaxBtn]) {
        btn.setAttribute("aria-pressed", String(isCenterMax));
        btn.title = centerLabel;
        btn.setAttribute("aria-label", centerLabel);
        btn.innerHTML = centerSvg;
      }
    }

    function applyGeometry() {
      const { leftW, rightW } = computeEffectiveWidths();
      wb.style.setProperty("--wb-left-w", `${leftW}px`);
      wb.style.setProperty("--wb-right-w", `${rightW}px`);
      wb.classList.toggle("is-left-collapsed", state.leftCollapsed);
      wb.classList.toggle("is-right-collapsed", state.rightCollapsed);

      if (maximizedZone === "right") {
        wb.dataset.maximized = "right";
        leftRail.hidden = true;
        resizerLeft.hidden = true;
        centerStage.hidden = true;
        resizerRight.hidden = true;
        rightPane.hidden = false;
      } else if (maximizedZone === "center") {
        wb.dataset.maximized = "center";
        leftRail.hidden = true;
        resizerLeft.hidden = true;
        centerStage.hidden = false;
        resizerRight.hidden = true;
        rightPane.hidden = true;
      } else {
        delete wb.dataset.maximized;
        leftRail.hidden = state.leftCollapsed;
        resizerLeft.hidden = state.leftCollapsed;
        centerStage.hidden = false;
        rightPane.hidden = state.rightCollapsed;
        resizerRight.hidden = state.rightCollapsed;
      }

      const leftVisible = maximizedZone === null && !state.leftCollapsed;
      const rightVisible =
        maximizedZone === "right" || (maximizedZone === null && !state.rightCollapsed);
      topLeftBtn.title = leftVisible ? "Hide left sidebar" : "Show left sidebar";
      topLeftBtn.setAttribute("aria-expanded", String(leftVisible));
      topRightBtn.title = rightVisible ? "Hide right sidebar" : "Show right sidebar";
      topRightBtn.setAttribute("aria-expanded", String(rightVisible));
      updateMaximizeButtons();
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
      centerTabs.hidden = hideCenterTabs || centerList.length <= 1;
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
      if (hideDefaultNav) {
        navSection.hidden = true;
        navCenterGroup.hidden = true;
        navRightGroup.hidden = true;
        return;
      }
      navSection.hidden = false;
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

    function isPanelInPopover(id) {
      return activePopover?.panelId === id;
    }

    function reconcileTopbar() {
      const sortSeq = (a, b) => a.seq - b.seq;
      const leftDesired = [
        ...[...actions.values()].filter((a) => a.side === "left").sort(sortSeq).map((a) => a.btn),
        ...[...topbarAdopted.values()]
          .filter((t) => t.side === "left" && t.element.parentElement === topbarLeft)
          .sort(sortSeq)
          .map((t) => t.element),
      ];
      reconcileOrder(topbarLeft, leftDesired);
      topbarLeft.hidden = topbarLeft.children.length === 0;

      const rightDesired = [
        ...[...actions.values()].filter((a) => a.side === "right").sort(sortSeq).map((a) => a.btn),
        ...[...topbarAdopted.values()]
          .filter((t) => t.side === "right" && t.element.parentElement === topbarRight)
          .sort(sortSeq)
          .map((t) => t.element),
      ];
      reconcileOrder(topbarRight, rightDesired);
      topbarRight.hidden = topbarRight.children.length === 0;
    }

    function closeLauncher() {
      if (!launcherOpen) return;
      launcherOpen = false;
      launcherBtn.setAttribute("aria-expanded", "false");
      launcherMenuEl?.remove();
      launcherMenuEl = null;
    }

    function buildLauncherGroups() {
      const groups = new Map();
      const addEntry = (groupName, entry) => {
        let list = groups.get(groupName);
        if (!list) {
          list = [];
          groups.set(groupName, list);
        }
        list.push(entry);
      };

      const cur = effectiveSelections(panelsIn("center"), panelsIn("right"));
      for (const zone of ["right", "center", "left"]) {
        for (const p of panelsIn(zone)) {
          const groupName = p.group || (zone === "center" ? "Views" : "Panels");
          const isActive =
            (zone === "center" && p.id === cur.activeCenterId) ||
            (zone === "right" &&
              !state.rightCollapsed &&
              (p.id === cur.activeRightId ||
                (state.splitMode !== "none" && p.id === cur.secondaryRightId)));
          addEntry(groupName, {
            id: p.id,
            label: p.title,
            description: "",
            isActive,
            onSelect: () => {
              if (zone === "right") api.openRightTab(p.id);
              else api.activate(zone, p.id);
            },
          });
        }
      }

      for (const item of [...launcherItems.values()].sort((a, b) => a.seq - b.seq)) {
        addEntry(item.group || "Views", {
          id: item.id,
          label: item.label,
          description: item.description,
          isActive: false,
          onSelect: () => item.onSelect?.(),
        });
      }
      return groups;
    }

    function renderLauncherMenu() {
      if (!launcherOpen) return;
      if (!launcherMenuEl) {
        launcherMenuEl = document.createElement("div");
        launcherMenuEl.className = "umw-wb-launcher-menu";
        launcherMenuEl.setAttribute("role", "menu");
        launcherMenuEl.setAttribute("aria-label", "Open panel or sub-view");
        wb.append(launcherMenuEl);
      }

      const groups = buildLauncherGroups();
      const groupNodes = [];
      for (const [groupName, items] of groups.entries()) {
        const groupEl = document.createElement("div");
        groupEl.className = "umw-wb-launcher-group";
        const labelEl = document.createElement("div");
        labelEl.className = "umw-wb-launcher-group-label";
        labelEl.textContent = groupName;
        groupEl.append(labelEl);

        for (const item of items) {
          const itemBtn = document.createElement("button");
          itemBtn.type = "button";
          itemBtn.className = "umw-wb-launcher-item";
          itemBtn.setAttribute("role", "menuitem");
          itemBtn.dataset.launcherId = item.id;
          if (item.isActive) itemBtn.setAttribute("aria-current", "true");
          const titleSpan = document.createElement("span");
          titleSpan.textContent = item.label;
          itemBtn.append(titleSpan);
          if (item.description) {
            const descSpan = document.createElement("span");
            descSpan.className = "umw-wb-launcher-item-desc";
            descSpan.textContent = item.description;
            itemBtn.append(descSpan);
          }
          itemBtn.onclick = () => {
            closeLauncher();
            item.onSelect();
          };
          groupEl.append(itemBtn);
        }
        groupNodes.push(groupEl);
      }

      launcherMenuEl.replaceChildren(...groupNodes);
      positionFloating(launcherMenuEl, launcherBtn);
    }

    function toggleLauncher(force) {
      const next = typeof force === "boolean" ? force : !launcherOpen;
      if (!next) {
        closeLauncher();
        return;
      }
      closePopover();
      launcherOpen = true;
      launcherBtn.setAttribute("aria-expanded", "true");
      renderLauncherMenu();
    }

    function closePopover() {
      if (!activePopover) return;
      const closing = activePopover;
      activePopover = null;
      closing.el.remove();
      if (closing.panelId) {
        const p = panels.get(closing.panelId);
        if (p) {
          moveIntoZone(p.element, p.zone);
        }
        render();
      }
      closing.onClose?.();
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

      // Mount left panels into permanent leftPanelsWrap (unless temporarily borrowed by popover)
      for (const p of leftList) {
        if (isPanelInPopover(p.id)) continue;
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
        if (isPanelInPopover(p.id)) continue;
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
        if (isPanelInPopover(p.id)) continue;
        moveIntoZone(p.element, "right");
        const isPrimary = p.id === activeRightId;
        const isSecondary = !isPrimary && showSplit && p.id === secondaryRightId;
        const slot = isPrimary ? "primary" : isSecondary ? "secondary" : "hidden";
        p.element.dataset.wbPanelId = p.id;
        p.element.dataset.wbSlot = slot;
        p.element.setAttribute("role", "tabpanel");
        p.element.setAttribute("aria-hidden", slot === "hidden" ? "true" : "false");
      }

      if (launcherOpen) renderLauncherMenu();

      if (typeof CustomEvent === "function") {
        const detail = {
          activeCenterId,
          activeRightId,
          leftCollapsed: state.leftCollapsed,
          rightCollapsed: state.rightCollapsed,
        };
        const sig = JSON.stringify(detail);
        if (sig !== lastWorkbenchStateSig) {
          lastWorkbenchStateSig = sig;
          window.dispatchEvent(new CustomEvent("shell:workbench-state", { detail }));
        }
      }
    }

    function unregister(id) {
      const existing = panels.get(id);
      if (!existing) return;
      if (isPanelInPopover(id)) {
        activePopover.panelId = null;
        closePopover();
      }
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
        group: spec.group || spec.element?.dataset?.group || null,
        element: spec.element,
        closeable: Boolean(spec.closeable),
        onActivate: typeof spec.onActivate === "function" ? spec.onActivate : undefined,
        adopted,
        seq: prev ? prev.seq : ++seq,
      });
      if (!isPanelInPopover(spec.id)) {
        moveIntoZone(spec.element, zone);
      }
      render();
      return () => unregister(spec.id);
    }

    function clearConflictingMaximize(targetZone) {
      if (maximizedZone && maximizedZone !== targetZone) {
        maximizedZone = null;
      }
    }

    function updateActionButton(btn, spec) {
      btn.title = spec.tooltip || spec.label || "";
      if (spec.label) btn.setAttribute("aria-label", spec.label);
      else btn.removeAttribute("aria-label");

      if (typeof spec.active === "boolean") {
        btn.setAttribute("aria-pressed", spec.active ? "true" : "false");
        btn.classList.toggle("is-active", spec.active);
      } else {
        btn.removeAttribute("aria-pressed");
        btn.classList.remove("is-active");
      }

      btn.onclick = typeof spec.onClick === "function" ? (e) => spec.onClick(e) : null;

      const children = [];
      if (spec.icon) {
        const iconEl = document.createElement("span");
        iconEl.className = "umw-wb-action-icon";
        if (typeof spec.icon === "string") {
          if (spec.icon.trim().startsWith("<")) iconEl.innerHTML = spec.icon;
          else iconEl.textContent = spec.icon;
        } else if (spec.icon?.nodeType === 1) {
          iconEl.append(spec.icon);
        }
        children.push(iconEl);
      }
      if (spec.label) {
        const labelEl = document.createElement("span");
        labelEl.className = "umw-wb-action-label";
        labelEl.textContent = spec.label;
        children.push(labelEl);
      }
      if (spec.badge !== undefined && spec.badge !== null && spec.badge !== "") {
        const badgeEl = document.createElement("span");
        badgeEl.className = "umw-wb-action-badge";
        badgeEl.textContent = String(spec.badge);
        children.push(badgeEl);
      }
      btn.replaceChildren(...children);
    }

    const api = {
      registerPanel(spec) {
        return registerPanelInternal(spec, false);
      },
      registerAction(spec) {
        if (!spec || !spec.id) {
          throw new Error("registerAction requires { id }");
        }
        const side = spec.side === "left" ? "left" : "right";
        const prev = actions.get(spec.id);
        const btn = prev ? prev.btn : document.createElement("button");
        if (!prev) {
          btn.type = "button";
          btn.className = "btn ghost sm umw-wb-action-btn";
          btn.dataset.actionId = spec.id;
        }
        updateActionButton(btn, spec);
        actions.set(spec.id, {
          id: spec.id,
          side,
          btn,
          seq: prev ? prev.seq : ++actionSeq,
        });
        reconcileTopbar();
        return () => {
          const cur = actions.get(spec.id);
          if (!cur) return;
          actions.delete(spec.id);
          cur.btn.remove();
          reconcileTopbar();
        };
      },
      registerLauncherItem(spec) {
        if (!spec || !spec.id) {
          throw new Error("registerLauncherItem requires { id }");
        }
        const prev = launcherItems.get(spec.id);
        launcherItems.set(spec.id, {
          id: spec.id,
          label: spec.label || spec.id,
          group: spec.group || "Views",
          description: spec.description || "",
          onSelect: typeof spec.onSelect === "function" ? spec.onSelect : undefined,
          seq: prev ? prev.seq : ++launcherSeq,
        });
        if (launcherOpen) renderLauncherMenu();
        return () => {
          if (!launcherItems.has(spec.id)) return;
          launcherItems.delete(spec.id);
          if (launcherOpen) renderLauncherMenu();
        };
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
        if (!isPanelInPopover(id)) {
          moveIntoZone(panel.element, targetZone);
        }
        if (targetZone === "center") state.activeCenterId = id;
        if (targetZone === "right") {
          state.activeRightId = id;
          state.rightCollapsed = false;
        }
        if (targetZone === "left") {
          state.leftCollapsed = false;
        }
        clearConflictingMaximize(targetZone);
        writeStoredState(storageKey, state);
        render();
      },
      activate(zone, id) {
        const panel = panels.get(id);
        if (!panel) return;
        if (zone && (zone === "left" || zone === "center" || zone === "right") && zone !== panel.zone) {
          panel.zone = zone;
          if (!isPanelInPopover(id)) {
            moveIntoZone(panel.element, zone);
          }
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
        clearConflictingMaximize(effectiveZone);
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
      maximize(zone) {
        closeLauncher();
        const next = zone === "center" || zone === "right" ? zone : null;
        if (next === "right") {
          state.rightCollapsed = false;
        }
        maximizedZone = next;
        render();
      },
      toggleMaximize(zone) {
        if (zone !== "center" && zone !== "right") return;
        api.maximize(maximizedZone === zone ? null : zone);
      },
      openPopover(opts = {}) {
        closeLauncher();
        closePopover();

        const popEl = document.createElement("div");
        popEl.className = "umw-wb-popover";
        popEl.setAttribute("role", "dialog");
        if (opts.id) popEl.dataset.popoverId = String(opts.id);
        if (opts.width) {
          popEl.style.setProperty(
            "width",
            typeof opts.width === "number" ? `${opts.width}px` : String(opts.width),
          );
        }

        const headEl = document.createElement("div");
        headEl.className = "umw-wb-popover-head";
        const titleEl = document.createElement("span");
        titleEl.className = "umw-wb-popover-title";
        titleEl.textContent = opts.title || "";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "btn ghost sm umw-wb-popover-close";
        closeBtn.setAttribute("aria-label", "Close popover");
        closeBtn.textContent = "×";
        closeBtn.onclick = () => closePopover();
        headEl.append(titleEl, closeBtn);

        const bodyEl = document.createElement("div");
        bodyEl.className = "umw-wb-popover-body";
        if (typeof opts.content === "string") {
          bodyEl.textContent = opts.content;
        } else if (opts.content && opts.content.nodeType === 1) {
          bodyEl.append(opts.content);
        }

        popEl.append(headEl, bodyEl);
        wb.append(popEl);
        positionFloating(popEl, opts.anchor || rightActions);

        const entry = {
          id: opts.id || null,
          el: popEl,
          anchor: opts.anchor || null,
          panelId: null,
          onClose: typeof opts.onClose === "function" ? opts.onClose : undefined,
        };
        activePopover = entry;

        return () => {
          if (activePopover === entry) {
            closePopover();
          }
        };
      },
      closePopover() {
        closePopover();
      },
      openSubView(id, opts = {}) {
        const mode = opts.mode || "right";
        const panel = panels.get(id);
        if (mode === "right") {
          if (panel) api.openRightTab(id);
          return;
        }
        if (mode === "fullscreen") {
          if (!panel) return;
          api.activate(panel.zone, id);
          if (panel.zone === "center" || panel.zone === "right") {
            api.maximize(panel.zone);
          }
          return;
        }
        if (mode === "popover") {
          if (opts.content !== undefined) {
            return api.openPopover({
              id,
              anchor: opts.anchor,
              title: opts.title ?? panel?.title ?? id,
              content: opts.content,
              width: opts.width,
              onClose: opts.onClose,
            });
          }
          if (!panel) return () => {};
          closeLauncher();
          closePopover();
          panel.element.dataset.wbPanelId = panel.id;
          panel.element.dataset.wbSlot = "primary";
          panel.element.setAttribute("role", "tabpanel");
          panel.element.setAttribute("aria-hidden", "false");
          const closer = api.openPopover({
            id: panel.id,
            anchor: opts.anchor || launcherBtn,
            title: opts.title ?? panel.title,
            content: panel.element,
            width: opts.width,
            onClose: opts.onClose,
          });
          if (activePopover) {
            activePopover.panelId = panel.id;
          }
          return closer;
        }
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
          if (typeof force === "boolean") {
            state.leftCollapsed = force;
          } else if (maximizedZone !== null) {
            maximizedZone = null;
            state.leftCollapsed = false;
          } else {
            state.leftCollapsed = !state.leftCollapsed;
          }
          if (!state.leftCollapsed) maximizedZone = null;
        } else if (side === "right") {
          if (typeof force === "boolean") {
            state.rightCollapsed = force;
          } else if (maximizedZone === "center") {
            maximizedZone = null;
            state.rightCollapsed = false;
          } else {
            state.rightCollapsed = !state.rightCollapsed;
          }
          if (state.rightCollapsed && maximizedZone === "right") {
            maximizedZone = null;
          }
        }
        writeStoredState(storageKey, state);
        render();
      },
      getState() {
        const cur = effectiveSelections(panelsIn("center"), panelsIn("right"));
        return {
          ...state,
          maximizedZone,
          actions: [...actions.keys()],
          popoverOpen: Boolean(activePopover),
          activeCenterId: cur.activeCenterId,
          activeRightId: cur.activeRightId,
          secondaryRightId: cur.secondaryRightId,
          panels: [...panels.values()].map((p) => ({
            id: p.id,
            title: p.title,
            zone: p.zone,
            order: p.order,
            group: p.group,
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
    launcherBtn.onclick = () => toggleLauncher();
    rightMaxBtn.onclick = () => api.toggleMaximize("right");
    centerMaxBtn.onclick = () => api.toggleMaximize("center");
    centerFloatMaxBtn.onclick = () => api.toggleMaximize("center");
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

    function onWindowKeyDown(e) {
      if (e?.key !== "Escape") return;
      if (launcherOpen) {
        closeLauncher();
        return;
      }
      if (activePopover) {
        closePopover();
        return;
      }
      if (maximizedZone !== null) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag !== "INPUT" && activeTag !== "TEXTAREA" && activeTag !== "SELECT") {
          api.maximize(null);
        }
      }
    }

    function onWindowPointerDown(e) {
      const target = e?.target;
      if (launcherOpen && launcherMenuEl) {
        const insideMenu =
          target &&
          (target === launcherMenuEl ||
            launcherMenuEl.contains?.(target) ||
            target === launcherBtn ||
            launcherBtn.contains?.(target));
        if (!insideMenu) closeLauncher();
      }
      if (activePopover) {
        const popEl = activePopover.el;
        const anchorEl = activePopover.anchor;
        const insidePopover =
          target &&
          (target === popEl ||
            popEl.contains?.(target) ||
            (anchorEl && (target === anchorEl || anchorEl.contains?.(target))));
        if (!insidePopover) closePopover();
      }
    }

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("pointerdown", onWindowPointerDown);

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

      if (el.dataset?.zone === "topbar") {
        const side = el.dataset?.side === "left" ? "left" : "right";
        const target = side === "left" ? topbarLeft : topbarRight;
        const prev = topbarAdopted.get(el);
        topbarAdopted.set(el, {
          element: el,
          side,
          seq: prev ? prev.seq : ++topbarAdoptedSeq,
        });
        if (el.parentElement !== target) {
          target.append(el);
        }
        reconcileTopbar();
        return;
      }

      const id = el.dataset?.component || el.id || `panel-${seq + 1}`;
      const zone = resolveZone({ id, element: el });
      registerPanelInternal(
        {
          id,
          title: inferTitle(el, id),
          zone,
          order: resolveOrder({ id }, zone),
          group: el.dataset?.group || null,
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
      let topbarChanged = false;
      for (const rec of records) {
        for (const node of rec.removedNodes) {
          if (node.nodeType !== 1) continue;
          if (topbarAdopted.has(node)) {
            if (node.parentElement !== topbarLeft && node.parentElement !== topbarRight) {
              topbarAdopted.delete(node);
              topbarChanged = true;
            }
          }
          for (const [id, p] of panels.entries()) {
            if (isPanelInPopover(id)) continue;
            if (p.element === node && (!p.element.isConnected || !wb.contains(p.element))) {
              unregister(id);
            }
          }
        }
      }
      if (topbarChanged) reconcileTopbar();
    });
    for (const container of [leftPanelsWrap, centerBody, rightBody, topbarLeft, topbarRight]) {
      removalObserver.observe(container, { childList: true });
    }

    render();

    return () => {
      endDrag(false);
      closeLauncher();
      closePopover();
      regionObserver.disconnect();
      removalObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("pointerdown", onWindowPointerDown);
      document.body.classList.remove("umw-wb-resizing");
      document.body.classList.remove("umw-wb-active");

      // Restore adopted elements cleanly back to shell:region
      for (const p of [...panels.values()]) {
        cleanPanelAttributes(p.element);
        if (p.adopted) {
          region.append(p.element);
        }
      }
      for (const entry of [...topbarAdopted.values()]) {
        region.append(entry.element);
      }
      topbarAdopted.clear();
      actions.clear();

      topLeftBtn.remove();
      topbarLeft.remove();
      topbarActions.remove();
      wb.remove();
    };
  },
};
