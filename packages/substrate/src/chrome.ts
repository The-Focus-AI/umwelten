/**
 * Shared browser chrome helpers & canonical light/dark theme tokens for
 * `@umwelten/substrate` hosts (Habitats, Gaia Hub, Workbench layouts).
 *
 * Zero external dependencies; isomorphic and browser-safe (`../substrate/chrome.js`).
 */
import { applyThemeToDocument } from "./theme.js";
export { svgEl } from "./ui.js";

export type ThemeModePref = "light" | "dark" | "system";

export const DEFAULT_THEME_LABELS: Record<ThemeModePref, string> = {
  light: "☀ White",
  dark: "☾ Dark",
  system: "◑ System",
};

/**
 * Canonical light + dark CSS custom properties shared across zero-flash HTML heads
 * and runtime theme switching (`habitats-light` / `clean-light` vs `thefocus-dark-amber` / `clean-dark`).
 */
export const SHELL_CHROME_THEME_CSS = `
html[data-home-theme="clean-light"],
html[data-theme="habitats-light"],
html[data-theme="thefocus-cream"],
html[data-theme-mode="light"] {
  color-scheme: light;
  --bg: #FFFFFF;
  --bg-subtle: #f6f7f8;
  --surface: #FFFFFF;
  --border: #e4e7ec;
  --border-strong: #d0d5dd;
  --ink: #101828;
  --ink-2: #344054;
  --ink-3: #667085;
  --ink-4: #98a2b3;
  --ink-5: #eaecf0;
  --action: #101828;
  --action-hover: #1d2939;
  --on-action: #ffffff;
  --accent: #101828;
  --r-sm: 6px;
  --r-md: 10px;
  --r-lg: 14px;
  --r-xl: 18px;
  --border-w: 1px;
  --live: #15803d;
  --live-bg: #ecfdf3;
  --live-border: #abefc6;
  --warn: #b45309;
  --warn-bg: #fffbeb;
  --warn-border: #fde68a;
  --danger: #dc2626;
  --danger-bg: #fef2f2;
  --danger-border: #fecaca;
}
html[data-home-theme="clean-dark"],
html[data-theme="thefocus-dark-amber"],
html[data-theme-mode="dark"] {
  color-scheme: dark;
  --bg: #0e1014;
  --bg-subtle: #141820;
  --surface: #1a1e26;
  --border: #2f343e;
  --border-strong: #434a57;
  --ink: #f3f1ea;
  --ink-2: #b9bdc6;
  --ink-3: #8d929c;
  --ink-4: #686e7a;
  --ink-5: #3a404d;
  --action: #f2b33d;
  --action-hover: #f7c663;
  --on-action: #0e1014;
  --accent: #f2b33d;
  --r-sm: 6px;
  --r-md: 10px;
  --r-lg: 14px;
  --r-xl: 18px;
  --border-w: 1px;
}
`.trim();

/** Format a timestamp or ISO date string as a concise relative duration. */
export function timeAgo(iso?: string | number | null): string {
  if (iso === null || iso === undefined || iso === "") return "";
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** Sort conversation threads with busy items first, then most recently updated, then highest numeric id. */
export function sortThreadsMostRecent<
  T extends { id?: string | number; busy?: boolean; updatedAt?: string },
>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => {
    if (Boolean(a.busy) !== Boolean(b.busy)) return a.busy ? -1 : 1;
    const ta = a.updatedAt ? Date.parse(a.updatedAt) : 0;
    const tb = b.updatedAt ? Date.parse(b.updatedAt) : 0;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return Number(b.id ?? 0) - Number(a.id ?? 0);
  });
}

export interface ThemeModeState {
  pref: ThemeModePref;
  isDark: boolean;
  label: string;
}

export interface ThemeModeControllerOptions {
  storageKey?: string;
  defaultMode?: ThemeModePref;
  lightPreset?: string;
  darkPreset?: string;
  labels?: Partial<Record<ThemeModePref, string>>;
  applyPreset?: boolean;
  onChange?: (state: ThemeModeState) => void;
}

export interface ThemeModeController {
  getPref(): ThemeModePref;
  isDark(): boolean;
  label(): string;
  apply(pref: ThemeModePref): ThemeModeState;
  cycle(): ThemeModeState;
  dispose(): void;
}

const THEME_ORDER: readonly ThemeModePref[] = ["light", "dark", "system"];

function normalizeThemePref(raw: unknown, fallback: ThemeModePref): ThemeModePref {
  return raw === "dark" || raw === "light" || raw === "system" ? raw : fallback;
}

/**
 * Shared light / dark / system theme controller persisted in `localStorage`.
 * Keeps `data-theme-pref`, `data-theme-mode`, `data-theme`, and `data-home-theme` in sync.
 */
