import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { listShellComponents, resolveShellRequest } from "./serve-shell.js";

const execFileAsync = promisify(execFile);
const substrateDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function installLayoutDomShim(options?: { withTopbar?: boolean }) {
  class FakeClassList {
    private set = new Set<string>();
    add(...tokens: string[]) {
      for (const t of tokens) if (t) this.set.add(t);
    }
    remove(...tokens: string[]) {
      for (const t of tokens) this.set.delete(t);
    }
    contains(token: string) {
      return this.set.has(token);
    }
  }

  class FakeElement {
    readonly nodeType = 1;
    readonly tagName: string;
    readonly children: FakeElement[] = [];
    parentElement: FakeElement | null = null;
    hidden = false;
    type = "";
    textContent = "";
    id = "";
    dataset: Record<string, string> = {};
    attributes = new Map<string, string>();
    classList = new FakeClassList();
    style = {
      props: new Map<string, string>(),
      setProperty(k: string, v: string) {
        this.props.set(k, v);
      },
      getPropertyValue(k: string) {
        return this.props.get(k) ?? "";
      },
    };
    onclick: ((e?: unknown) => void) | null = null;
    onpointerdown: ((e?: unknown) => void) | null = null;

    constructor(tagName: string) {
      this.tagName = tagName.toUpperCase();
    }

    set className(val: string) {
      for (const p of String(val).split(/\s+/)) if (p) this.classList.add(p);
    }
    get className() {
      return "";
    }

    setAttribute(name: string, value: string) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }

    append(...nodes: FakeElement[]) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.parentElement) {
          const idx = n.parentElement.children.indexOf(n);
          if (idx !== -1) n.parentElement.children.splice(idx, 1);
        }
        n.parentElement = this;
        this.children.push(n);
      }
    }

    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx !== -1) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    querySelector(selector: string): FakeElement | null {
      const sel = selector.trim().toLowerCase();
      for (const child of this.children) {
        if (
          sel === child.tagName.toLowerCase() ||
          (sel === "header.topbar" && child.tagName === "HEADER" && child.classList.contains("topbar")) ||
          (sel.startsWith(".") && child.classList.contains(sel.slice(1)))
        ) {
          return child;
        }
        const hit = child.querySelector(selector);
        if (hit) return hit;
      }
      return null;
    }
  }

  class FakeMutationObserver {
    observe() {}
    disconnect() {}
  }

  const headEl = new FakeElement("head");
  const bodyEl = new FakeElement("body");
  if (options?.withTopbar !== false) {
    const topbar = new FakeElement("header");
    topbar.classList.add("topbar");
    bodyEl.append(topbar);
  }
  const regionEl = new FakeElement("main");
  regionEl.id = "region";
  bodyEl.append(regionEl);

  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    MutationObserver: globalThis.MutationObserver,
  };

  Object.assign(globalThis, {
    document: {
      head: headEl,
      body: bodyEl,
      createElement: (tag: string) => new FakeElement(tag),
      querySelector: (sel: string) => bodyEl.querySelector(sel),
    },
    window: {
      addEventListener() {},
      removeEventListener() {},
    },
    MutationObserver: FakeMutationObserver,
  });

  return {
    headEl,
    bodyEl,
    regionEl,
    FakeElement,
    restore() {
      Object.assign(globalThis, prev);
    },
  };
}

async function loadBuiltInLayout(name: "bottom-dock-layout" | "focus-layout") {
  const src = await readFile(join(substrateDir, "shell", "components", `${name}.js`), "utf8");
  const patched = src.replace(
    'import { serviceKey } from "../substrate/index.js";',
    "const serviceKey = (k) => ({ name: k });",
  );
  const url = `data:text/javascript;base64,${Buffer.from(patched, "utf8").toString("base64")}`;
  return (await import(url)).default as {
    name: string;
    apply(ctx: unknown, view: unknown, config?: unknown): () => void;
  };
}

