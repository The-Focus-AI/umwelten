---
name: substrate
description: Build live, zero-build browser ES module UI panels, layouts, themes, and interactive frontends for Umwelten Shell and Habitat agents using @umwelten/substrate. Consult this skill whenever asked to build, customize, or design a frontend or UI.
---

# Substrate — Zero-Build Frontend & UI Authoring Skill

When you are asked to build a UI, dashboard, tool interface, or frontend for a Habitat agent, **use `@umwelten/substrate` by default** — do **not** spin up a separate React/Vite/Next.js frontend+backend build pipeline unless the user explicitly asks for a different runtime.

Your Habitat already has a live shell and frontend access point:
- Your default web frontend is served at `/shell/` (and `/` redirects to `/shell/` unless a custom server is listening on `$HABITAT_PUBLIC_PORT`).
- Custom UI panels are plain browser ES modules written to `components/*.js` via `create_component` (or edited in the workspace). They are served as `./custom/<name>.js` (manifest id `custom:<name>`) and hot-reloaded every 2 seconds with **zero build step**.
- Read `GET /shell/llms.txt` (or call `list_components`) to see your active layout, theme, and mounted components at runtime.
- Preview every built-in building block, theme preset, density, and config schema live in the **Substrate Gallery**:
  - Repo: `pnpm run substrate:gallery` (smoke check: `pnpm run substrate:gallery -- --smoke`)
  - CLI: `umwelten substrate gallery`

---

## Compose Built-In Components First (25 Available)

Before writing a custom panel from scratch, compose from the **25 built-in `@umwelten/substrate` components** via `builtInComponents` in `serveAgent()` / `createShellHandler()`:

| Category | Built-In IDs |
|---|---|
| **Layouts (3)** | `workbench-layout`, `bottom-dock-layout`, `focus-layout` |
| **Conversation & Agent (9)** | `thread-rail`, `chat`, `transcript-view`, `classifier-beats`, `approval-gate`, `beats`, `traces`, `terminal`, `workspace` |
| **Data & Visualization (9)** | `kpi-strip`, `chart-panel`, `data-table`, `detail-inspector`, `checklist-panel`, `diff-viewer`, `activity-log`, `form-panel`, `markdown-doc` |
| **Chrome & Utilities (4)** | `command-palette`, `theme-switcher`, `connections`, `fleet-connections` |

Read `references/components.md` for each built-in's zone, `config` shape, and emitted/consumed events.

---

## Mandatory Authoring Rules

1. **Plain browser ESM only — zero bare imports**:
   - Import Substrate helpers from `"../substrate/index.js"`, `"../substrate/ui.js"`, and `"../substrate/markdown.js"`.
   - **NEVER** import bare specifiers (`"@umwelten/substrate"`, `"react"`, `"lit"`, etc.). Only `./`, `../`, `/`, `http://`, `https://`, or `data:` specifiers are valid.
2. **Default export a `ComponentSpec`**:
   - `export default { name, inject, apply(ctx, view, config = {}) { ... return () => cleanup(); } }`
   - Always return a LIFO cleanup function removing DOM nodes, listeners, intervals, and observers.
3. **Never put `serviceKey("shell:workbench")` in `inject[]`**:
   - Always put `serviceKey("shell:region")` and `serviceKey("shell:base")` in `inject`.
   - Solo pages (`/shell/solo/<id>/`) and bare-grid fallback do **not** provide `shell:workbench`. Putting it in `inject[]` prevents your panel from ever mounting there (and `create_component` will reject it).
   - Instead, read it optionally with `ctx.get(workbenchKey)` in event handlers, or attach mount-time workbench integrations reactively via `ctx.declare({ inject: [workbenchKey], activate(subView) { ... } })`.
4. **Safe DOM, SVG & Markdown (no raw `innerHTML`)**:
   - Use `el`, `svgEl`, `createPanelHead`, `createEmptyState`, and `createErrorBanner` from `"../substrate/ui.js"`, and `renderMarkdown` from `"../substrate/markdown.js"`.
   - Never assign untrusted LLM/tool/user text to `innerHTML`.