export function createThemeModeController(
  options: ThemeModeControllerOptions = {},
): ThemeModeController {
  const storageKey = options.storageKey ?? "gaia:theme-mode";
  const fallbackPref = normalizeThemePref(options.defaultMode, "light");
  const lightPreset = options.lightPreset ?? "habitats-light";
  const darkPreset = options.darkPreset ?? "thefocus-dark-amber";
  const labels: Record<ThemeModePref, string> = {
    ...DEFAULT_THEME_LABELS,
    ...options.labels,
  };

  let pref: ThemeModePref = fallbackPref;
  try {
    const saved = globalThis.localStorage?.getItem(storageKey);
    if (saved) pref = normalizeThemePref(saved, fallbackPref);
  } catch {
    // ignore storage errors in restricted contexts
  }

  let currentDark = false;

  const computeIsDark = (p: ThemeModePref): boolean => {
    if (p === "dark") return true;
    if (p === "light") return false;
    try {
      return Boolean(globalThis.window?.matchMedia?.("(prefers-color-scheme: dark)").matches);
    } catch {
      return false;
    }
  };

  const apply = (nextRaw: ThemeModePref): ThemeModeState => {
    pref = normalizeThemePref(nextRaw, fallbackPref);
    try {
      globalThis.localStorage?.setItem(storageKey, pref);
    } catch {
      // ignore storage errors
    }
    currentDark = computeIsDark(pref);
    const doc = globalThis.document;
    if (doc?.documentElement) {
      doc.documentElement.dataset.themePref = pref;
      doc.documentElement.dataset.themeMode = currentDark ? "dark" : "light";
      doc.documentElement.dataset.theme = currentDark ? darkPreset : lightPreset;
      doc.documentElement.dataset.homeTheme = currentDark ? "clean-dark" : "clean-light";
    }
    if (options.applyPreset !== false && doc) {
      applyThemeToDocument(currentDark ? darkPreset : lightPreset, undefined, doc);
    }
    const state: ThemeModeState = {
      pref,
      isDark: currentDark,
      label: labels[pref],
    };
    options.onChange?.(state);
    return state;
  };

  let mq: MediaQueryList | undefined;
  const onMediaChange = () => {
    if (pref === "system") apply("system");
  };
  try {
    mq = globalThis.window?.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", onMediaChange);
  } catch {
    mq = undefined;
  }

  apply(pref);

  return {
    getPref: () => pref,
    isDark: () => currentDark,
    label: () => labels[pref],
    apply,
    cycle: () => {
      const idx = THEME_ORDER.indexOf(pref);
      const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length]!;
      return apply(next);
    },
    dispose: () => {
      try {
        mq?.removeEventListener?.("change", onMediaChange);
      } catch {
        // ignore cleanup errors
      }
    },
  };
}

export interface SplitResizerOptions {
  handle: HTMLElement;
  side: "left" | "right";
  getWidth: () => number;
  setWidth: (px: number) => void;
  defaultWidth?: number;
  clampWidth?: (proposedPx: number) => number;
  minWidth?: number;
  maxWidth?: number;
  minCenter?: number;
  container?: HTMLElement | null;
  draggingClass?: string;
  resizingContainerClass?: string;
  onResizeEnd?: (px: number) => void;
}

/**
 * Attach pointer-drag, double-click reset, and Left/Right keyboard resizing to
 * a vertical rail splitter handle. Returns a disposer function.
 */
export function createSplitResizer(options: SplitResizerOptions): () => void {
  const {
    handle,
    side,
    getWidth,
    setWidth,
    defaultWidth,
    minWidth = 180,
    maxWidth = 640,
    container,
    draggingClass = "is-dragging",
    resizingContainerClass = "is-resizing",
    onResizeEnd,
  } = options;

  const clamp =
    options.clampWidth ??
    ((proposed: number) => Math.round(Math.max(minWidth, Math.min(maxWidth, proposed))));

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = getWidth();
    container?.classList.add(resizingContainerClass);
    handle.classList.add(draggingClass);
    try {
      handle.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore pointer capture failure
    }

    const onMove = (ev: PointerEvent) => {
      const delta = side === "left" ? ev.clientX - startX : startX - ev.clientX;
      setWidth(clamp(startW + delta));
    };
    const onUp = (ev: PointerEvent) => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      container?.classList.remove(resizingContainerClass);
      handle.classList.remove(draggingClass);
      try {
        handle.releasePointerCapture?.(ev.pointerId);
      } catch {
        // ignore pointer capture release failure
      }
      onResizeEnd?.(getWidth());
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  const onDblClick = () => {
    if (defaultWidth === undefined) return;
    const next = clamp(defaultWidth);
    setWidth(next);
    onResizeEnd?.(next);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 48 : 20;
    const dir = e.key === "ArrowRight" ? 1 : -1;
    const delta = side === "left" ? dir * step : -dir * step;
    const next = clamp(getWidth() + delta);
    setWidth(next);
    onResizeEnd?.(next);
  };

  handle.addEventListener("pointerdown", onPointerDown);
  handle.addEventListener("dblclick", onDblClick);
  handle.addEventListener("keydown", onKeyDown);

  return () => {
    handle.removeEventListener("pointerdown", onPointerDown);
    handle.removeEventListener("dblclick", onDblClick);
    handle.removeEventListener("keydown", onKeyDown);
  };
}