describe("built-in alternate layouts (bottom-dock-layout & focus-layout)", () => {
  let restoreDom: (() => void) | undefined;

  afterEach(() => {
    restoreDom?.();
    restoreDom = undefined;
  });

  it("serves bottom-dock-layout.js and focus-layout.js via resolveShellRequest when allowlisted and passes node --check", async () => {
    const dockRes = await resolveShellRequest("/shell/components/bottom-dock-layout.js", {
      builtInComponents: ["bottom-dock-layout"],
    });
    expect(dockRes?.status).toBe(200);
    expect(dockRes?.contentType).toContain("application/javascript");
    expect(String(dockRes?.body)).toContain('name: "bottom-dock-layout"');

    const focusRes = await resolveShellRequest("/shell/components/focus-layout.js", {
      builtInComponents: ["focus-layout"],
    });
    expect(focusRes?.status).toBe(200);
    expect(focusRes?.contentType).toContain("application/javascript");
    expect(String(focusRes?.body)).toContain('name: "focus-layout"');

    const disallowed = await resolveShellRequest("/shell/components/bottom-dock-layout.js", {
      builtInComponents: ["chat"],
    });
    expect(disallowed?.status).toBe(404);

    const manifest = await listShellComponents({
      builtInComponents: ["bottom-dock-layout", "focus-layout"],
    });
    expect(manifest).toEqual([
      { id: "bottom-dock-layout", url: "./components/bottom-dock-layout.js" },
      { id: "focus-layout", url: "./components/focus-layout.js" },
    ]);

    for (const file of ["bottom-dock-layout.js", "focus-layout.js"]) {
      await execFileAsync(process.execPath, [
        "--check",
        join(substrateDir, "shell", "components", file),
      ]);
    }
  });

  it("bottom-dock-layout switches tabs without DOM re-parenting and disposes cleanly", async () => {
    const dom = installLayoutDomShim({ withTopbar: true });
    restoreDom = dom.restore;
    const mod = await loadBuiltInLayout("bottom-dock-layout");
    expect(mod.name).toBe("bottom-dock-layout");

    let api: {
      activate(zone: string, id: string): void;
      getState(): { activeCenterId: string | null; activeRightId: string | null; splitMode: string };
    } | null = null;

    const chatEl = new dom.FakeElement("section");
    chatEl.dataset.component = "chat";
    chatEl.dataset.zone = "center";
    const docEl = new dom.FakeElement("section");
    docEl.dataset.component = "markdown-doc";
    docEl.dataset.zone = "center";
    const traceEl = new dom.FakeElement("section");
    traceEl.dataset.component = "traces";
    traceEl.dataset.zone = "right";
    dom.regionEl.append(chatEl, docEl, traceEl);

    const cleanup = mod.apply(
      {
        provide(k: { name: string }, val: typeof api) {
          if (k.name === "shell:workbench") api = val;
        },
      },
      { get: (k: { name: string }) => (k.name === "shell:region" ? dom.regionEl : undefined) },
    );

    expect(dom.bodyEl.classList.contains("umw-dock-active")).toBe(true);
    const mainParent = chatEl.parentElement;
    expect(docEl.parentElement).toBe(mainParent);
    expect(chatEl.dataset.dockSlot).toBe("active");
    expect(docEl.dataset.dockSlot).toBe("hidden");
    expect(traceEl.dataset.dockSlot).toBe("active");

    api!.activate("center", "markdown-doc");
    expect(chatEl.parentElement).toBe(mainParent);
    expect(docEl.parentElement).toBe(mainParent);
    expect(chatEl.dataset.dockSlot).toBe("hidden");
    expect(docEl.dataset.dockSlot).toBe("active");
    expect(api!.getState().splitMode).toBe("bottom-dock");

    cleanup();
    expect(dom.bodyEl.classList.contains("umw-dock-active")).toBe(false);
    expect(chatEl.parentElement).toBe(dom.regionEl);
    expect(docEl.parentElement).toBe(dom.regionEl);
    expect(traceEl.parentElement).toBe(dom.regionEl);
    expect(chatEl.dataset.dockSlot).toBeUndefined();
    expect(dom.regionEl.querySelector(".umw-dock")).toBeNull();
    expect(dom.headEl.children).toHaveLength(0);
  });

  it("focus-layout keeps panels in stage without re-parenting, no-ops on solo pages, and disposes cleanly", async () => {
    const soloDom = installLayoutDomShim({ withTopbar: false });
    restoreDom = soloDom.restore;
    const mod = await loadBuiltInLayout("focus-layout");
    expect(mod.name).toBe("focus-layout");

    const soloEl = new soloDom.FakeElement("section");
    soloEl.dataset.component = "chat";
    soloDom.regionEl.append(soloEl);
    const soloCleanup = mod.apply(
      { provide() {} },
      { get: (k: { name: string }) => (k.name === "shell:region" ? soloDom.regionEl : undefined) },
    );
    expect(soloDom.regionEl.querySelector(".umw-focus-wrap")).toBeNull();
    soloCleanup();
    soloDom.restore();

    const dom = installLayoutDomShim({ withTopbar: true });
    restoreDom = dom.restore;
    let api: {
      activate(zone: string, id: string): void;
      getState(): { activeCenterId: string | null; splitMode: string };
    } | null = null;

    const p1 = new dom.FakeElement("section");
    p1.dataset.component = "chat";
    const p2 = new dom.FakeElement("section");
    p2.dataset.component = "traces";
    dom.regionEl.append(p1, p2);

    const cleanup = mod.apply(
      {
        provide(k: { name: string }, val: typeof api) {
          if (k.name === "shell:workbench") api = val;
        },
      },
      { get: (k: { name: string }) => (k.name === "shell:region" ? dom.regionEl : undefined) },
    );

    expect(dom.bodyEl.classList.contains("umw-focus-active")).toBe(true);
    const stageParent = p1.parentElement;
    expect(p2.parentElement).toBe(stageParent);
    expect(p1.dataset.focusSlot).toBe("active");
    expect(p2.dataset.focusSlot).toBe("hidden");

    api!.activate("center", "traces");
    expect(p1.parentElement).toBe(stageParent);
    expect(p2.parentElement).toBe(stageParent);
    expect(p1.dataset.focusSlot).toBe("hidden");
    expect(p2.dataset.focusSlot).toBe("active");
    expect(api!.getState().splitMode).toBe("focus");

    cleanup();
    expect(dom.bodyEl.classList.contains("umw-focus-active")).toBe(false);
    expect(p1.parentElement).toBe(dom.regionEl);
    expect(p2.parentElement).toBe(dom.regionEl);
    expect(p1.dataset.focusSlot).toBeUndefined();
    expect(dom.regionEl.querySelector(".umw-focus-wrap")).toBeNull();
    expect(dom.headEl.children).toHaveLength(0);
  });
});
