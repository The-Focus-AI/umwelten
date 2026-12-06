# The Shell serving contract

The Shell is host-agnostic: it binds to this contract and to nothing else.
Any host that serves these paths under one base URL — a habitat container,
Gaia, Mycel's client surface, a bare test server — hosts the same shell
unchanged. All paths are relative to the base (e.g. `/shell/` on a habitat).

| Path | What it serves |
| --- | --- |
| `./` | `index.html` — the shell page |
| `./shell.js` | the shell boot script (plain ESM) |
| `./theme.css` | shared Habitats v0.2 theme (tokens + base classes, with optional host theme / `design.md` override compiled onto `:root`). Source: habitats `design.md`; port lives in `DESIGN.md` beside this file |
| `./theme.json` | JSON view of the resolved host theme, `custom` flag, available `presets`, and `densities` |
| `./llms.txt` | dynamic Markdown authoring contract (`buildShellLlmsTxt`) reflecting the live active layout, active theme, enabled built-in/custom components, and the panel/layout invariants |
| `./fonts/*` | self-hosted Geist / Geist Mono (OFL) plus `OFL.txt` |
| `./vendor/*` | self-hosted vendored browser assets (xterm.js + `xterm.css` + `LICENSE-xterm.txt`) |
| `./substrate/*.js` | the `@umwelten/substrate` runtime as browser ESM (e.g. `./substrate/index.js`; internal relative imports resolve within this prefix) |
| `./manifest.json` | `{ "entries": [ { "id", "url", "config"?, "disabled"? } ] }` — the loader entries to realize; `url` is resolved against the base |
| `./components/*.js` | component modules: plain ESM whose default export is a `ComponentSpec` |
| `./custom/*.js` | host-authored component modules (`custom:<name>`) scanned from `customComponentsDir` |
| `./solo/<id>/` | a page mounting exactly component `<id>` plus the manifest's `provides` entries — the mountable projection behind a `ui://shell/<id>` MCP resource, and what a peer's foreign-mount host iframes |

The host decides what the manifest lists (built-ins, work-dir components,
anything). The shell boots, imports the substrate, fetches the manifest, and
applies it with the Loader — activation, teardown, and hot replacement are
the substrate's semantics, not the host's.

## Services the shell provides

Components reach the page through Services, never through globals:

| Key | Value |
| --- | --- |
| `shell:region` | the `HTMLElement` components render into (append your element; return the inverse that removes it) |
| `shell:base` | the shell's base `URL`, for resolving host endpoints |
| `shell:workbench` | **optional** layout service provided by the active layout component. **Never put `serviceKey("shell:workbench")` in `inject`** — solo pages (`/shell/solo/<id>/`) and the bare-grid fallback do not provide it. Read it optionally inside `apply(ctx, view)` via `ctx.get(serviceKey("shell:workbench"))`. |

Service keys are matched by id string, so a component simply calls
`serviceKey("shell:region")` against the same substrate module the shell
imported.

## Panel `data-*` attributes & 5-slot progressive chrome

Panels append a root element (usually `el.className = "shell-card"`) to `shell:region` and declare placement hints via `dataset`:

- `data-component`: Stable panel id (e.g. `"custom:my-panel"`).
- `data-title`: Tab / navigation label.
- `data-zone`: `"left" | "center" | "right" | "topbar"`.
- `data-side`: `"left" | "right"` when `data-zone="topbar"`.
- `data-group`: Optional group label for navigation/launchers.
- `data-fill="true"`: Stretch panel to fill the slot.
- `data-workbench-ignore="true"`: Opt an element out of layout adoption.

`workbench-layout` arranges panels into a quiet-by-default 5-slot progressive chrome:
1. `center` — primary stage (tabs appear only when >1 panel is mounted).
2. `left` — collapsible navigation & context rail.
3. `right` — collapsible tabbed/split tools & inspector pane.
4. `topbar` — compact header bar (`data-zone="topbar"`, `data-side`, plus `registerAction`).
5. Transient `popover` / sub-views — on-demand overlays (`openPopover` / `closePopover`) and drill-down views (`openSubView`).

All slots preserve DOM identity across tab switches via `data-wb-slot="hidden"` (`display: none`) rather than re-parenting nodes, so iframes, WebSockets, and scroll positions survive.

## Layouts & ADR 0034 (`custom:layout`)

Three built-in swappable layouts implement the same panel and `shell:workbench` contract:
- `workbench-layout` — 3-rail IDE workbench.
- `bottom-dock-layout` — full-width main stage + collapsible bottom dock drawer.
- `focus-layout` — single-stage centered reader with a top pill switcher.

Per **ADR 0034**, creating `layout.js` in the host's custom components directory (manifest id `custom:layout`) **automatically disables** the stock `workbench-layout` entry without modifying any panel component. Custom layouts must preserve the 4 layout invariants: the `header.topbar` solo-page guard, `MutationObserver` adoption + removal detection, zero-reparenting CSS slot visibility, and LIFO disposal back to `shell:region` + providing `shell:workbench`.

## Rules

- **No build step in the loading path.** Component modules are served as
  plain ESM. A host may transpile *its own* sources on the way out (the
  habitat transpiles the substrate's TypeScript), but nothing a component
  author writes requires a bundler. `theme.css` and the Geist files under
  `./fonts/` are static assets — no bundler, no Google Fonts.
- **Auth follows the host's static-asset posture.** The shell and its
  assets are as open as the host's UI; anything a component *calls* is
  authenticated by the host's normal endpoint rules.
