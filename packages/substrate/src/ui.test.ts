import { afterEach, describe, expect, it } from "vitest";
import {
  SHELL_EVENTS,
  createEmptyState,
  createErrorBanner,
  createPanelHead,
  el,
  emitShellEvent,
  onShellEvent,
  svgEl,
} from "./ui.js";

function installFakeDom() {
  const makeNode = (tag: string, ns?: string): any => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Array<(ev: any) => void>>();
    const children: any[] = [];
    const node: any = {
      tagName: tag.toUpperCase(),
      namespaceURI: ns ?? null,
      className: "",
      id: "",
      title: "",
      textContent: "",
      dataset: {},
      children,
      childNodes: children,
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      append(...items: any[]) {
        for (const item of items) children.push(item);
      },
      addEventListener(name: string, fn: (ev: any) => void) {
        const list = listeners.get(name) ?? [];
        list.push(fn);
        listeners.set(name, list);
      },
      dispatch(name: string, ev: any = {}) {
        for (const fn of listeners.get(name) ?? []) fn(ev);
      },
    };
    return node;
  };

  const target = new EventTarget();
  const prevWindow = (globalThis as any).window;
  const prevDocument = (globalThis as any).document;

  (globalThis as any).window = target;
  (globalThis as any).document = {
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (ns: string, tag: string) => makeNode(tag, ns),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
  };

  return () => {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
  };
}

let restoreDom: (() => void) | undefined;
afterEach(() => {
  restoreDom?.();
  restoreDom = undefined;
});

describe("substrate/ui", () => {
  it("defines canonical cross-panel SHELL_EVENTS constants", () => {
    expect(SHELL_EVENTS.SELECT).toBe("shell:select");
    expect(SHELL_EVENTS.THREAD_REFRESH).toBe("shell:thread-refresh");
    expect(SHELL_EVENTS.SESSION_SELECT).toBe("shell:session-select");
    expect(SHELL_EVENTS.BEAT_SELECT).toBe("shell:beat-select");
    expect(SHELL_EVENTS.NOTIFY).toBe("shell:notify");
    expect(SHELL_EVENTS.APPROVAL_DECISION).toBe("shell:approval-decision");
  });

  it("emitShellEvent safely no-ops without window and dispatches/unsubscribes when present", () => {
    expect(() => emitShellEvent(SHELL_EVENTS.NOTIFY, { title: "hi" })).not.toThrow();

    restoreDom = installFakeDom();
    const received: unknown[] = [];
    const dispose = onShellEvent<{ id: string }>(
      SHELL_EVENTS.SESSION_SELECT,
      (detail) => received.push(detail.id),
    );

    emitShellEvent(SHELL_EVENTS.SESSION_SELECT, { id: "thread-7" });
    expect(received).toEqual(["thread-7"]);

    dispose();
    emitShellEvent(SHELL_EVENTS.SESSION_SELECT, { id: "thread-8" });
    expect(received).toEqual(["thread-7"]);
  });

  it("builds safe HTML and SVG nodes without innerHTML", () => {
    restoreDom = installFakeDom();

    const rect = svgEl("rect", { x: 2, y: 4, width: 10, height: 12 });
    expect(rect.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(rect.getAttribute("width")).toBe("10");

    const head = createPanelHead({
      title: "Inspector",
      badge: { text: "live", tone: "live" },
    });
    expect(head.className).toBe("umw-panel-head");

    let retried = 0;
    const err = createErrorBanner({
      title: "Broken turn",
      message: "mlx runner failed",
      actionLabel: "New thread",
      onAction: () => {
        retried += 1;
      },
    });
    expect(err.className).toBe("umw-error-banner");
    expect(err.getAttribute("role")).toBe("alert");
    const btn = err.children[1];
    btn.dispatch("click");
    expect(retried).toBe(1);

    const empty = createEmptyState({
      title: "Nothing queued",
      description: "All pending approvals cleared.",
    });
    expect(empty.className).toBe("umw-empty-state");

    const box = el("div", { dataset: { zone: "right" }, text: "ok" }, [false, null]);
    expect(box.dataset.zone).toBe("right");
    expect(box.textContent).toBe("ok");
  });
});