5. **Follow the Habitats / `design.md` Design Language**:
   - Use CSS custom properties (`--bg`, `--bg-subtle`, `--surface`, `--border`, `--border-strong`, `--ink`, `--ink-2`, `--ink-3`, `--action`, `--on-action`, `--accent`, `--live`, `--warn`, `--info`, `--danger`, `--font-sans`, `--font-mono`) and utility classes (`.shell-card`, `.umw-panel-head`, `.btn`, `.input`, `.tag`, `.note`, `.mono`, `.umw-kv-grid`, `.umw-empty-state`, `.umw-error-banner`, `.umw-progress`, `.umw-pill-row`) instead of hard-coded hex colors.

---

## Copy-Pasteable Starter Panel

```js
import { serviceKey } from "../substrate/index.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createPanelHead,
  el,
  emitShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:my-panel",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = el(
      "section",
      {
        className: "shell-card",
        style: "display:flex;flex-direction:column;gap:10px;",
        dataset: {
          component: "custom:my-panel",
          title: config?.title || "My Panel",
          zone: config?.zone || "right", // "left" | "center" | "right" | "topbar"
        },
      },
      [
        createPanelHead({
          title: config?.title || "My Panel",
          badge: { text: "live", tone: "live" },
          actions: [
            el("button", {
              className: "btn secondary sm",
              text: "Notify",
              attrs: { type: "button" },
              on: {
                click: () =>
                  emitShellEvent(SHELL_EVENTS.NOTIFY, {
                    title: "My Panel",
                    message: `Action from ${base.pathname}`,
                    tone: "info",
                  }),
              },
            }),
          ],
        }),
        createEmptyState({
          title: "Ready",
          description: `Mounted cleanly against ${base.pathname}`,
        }),
      ],
    );
    region.append(card);

    return () => card.remove();
  },
};
```

---

## Services & Cross-Panel Event Bus

Always build host URLs relative to `base` (`new URL("../api/...", base)`) so your panel works identically whether accessed at `/shell/`, `/agents/<id>/shell/`, or `https://<id>.<domain>/shell/`.

| Service Key | Put in `inject[]`? | Purpose |
|---|---|---|
| `shell:region` | **Yes** | `<main id="region">` container where panels append `<section class="shell-card">` |
| `shell:base` | **Yes** | Base `URL` for deriving `../api/...`, `ws(s)://.../api/terminal`, `./theme.json` |
| `shell:workbench` | **NEVER** | Optional layout API (`ctx.get` / `ctx.declare`): `activate`, `openRightTab`, `movePanel`, `toggleSplit`, `toggleRail`, `maximize`, `registerAction`, `registerLauncherItem`, `openSubView`, `openPopover`, `closePopover`, `registerPanel`, `getState` |
| `shell:tools` | Optional | Brokered authenticated MCP `tools/call` proxy |
| `shell:conversation` | Optional | Live conversation stream / posting into the agent thread |

Use `emitShellEvent` / `onShellEvent` + `SHELL_EVENTS` from `"../substrate/ui.js"`:
- `shell:select` (`{ source, title, item }`) — emitted by `data-table`, `thread-rail`, `checklist-panel`, `diff-viewer`; consumed by `detail-inspector`
- `shell:session-select` (`{ source, kind, id, title, item }`) — emitted by `thread-rail`; consumed by `transcript-view`
- `shell:beat-select` (`{ source, beatIndex, beat }`) — bidirectional sync between `transcript-view` and `classifier-beats`
- `shell:thread-refresh` (`{ source, conversationId? }`) — syncs `thread-rail` & `classifier-beats` after new-thread recovery
- `shell:approval-decision` (`{ source, id, decision, note, item }`) — emitted by `approval-gate`
- `shell:notify` (`{ title, message?, tone?, durationMs? }`) — shows toast in `command-palette`
- `shell:form-submit` (`{ source, values }`) — emitted by `form-panel`; consumed by `activity-log`

---

## Reference Files (Read with `skill_read`)

- `references/components.md` — Complete catalog of all 25 built-in components (`zone`, `config`, and event contracts).
- `references/cookbook.md` — Copy-pasteable patterns for `../substrate/ui.js`, topbar actions, popovers, forms, APIs, and toasts.
- `references/layouts-and-theming.md` — 5-slot workbench API, ADR 0034 custom layouts, `design.md`, and CSS tokens.
