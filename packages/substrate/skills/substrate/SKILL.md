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

---

## Mandatory Authoring Rules

1. **Plain browser ESM only — zero bare imports**:
   - Import Substrate helpers from `"../substrate/index.js"` (relative to `./components/` or `./custom/`).
   - **NEVER** import bare specifiers (`"@umwelten/substrate"`, `"react"`, `"lit"`, etc.). Only `./`, `../`, `/`, `http://`, `https://`, or `data:` specifiers are valid.
2. **Default export a `ComponentSpec`**:
   - `export default { name, inject, apply(ctx, view, config = {}) { ... return () => cleanup(); } }`
   - Always return a LIFO cleanup function removing DOM nodes, listeners, intervals, and observers.
3. **Never put `serviceKey("shell:workbench")` in `inject[]`**:
   - Always put `serviceKey("shell:region")` and `serviceKey("shell:base")` in `inject`.
   - Solo pages (`/shell/solo/<id>/`) and bare-grid fallback do **not** provide `shell:workbench`. Putting it in `inject[]` prevents your panel from ever mounting there (and `create_component` will reject it).
   - Instead, read it optionally with `ctx.get(workbenchKey)` in event handlers, or attach mount-time workbench integrations reactively via:
     ```js
     ctx.declare({
       inject: [workbenchKey],
       activate(subView) {
         const wb = subView.get(workbenchKey);
         // registerAction / registerLauncherItem / etc., returning disposer
       },
     });
     ```
4. **Safe DOM & Markdown**:
   - Never assign untrusted LLM/tool/user text to `innerHTML`. Use `textContent` or `import { renderMarkdown } from "../substrate/markdown.js";`.
5. **Use CSS theme tokens, not hard-coded colors**:
   - Style with `var(--bg)`, `var(--surface)`, `var(--border)`, `var(--ink)`, `var(--ink-2)`, `var(--ink-3)`, `var(--action)`, `var(--on-action)`, `var(--accent)`, `var(--font-sans)`, `var(--font-mono)` so host themes and `design.md` apply automatically.

---

## Copy-Pasteable Starter Panel

```js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:my-panel",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const el = document.createElement("section");
    el.className = "shell-card";
    el.dataset.component = "custom:my-panel";
    el.dataset.title = config?.title || "My Panel";
    el.dataset.zone = "center"; // "left" | "center" | "right" | "topbar"
    // Optional metadata:
    // el.dataset.side = "right";          // "left" | "right" when data-zone="topbar"
    // el.dataset.group = "tools";         // Grouping in navigation / + launcher
    // el.dataset.fill = "true";           // Fill slot without card padding
    // el.dataset.workbenchIgnore = "true"; // Opt portals/overlays out of layout adoption

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = el.dataset.title;
    const badge = document.createElement("span");
    badge.className = "tag live";
    badge.textContent = "live";
    head.append(h2, badge);

    const body = document.createElement("p");
    body.className = "note";
    body.textContent = `Mounted at ${base.pathname}`;

    el.append(head, body);
    region.append(el);

    return () => el.remove();
  },
};
```

---

## Services & Calling Back into Your Habitat

Always build host URLs relative to `base` (`new URL("../api/...", base)`) so your panel works identically whether accessed at `/shell/`, `/agents/<id>/shell/`, or `https://<id>.<domain>/shell/`.

| Service Key | Put in `inject[]`? | Purpose |
|---|---|---|
| `shell:region` | **Yes** | `<main id="region">` container where panels append their root `<section class="shell-card">` |
| `shell:base` | **Yes** | Base `URL` for deriving `../api/...`, `ws(s)://.../api/terminal`, `./theme.json` |
| `shell:workbench` | **NEVER** | Optional layout API (`ctx.get` / `ctx.declare`): `activate`, `openRightTab`, `movePanel`, `toggleSplit`, `toggleRail`, `maximize`, `toggleMaximize`, `registerAction`, `registerLauncherItem`, `openSubView`, `openPopover`, `closePopover`, `registerPanel`, `getState` |
| `shell:tools` | Optional | Brokered authenticated MCP `tools/call` proxy (`await view.get(toolsKey).call(name, args)`) |
| `shell:conversation` | Optional | Live conversation stream / posting into the agent thread |

### Cross-Panel Events
- Dispatch or listen on `window` for `shell:select` (`detail: { source, title, item }`) and `shell:form-submit` (`detail: { source, values }`).
- For typed state shared between two custom panels, call `ctx.provide(myKey, store)` so HMR reloads cleanly drain and re-activate dependents.

---

## Custom Full-Page Layouts & Brand Themes

- **Custom layout override (ADR 0034)**: Naming a component `layout` (`create_component` with `name: "layout"`, producing `custom:layout`) **automatically disables** `workbench-layout` on the next manifest poll so you can own the entire page layout while preserving all existing panels.
- **Brand theming (`design.md`)**: Writing a `design.md` file in your workspace root automatically compiles into `/shell/theme.css` and `/shell/theme.json` across both the main shell and solo pages.
- **Custom non-Substrate servers**: If the user explicitly asks for a custom web server in another language or framework (Python, Go, static HTML, etc.), bind it to `127.0.0.1:$HABITAT_PUBLIC_PORT` (check `$HABITAT_PUBLIC_URL` and `$HABITAT_PUBLIC_PORT` via `habitat_whoami` or env). Your Habitat's `/` route automatically proxies to `$HABITAT_PUBLIC_PORT` while keeping `/shell/`, `/api/*`, `/mcp`, and `/a2a` intact.

---

## Reference Files (Read with `skill_read`)

- `references/cookbook.md` — Patterns for topbar actions, anchored popovers, interactive data/forms, calling Habitat APIs, and cross-panel services.
- `references/layouts-and-theming.md` — Full 5-slot workbench API, ADR 0034 custom layout invariants, `design.md` syntax, CSS tokens, and built-in utility classes.
