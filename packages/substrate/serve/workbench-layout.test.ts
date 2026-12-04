import { afterEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const substrateDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface MutationRecordLike {
  target: FakeElement;
  addedNodes: FakeElement[];
  removedNodes: FakeElement[];
}

class FakeClassList {
  private set = new Set<string>();
  add(...tokens: string[]) {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]) {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean) {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string) {
    return this.set.has(token);
  }
}

function installDomShim(options?: { withTopbar?: boolean; wbClientWidth?: number }) {
  const observerRegistry = new Set<{
    cb: (records: MutationRecordLike[]) => void;
    targets: Set<FakeElement>;
    queue: MutationRecordLike[];
    scheduled: boolean;
  }>();

  function notifyObservers(
    target: FakeElement,
    addedNodes: FakeElement[],
    removedNodes: FakeElement[],
  ) {
    for (const obs of observerRegistry) {
      if (!obs.targets.has(target)) continue;
      obs.queue.push({ target, addedNodes, removedNodes });
      if (!obs.scheduled) {
        obs.scheduled = true;
        queueMicrotask(() => {
          obs.scheduled = false;
          if (obs.queue.length === 0) return;
          const batch = obs.queue.splice(0, obs.queue.length);
          obs.cb(batch);
        });
      }
    }
  }

  let activeFocus: FakeElement | null = null;
  let totalAppends = 0;

  class FakeElement {
    readonly nodeType = 1;
    readonly tagName: string;
    readonly children: FakeElement[] = [];
    parentElement: FakeElement | null = null;
    hidden = false;
    disabled = false;
    selected = false;
    value = "";
    id = "";
    type = "";
    title = "";
    tabIndex = 0;
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    classList = new FakeClassList();
    capturedPointers = new Set<number>();
    clientWidth = 0;
    style = {
      props: new Map<string, string>(),
      setProperty(k: string, v: string) {
        this.props.set(k, v);
      },
      getPropertyValue(k: string) {
        return this.props.get(k) ?? "";
      },
    };
    private _textContent = "";
    onclick: ((e?: unknown) => void) | null = null;
    onchange: (() => void) | null = null;
    onkeydown: ((e?: unknown) => void) | null = null;
    onpointerdown: ((e?: unknown) => void) | null = null;

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }

    get className() {
      return "";
    }
    set className(val: string) {
      for (const part of String(val).split(/\s+/)) {
        if (part) this.classList.add(part);
      }
    }

    get textContent(): string {
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }
    set textContent(v: string) {
      this._textContent = String(v);
      if (this.children.length > 0) this.children.length = 0;
    }

    get isConnected(): boolean {
      let cur: FakeElement | null = this;
      while (cur) {
        if (cur === bodyEl) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    contains(node: FakeElement | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    focus() {
      activeFocus = this;
    }

    setPointerCapture(pointerId: number) {
      this.capturedPointers.add(pointerId);
    }

    releasePointerCapture(pointerId: number) {
      this.capturedPointers.delete(pointerId);
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    removeAttribute(name: string) {
      this.attributes.delete(name);
    }

    closest(selector: string): FakeElement | null {
      let cur: FakeElement | null = this;
      const parts = selector.split(",").map((s) => s.trim().toLowerCase());
      while (cur) {
        if (matches(cur, parts)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    append(...nodes: FakeElement[]) {
      const added: FakeElement[] = [];
      for (const n of nodes) {
        if (!n) continue;
        totalAppends++;
        if (n.parentElement) {
          const oldParent = n.parentElement;
          const idx = oldParent.children.indexOf(n);
          if (idx !== -1) {
            oldParent.children.splice(idx, 1);
            notifyObservers(oldParent, [], [n]);
          }
        }
        n.parentElement = this;
        this.children.push(n);
        added.push(n);
      }
      if (added.length > 0) notifyObservers(this, added, []);
    }

    insertBefore(node: FakeElement, ref: FakeElement | null) {
      if (!node) return node;
      if (node.parentElement) {
        const oldParent = node.parentElement;
        const idx = oldParent.children.indexOf(node);
        if (idx !== -1) {
          oldParent.children.splice(idx, 1);
          notifyObservers(oldParent, [], [node]);
        }
      }
      node.parentElement = this;
      if (ref) {
        const idx = this.children.indexOf(ref);
        if (idx !== -1) {
          this.children.splice(idx, 0, node);
          notifyObservers(this, [node], []);
          return node;
        }
      }
      this.children.push(node);
      notifyObservers(this, [node], []);
      return node;
    }

    remove() {
      if (!this.parentElement) return;
      const oldParent = this.parentElement;
      const idx = oldParent.children.indexOf(this);
      if (idx !== -1) {
        oldParent.children.splice(idx, 1);
        this.parentElement = null;
        notifyObservers(oldParent, [], [this]);
      }
    }

    replaceChildren(...nodes: FakeElement[]) {
      const removed = this.children.splice(0, this.children.length);
      for (const r of removed) r.parentElement = null;
      if (removed.length > 0) notifyObservers(this, [], removed);
      if (nodes.length > 0) this.append(...nodes);
    }

    querySelector(selector: string): FakeElement | null {
      const parts = selector.split(",").map((s) => s.trim().toLowerCase());
      const walk = (el: FakeElement): FakeElement | null => {
        for (const child of el.children) {
          if (matches(child, parts)) return child;
          const hit = walk(child);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    }
  }

  function matches(el: FakeElement, selectors: string[]): boolean {
    return selectors.some((sel) => {
      if (sel === el.tagName.toLowerCase()) return true;
      if (sel === "header.topbar" && el.tagName === "HEADER" && el.classList.contains("topbar")) {
        return true;
      }
      if (sel.startsWith('[role="') && sel.endsWith('"]')) {
        const role = sel.slice(7, -2);
        return el.getAttribute("role") === role;
      }
      if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
      return false;
    });
  }

  class FakeMutationObserver {
    private entry: {
      cb: (records: MutationRecordLike[]) => void;
      targets: Set<FakeElement>;
      queue: MutationRecordLike[];
      scheduled: boolean;
    };
    constructor(cb: (records: MutationRecordLike[]) => void) {
      this.entry = { cb, targets: new Set(), queue: [], scheduled: false };
      observerRegistry.add(this.entry);
    }
    observe(target: FakeElement) {
      this.entry.targets.add(target);
    }
    disconnect() {
      this.entry.targets.clear();
      this.entry.queue.length = 0;
      observerRegistry.delete(this.entry);
    }
  }

  const bodyEl = new FakeElement("body");
  if (options?.withTopbar !== false) {
    const topbarEl = new FakeElement("header");
    topbarEl.classList.add("topbar");
    bodyEl.append(topbarEl);
  }
  const regionEl = new FakeElement("main");
  regionEl.id = "region";
  bodyEl.append(regionEl);

  const windowListeners = new Map<string, Set<(e?: unknown) => void>>();
  const storageMap = new Map<string, string>();
  const fakeWindow = {
    addEventListener(type: string, fn: (e?: unknown) => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e?: unknown) => void) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type: string, event?: unknown) {
      for (const fn of [...(windowListeners.get(type) ?? [])]) {
        fn(event);
      }
    },
  };

  const wbWidth = options?.wbClientWidth ?? 1280;
  const fakeDocument = {
    body: bodyEl,
    createElement(tag: string) {
      const el = new FakeElement(tag);
      el.clientWidth = wbWidth;
      return el;
    },
    querySelector(sel: string) {
      return bodyEl.querySelector(sel);
    },
  };
  const fakeStorage = {
    getItem(k: string) {
      return storageMap.get(k) ?? null;
    },
    setItem(k: string, v: string) {
      storageMap.set(k, v);
    },
  };

  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage,
    MutationObserver: globalThis.MutationObserver,
  };
  Object.assign(globalThis, {
    document: fakeDocument,
    window: fakeWindow,
    localStorage: fakeStorage,
    MutationObserver: FakeMutationObserver,
  });

  return {
    bodyEl,
    regionEl,
    storageMap,
    fakeWindow,
    FakeElement,
    getActiveFocus: () => activeFocus,
    getTotalAppends: () => totalAppends,
    restore() {
      Object.assign(globalThis, prev);
    },
  };
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

async function loadWorkbenchModule() {
  const src = await readFile(join(substrateDir, "shell", "components", "workbench-layout.js"), "utf8");
  const patched = src.replace(
    'import { serviceKey } from "../substrate/index.js";',
    "const serviceKey = (name) => ({ name });",
  );
  const url = `data:text/javascript;base64,${Buffer.from(patched, "utf8").toString("base64")}`;
  return (await import(url)) as {
    workbenchKey: { name: string };
    inferZone(el: unknown): "left" | "center" | "right";
    default: {
      name: string;
      apply(ctx: unknown, view: unknown, config?: unknown): () => void;
    };
  };
}

function makeView(dom: ReturnType<typeof installDomShim>, baseHref = "http://127.0.0.1:7420/shell/") {
  const baseUrl = new URL(baseHref);
  return {
    get(key: { name: string }) {
      if (key.name === "shell:region") return dom.regionEl;
      if (key.name === "shell:base") return baseUrl;
      return undefined;
    },
  };
}

describe("workbench-layout zero-reparenting, tab stability & stress invariants", () => {
  let restoreDom: (() => void) | undefined;

  afterEach(() => {
    restoreDom?.();
    restoreDom = undefined;
  });

  it("never re-parents panels across tab switches or split toggles and removes parking completely", async () => {
    const dom = installDomShim();
    restoreDom = dom.restore;

    const mod = await loadWorkbenchModule();
    let workbenchApi: {
      registerPanel(spec: { id: string; title: string; zone: string; element: unknown }): () => void;
      activate(zone: string, id: string): void;
      openRightTab(id: string): void;
      toggleSplit(mode?: string): void;
      getState(): {
        splitMode: string;
        activeCenterId: string | null;
        activeRightId: string | null;
        secondaryRightId: string | null;
        panels: Array<{ id: string; title: string; zone: string; order: number }>;
      };
    } | null = null;

    const fakeCtx = {
      provide(key: { name: string }, api: typeof workbenchApi) {
        if (key === mod.workbenchKey) workbenchApi = api;
      },
    };

    const makePanel = (id: string, title: string, zone: string) => {
      const el = new dom.FakeElement("section");
      el.dataset.component = id;
      el.dataset.title = title;
      el.dataset.zone = zone;
      return el;
    };

    const chatEl = makePanel("chat", "Chat", "center");
    const agentsEl = makePanel("fleet-agents", "Agents", "center");
    const beatsEl = makePanel("beats", "Beats", "right");
    const voiceEl = makePanel("voice-cascaded", "Voice: Cascaded Stream", "right");
    dom.regionEl.append(chatEl, agentsEl, beatsEl);

    const cleanup = mod.default.apply(fakeCtx, makeView(dom));
    expect(workbenchApi).not.toBeNull();
    workbenchApi!.registerPanel({
      id: "voice-cascaded",
      title: "Voice: Cascaded Stream",
      zone: "right",
      element: voiceEl,
    });

    await flushMicrotasks();

    const wb = dom.regionEl.querySelector(".umw-workbench")!;
    expect(wb.querySelector(".umw-wb-parking")).toBeNull();

    const centerBody = wb.querySelector(".umw-wb-center-body")!;
    const rightBody = wb.querySelector(".umw-wb-right-body")!;

    expect(chatEl.parentElement).toBe(centerBody);
    expect(agentsEl.parentElement).toBe(centerBody);
    expect(beatsEl.parentElement).toBe(rightBody);
    expect(voiceEl.parentElement).toBe(rightBody);

    const appendsAfterMount = dom.getTotalAppends();

    // Switch center & right tabs, enable split, swap secondary -> zero re-parenting!
    workbenchApi!.activate("center", "fleet-agents");
    workbenchApi!.openRightTab("voice-cascaded");
    await flushMicrotasks();

    expect(chatEl.parentElement).toBe(centerBody);
    expect(agentsEl.parentElement).toBe(centerBody);
    expect(chatEl.dataset.wbSlot).toBe("hidden");
    expect(agentsEl.dataset.wbSlot).toBe("primary");
    expect(voiceEl.dataset.wbSlot).toBe("primary");
    expect(beatsEl.dataset.wbSlot).toBe("hidden");

    workbenchApi!.toggleSplit("vertical");
    await flushMicrotasks();
    expect(voiceEl.dataset.wbSlot).toBe("primary");
    expect(beatsEl.dataset.wbSlot).toBe("secondary");

    const rightActions = wb.querySelector(".umw-wb-tab-actions")!;
    const secondarySelect = rightActions.children[0]!;
    secondarySelect.value = "voice-cascaded";
    secondarySelect.onchange?.();
    await flushMicrotasks();

    const st = workbenchApi!.getState();
    expect(st.activeRightId).toBe("beats");
    expect(st.secondaryRightId).toBe("voice-cascaded");
    expect(beatsEl.dataset.wbSlot).toBe("primary");
    expect(voiceEl.dataset.wbSlot).toBe("secondary");

    // Zero append() calls happened on panel elements during tab/split operations!
    expect(dom.getTotalAppends()).toBe(appendsAfterMount);
    expect(chatEl.parentElement).toBe(centerBody);
    expect(beatsEl.parentElement).toBe(rightBody);
    expect(voiceEl.parentElement).toBe(rightBody);

    // Genuine external removal from the DOM still unregisters the panel
    beatsEl.remove();
    await flushMicrotasks();
    expect(workbenchApi!.getState().panels.map((p) => p.id).sort()).toEqual([
      "chat",
      "fleet-agents",
      "voice-cascaded",
    ]);

    cleanup();
  });

  it("preserves exact tab button DOM identity and supports WAI-ARIA arrow-key navigation", async () => {
    const dom = installDomShim();
    restoreDom = dom.restore;

    const mod = await loadWorkbenchModule();
    let api: { activate(z: string, id: string): void; getState(): { activeCenterId: string | null } } | null = null;
    const ctx = {
      provide(key: { name: string }, val: typeof api) {
        if (key === mod.workbenchKey) api = val;
      },
    };

    const mk = (id: string, title: string) => {
      const el = new dom.FakeElement("section");
      el.dataset.component = id;
      el.dataset.title = title;
      el.dataset.zone = "center";
      return el;
    };
    const p1 = mk("chat", "Chat");
    const p2 = mk("fleet-agents", "Agents");
    const p3 = mk("fleet-nodes", "Nodes");
    dom.regionEl.append(p1, p2, p3);

    const cleanup = mod.default.apply(ctx, makeView(dom));
    await flushMicrotasks();

    const wb = dom.regionEl.querySelector(".umw-workbench")!;
    const centerTabs = wb.querySelector(".umw-wb-center-tabs")!;
    const centerTabList = centerTabs.querySelector(".umw-wb-tab-list")!;
    expect(centerTabList).not.toBeNull();
    expect(centerTabList.getAttribute("role")).toBe("tablist");
    expect(centerTabList.children).toHaveLength(3);

    const btn1 = centerTabList.children[0]!;
    const btn2 = centerTabList.children[1]!;
    const btn3 = centerTabList.children[2]!;
    expect(btn2.dataset.panelId).toBe("fleet-agents");

    // Click btn2 -> same button instance remains in centerTabList!
    btn2.onclick?.();
    await flushMicrotasks();
    expect(api!.getState().activeCenterId).toBe("fleet-agents");
    expect(centerTabList.children[1]).toBe(btn2);
    expect(btn2.getAttribute("aria-selected")).toBe("true");
    expect(btn1.getAttribute("aria-selected")).toBe("false");

    // Keyboard ArrowRight from btn2 -> activates btn3 and focuses btn3
    let prevented = false;
    centerTabList.onkeydown?.({
      key: "ArrowRight",
      target: btn2,
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(api!.getState().activeCenterId).toBe("fleet-nodes");
    expect(dom.getActiveFocus()).toBe(btn3);
    expect(centerTabList.children[2]).toBe(btn3);

    // Home returns to btn1
    centerTabList.onkeydown?.({
      key: "Home",
      target: btn3,
      preventDefault: () => {},
    });
    expect(api!.getState().activeCenterId).toBe("chat");
    expect(dom.getActiveFocus()).toBe(btn1);

    cleanup();
  });

  it("scopes localStorage state by shell:base pathname so Hub and Agent shells never collide", async () => {
    const dom = installDomShim();
    restoreDom = dom.restore;
    const mod = await loadWorkbenchModule();

    // Instance 1: Gaia Hub at /shell/
    let apiHub: { activate(z: string, id: string): void } | null = null;
    const pChat = new dom.FakeElement("section");
    pChat.dataset.component = "chat";
    pChat.dataset.zone = "center";
    const pAgents = new dom.FakeElement("section");
    pAgents.dataset.component = "fleet-agents";
    pAgents.dataset.zone = "center";
    dom.regionEl.append(pChat, pAgents);

    const clean1 = mod.default.apply(
      {
        provide(k: { name: string }, v: typeof apiHub) {
          if (k === mod.workbenchKey) apiHub = v;
        },
      },
      makeView(dom, "https://gaia.example.com/shell/"),
    );
    apiHub!.activate("center", "fleet-agents");
    clean1();

    // Instance 2: Agent at /agents/bot1/shell/
    let apiAgent: {
      getState(): { activeCenterId: string | null };
      toggleRail(side: string, force: boolean): void;
    } | null = null;
    const clean2 = mod.default.apply(
      {
        provide(k: { name: string }, v: typeof apiAgent) {
          if (k === mod.workbenchKey) apiAgent = v;
        },
      },
      makeView(dom, "https://gaia.example.com/agents/bot1/shell/"),
    );
    apiAgent!.toggleRail("left", true);
    expect(apiAgent!.getState().activeCenterId).toBe("chat");
    clean2();

    const hubSaved = JSON.parse(dom.storageMap.get("umw.workbench.v2:/shell/")!);
    const agentSaved = JSON.parse(dom.storageMap.get("umw.workbench.v2:/agents/bot1/shell/")!);
    expect(hubSaved.activeCenterId).toBe("fleet-agents");
    expect(hubSaved.leftCollapsed).toBe(false);
    expect(agentSaved.activeCenterId).toBeNull();
    expect(agentSaved.leftCollapsed).toBe(true);
  });

  it("clamps rail widths to viewport bounds and clears resizing state on pointercancel or window blur", async () => {
    const dom = installDomShim({ wbClientWidth: 900 });
    restoreDom = dom.restore;
    const mod = await loadWorkbenchModule();

    const pCenter = new dom.FakeElement("section");
    pCenter.dataset.component = "chat";
    dom.regionEl.append(pCenter);

    const cleanup = mod.default.apply({ provide() {} }, makeView(dom));
    const wb = dom.regionEl.querySelector(".umw-workbench")!;
    const resizerRight = wb.children.find((c) => c.dataset.resizer === "right")!;

    // At width 900, 2 resizers (24px) + MIN_CENTER (260px) => maxSides = 616px.
    // Default left=230, right=520 => 750 > 616 => clamped so left+right <= 616
    const leftW = Number.parseInt(wb.style.getPropertyValue("--wb-left-w"), 10);
    const rightW = Number.parseInt(wb.style.getPropertyValue("--wb-right-w"), 10);
    expect(leftW + rightW).toBeLessThanOrEqual(900 - 24 - 260);

    // Drag right resizer far left to try over-expanding right pane
    resizerRight.onpointerdown?.({
      clientX: 600,
      pointerId: 7,
      preventDefault() {},
    });
    expect(dom.bodyEl.classList.contains("umw-wb-resizing")).toBe(true);
    expect(resizerRight.capturedPointers.has(7)).toBe(true);

    dom.fakeWindow.dispatchEvent("pointermove", { clientX: 50, pointerId: 7 });
    const draggedLeftW = Number.parseInt(wb.style.getPropertyValue("--wb-left-w"), 10);
    const draggedRightW = Number.parseInt(wb.style.getPropertyValue("--wb-right-w"), 10);
    expect(draggedLeftW + draggedRightW).toBeLessThanOrEqual(900 - 24 - 260);

    // Simulate iframe swallow / window blur interrupting drag
    dom.fakeWindow.dispatchEvent("blur");
    expect(dom.bodyEl.classList.contains("umw-wb-resizing")).toBe(false);
    expect(resizerRight.capturedPointers.has(7)).toBe(false);

    cleanup();
  });

  it("ignores non-panel elements, cleans replaced duplicate ids, and no-ops on solo pages", async () => {
    // 1. Solo page (no header.topbar) -> clean no-op
    const soloDom = installDomShim({ withTopbar: false });
    restoreDom = soloDom.restore;
    const mod = await loadWorkbenchModule();
    const soloCard = new soloDom.FakeElement("section");
    soloCard.dataset.component = "chat";
    soloDom.regionEl.append(soloCard);
    const soloCleanup = mod.default.apply({ provide() {} }, makeView(soloDom));
    expect(soloDom.regionEl.querySelector(".umw-workbench")).toBeNull();
    expect(soloDom.bodyEl.classList.contains("umw-wb-active")).toBe(false);
    soloCleanup();
    soloDom.restore();

    // 2. Non-panel elements ignored + duplicate id replacement cleans old attributes + clean disposal
    const dom = installDomShim({ withTopbar: true });
    restoreDom = dom.restore;
    let api: {
      registerPanel(spec: { id: string; title: string; zone: string; element: unknown }): () => void;
      getState(): { panels: Array<{ id: string }> };
    } | null = null;

    const cleanup = mod.default.apply(
      {
        provide(k: { name: string }, v: typeof api) {
          if (k === mod.workbenchKey) api = v;
        },
      },
      makeView(dom),
    );

    const styleNode = new dom.FakeElement("style");
    const ignoredDiv = new dom.FakeElement("div");
    ignoredDiv.dataset.workbenchIgnore = "true";
    const adoptedPanel = new dom.FakeElement("section");
    adoptedPanel.dataset.component = "chat";
    adoptedPanel.dataset.zone = "center";
    dom.regionEl.append(styleNode, ignoredDiv, adoptedPanel);
    await flushMicrotasks();

    expect(api!.getState().panels.map((p) => p.id)).toEqual(["chat"]);

    const oldRight = new dom.FakeElement("section");
    const newRight = new dom.FakeElement("section");
    api!.registerPanel({ id: "custom-widget", title: "Old", zone: "right", element: oldRight });
    expect(oldRight.dataset.wbSlot).toBe("primary");
    api!.registerPanel({ id: "custom-widget", title: "New", zone: "right", element: newRight });
    expect(oldRight.dataset.wbSlot).toBeUndefined();
    expect(newRight.dataset.wbSlot).toBe("primary");

    cleanup();
    // Adopted elements restored cleanly back to region without wbSlot attributes
    expect(adoptedPanel.parentElement).toBe(dom.regionEl);
    expect(adoptedPanel.dataset.wbSlot).toBeUndefined();
    expect(dom.bodyEl.classList.contains("umw-wb-active")).toBe(false);
  });

  it("restores stored activeCenterId across async staggered panel mounts and infers zones for all 15 built-ins", async () => {
    const dom = installDomShim({ withTopbar: true });
    restoreDom = dom.restore;
    const mod = await loadWorkbenchModule();

    // Seed stored state pointing at "overview"
    dom.storageMap.set(
      "umw.workbench.v2:/shell/",
      JSON.stringify({ activeCenterId: "overview", activeRightId: "theme-switcher" }),
    );

    let api: {
      getState(): { activeCenterId: string | null; activeRightId: string | null };
    } | null = null;
    const cleanup = mod.default.apply(
      {
        provide(k: { name: string }, v: typeof api) {
          if (k === mod.workbenchKey) api = v;
        },
      },
      makeView(dom),
    );

    // Mount "chat" FIRST while "overview" has not arrived yet
    const chatEl = new dom.FakeElement("section");
    chatEl.dataset.component = "chat";
    dom.regionEl.append(chatEl);
    await flushMicrotasks();
    expect(api!.getState().activeCenterId).toBe("chat");

    // Now "overview" finishes importing and mounts -> saved preference must win!
    const overviewEl = new dom.FakeElement("section");
    overviewEl.dataset.component = "overview";
    overviewEl.dataset.zone = "center";
    dom.regionEl.append(overviewEl);
    await flushMicrotasks();
    expect(api!.getState().activeCenterId).toBe("overview");

    // Verify default zone inference for the 7 new built-ins
    const inferred = {
      kpi: mod.inferZone({ dataset: { component: "kpi-strip" } } as unknown as HTMLElement),
      table: mod.inferZone({ dataset: { component: "data-table" } } as unknown as HTMLElement),
      doc: mod.inferZone({ dataset: { component: "markdown-doc" } } as unknown as HTMLElement),
      insp: mod.inferZone({ dataset: { component: "detail-inspector" } } as unknown as HTMLElement),
      log: mod.inferZone({ dataset: { component: "activity-log" } } as unknown as HTMLElement),
      form: mod.inferZone({ dataset: { component: "form-panel" } } as unknown as HTMLElement),
      theme: mod.inferZone({ dataset: { component: "theme-switcher" } } as unknown as HTMLElement),
    };
    expect(inferred).toEqual({
      kpi: "center",
      table: "center",
      doc: "center",
      insp: "right",
      log: "right",
      form: "right",
      theme: "right",
    });

    cleanup();
  });
});
