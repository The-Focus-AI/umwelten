/**
 * Isomorphic browser UI primitives and cross-panel event helpers for
 * `@umwelten/substrate` components. Zero external dependencies; safe to
 * import from browser panels via `"../substrate/ui.js"`.
 */

const SVG_NS = "http://www.w3.org/2000/svg";

export const SHELL_EVENTS = {
  SELECT: "shell:select",
  FORM_SUBMIT: "shell:form-submit",
  THREAD_REFRESH: "shell:thread-refresh",
  SESSION_SELECT: "shell:session-select",
  BEAT_SELECT: "shell:beat-select",
  SUBTASK_DONE: "shell:subtask-done",
  NOTIFY: "shell:notify",
  APPROVAL_DECISION: "shell:approval-decision",
  COMMAND: "shell:command",
} as const;

export type ShellEventName =
  | (typeof SHELL_EVENTS)[keyof typeof SHELL_EVENTS]
  | (string & {});

export type ShellChild = Node | string | number | null | undefined | false;

export interface ElProps {
  className?: string;
  text?: string;
  title?: string;
  id?: string;
  dataset?: Record<string, string | undefined>;
  attrs?: Record<string, string | number | boolean | undefined>;
  style?: string;
  on?: Record<string, EventListener>;
}

/** Dispatch a CustomEvent on `window` (no-op outside DOM hosts). */
export function emitShellEvent<T = unknown>(
  name: ShellEventName,
  detail?: T,
): void {
  if (typeof window === "undefined" || typeof CustomEvent === "undefined") {
    return;
  }
  window.dispatchEvent(new CustomEvent(name, { detail }));
}

/**
 * Subscribe to a CustomEvent on `window`, returning a disposer compatible
 * with Substrate LIFO cleanup.
 */
export function onShellEvent<T = unknown>(
  name: ShellEventName,
  handler: (detail: T, ev: CustomEvent<T>) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<T>;
    handler(custom.detail, custom);
  };
  window.addEventListener(name, listener);
  return () => window.removeEventListener(name, listener);
}

/** Create an SVG element with attributes and children safely (no innerHTML). */
export function svgEl(
  tag: string,
  attrs: Record<string, string | number | undefined> = {},
  children: ShellChild[] = [],
): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined) {
      node.setAttribute(key, String(value));
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      node.append(document.createTextNode(String(child)));
    } else {
      node.append(child);
    }
  }
  return node;
}

/** Create an HTML element with class, text, attributes, datasets, and listeners. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: ElProps,
  children?: ShellChild[],
): HTMLElementTagNameMap[K];
export function el(
  tag: string,
  props?: ElProps,
  children?: ShellChild[],
): HTMLElement;
export function el(
  tag: string,
  props: ElProps = {},
  children: ShellChild[] = [],
): HTMLElement {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.id) node.id = props.id;
  if (props.title) node.title = props.title;
  if (props.style) node.setAttribute("style", props.style);
  if (props.text !== undefined) node.textContent = props.text;
  if (props.dataset) {
    for (const [key, value] of Object.entries(props.dataset)) {
      if (value !== undefined) node.dataset[key] = value;
    }
  }
  if (props.attrs) {
    for (const [key, value] of Object.entries(props.attrs)) {
      if (value === undefined || value === false) continue;
      node.setAttribute(key, value === true ? "" : String(value));
    }
  }
  if (props.on) {
    for (const [eventName, fn] of Object.entries(props.on)) {
      node.addEventListener(eventName, fn);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === "string" || typeof child === "number") {
      node.append(document.createTextNode(String(child)));
    } else {
      node.append(child);
    }
  }
  return node;
}

/** Create a canonical `.umw-panel-head` row with optional badge and actions. */
export function createPanelHead(opts: {
  title: string;
  subtitle?: string;
  badge?: {
    text: string;
    tone?: "live" | "warn" | "info" | "danger" | "dark";
  };
  actions?: HTMLElement[];
}): HTMLElement {
  const titleWrap = el("div", { className: "umw-panel-title-wrap" }, [
    el("h2", { text: opts.title }),
    opts.subtitle ? el("span", { className: "note", text: opts.subtitle }) : null,
  ]);
  const rightItems: ShellChild[] = [];
  if (opts.badge) {
    const toneClass = opts.badge.tone ? ` ${opts.badge.tone}` : "";
    rightItems.push(
      el("span", {
        className: `tag${toneClass}`,
        text: opts.badge.text,
      }),
    );
  }
  if (opts.actions?.length) {
    rightItems.push(...opts.actions);
  }
  const actionsWrap =
    rightItems.length > 0
      ? el("div", { className: "umw-panel-actions" }, rightItems)
      : null;

  return el("div", { className: "umw-panel-head" }, [titleWrap, actionsWrap]);
}

/** Create a styled `.umw-empty-state` block with optional primary recovery action. */
export function createEmptyState(opts: {
  title: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
}): HTMLElement {
  const actionBtn =
    opts.actionLabel && opts.onAction
      ? el("button", {
          className: "btn secondary sm",
          text: opts.actionLabel,
          attrs: { type: "button" },
          on: { click: () => opts.onAction?.() },
        })
      : null;

  return el("div", { className: "umw-empty-state" }, [
    el("div", { className: "umw-empty-title", text: opts.title }),
    opts.description
      ? el("p", { className: "note", text: opts.description })
      : null,
    actionBtn,
  ]);
}

/** Create a semantic `.umw-error-banner` with optional recovery button. */
export function createErrorBanner(opts: {
  message: string;
  title?: string;
  actionLabel?: string;
  onAction?: () => void;
}): HTMLElement {
  const actionBtn =
    opts.actionLabel && opts.onAction
      ? el("button", {
          className: "btn secondary sm",
          text: opts.actionLabel,
          attrs: { type: "button" },
          on: { click: () => opts.onAction?.() },
        })
      : null;

  return el("div", { className: "umw-error-banner", attrs: { role: "alert" } }, [
    el("div", { className: "umw-error-body" }, [
      el("div", {
        className: "umw-error-title",
        text: opts.title || "Turn error",
      }),
      el("div", { className: "umw-error-msg mono", text: opts.message }),
    ]),
    actionBtn,
  ]);
}
