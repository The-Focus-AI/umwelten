import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SHELL_CHROME_THEME_CSS,
  createThemeModeController,
  sortThreadsMostRecent,
  timeAgo,
} from "./chrome.js";

describe("substrate/chrome", () => {
  const originalDoc = globalThis.document;
  const originalStorage = globalThis.localStorage;
  const originalWindow = globalThis.window;

  afterEach(() => {
    vi.useRealTimers();
    if (originalDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", { value: originalDoc, configurable: true });
    if (originalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else Object.defineProperty(globalThis, "localStorage", { value: originalStorage, configurable: true });
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
  });

  it("exposes canonical light and dark tokens in SHELL_CHROME_THEME_CSS", () => {
    expect(SHELL_CHROME_THEME_CSS).toContain("clean-light");
    expect(SHELL_CHROME_THEME_CSS).toContain("--bg: #FFFFFF");
    expect(SHELL_CHROME_THEME_CSS).toContain("clean-dark");
    expect(SHELL_CHROME_THEME_CSS).toContain("--bg: #0e1014");
    expect(SHELL_CHROME_THEME_CSS).toContain("--accent: #f2b33d");
  });

  it("formats relative durations with timeAgo", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
    expect(timeAgo("")).toBe("");
    expect(timeAgo(null)).toBe("");
    expect(timeAgo("2026-12-18T11:59:30Z")).toBe("just now");
    expect(timeAgo("2026-12-18T11:55:00Z")).toBe("5m ago");
    expect(timeAgo("2026-12-18T09:00:00Z")).toBe("3h ago");
    expect(timeAgo("2026-12-15T12:00:00Z")).toBe("3d ago");
  });

  it("sorts busy threads first, then most recently updated, then descending id", () => {
    const ordered = sortThreadsMostRecent([
      { id: 1, updatedAt: "2026-12-18T10:00:00Z", busy: false },
      { id: 2, updatedAt: "2026-12-18T11:00:00Z", busy: false },
      { id: 3, updatedAt: "2026-12-18T08:00:00Z", busy: true },
      { id: 4, updatedAt: "2026-12-18T11:00:00Z", busy: false },
    ]);
    expect(ordered.map((t) => t.id)).toEqual([3, 4, 2, 1]);
  });

  it("syncs document datasets and localStorage in createThemeModeController", () => {
    const store = new Map<string, string>();
    const dataset: Record<string, string> = {};
    const mockStyle = { id: "", textContent: "" };
    const head = { append: vi.fn() };
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
      },
      configurable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: {
        documentElement: { dataset },
        head,
        getElementById: () => mockStyle,
        createElement: () => mockStyle,
      },
      configurable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: {
        matchMedia: () => ({
          matches: true,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        }),
      },
      configurable: true,
    });

    const states: string[] = [];
    const ctrl = createThemeModeController({
      storageKey: "test:theme",
      onChange: (s) => states.push(`${s.pref}:${s.isDark}`),
    });

    expect(ctrl.getPref()).toBe("light");
    expect(ctrl.isDark()).toBe(false);
    expect(dataset.theme).toBe("habitats-light");
    expect(dataset.homeTheme).toBe("clean-light");
    expect(dataset.themeMode).toBe("light");

    ctrl.cycle(); // light -> dark
    expect(ctrl.getPref()).toBe("dark");
    expect(ctrl.isDark()).toBe(true);
    expect(dataset.theme).toBe("thefocus-dark-amber");
    expect(dataset.homeTheme).toBe("clean-dark");
    expect(store.get("test:theme")).toBe("dark");

    ctrl.cycle(); // dark -> system (matches: true -> dark)
    expect(ctrl.getPref()).toBe("system");
    expect(ctrl.isDark()).toBe(true);
    expect(states).toEqual(["light:false", "dark:true", "system:true"]);

    ctrl.dispose();
  });
});
