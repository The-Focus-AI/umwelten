# Layouts, `shell:workbench` API, `design.md` & CSS Tokens

## 1. Progressive-Disclosure 5-Slot Workbench (`workbench-layout`)

1. `center`: Primary stage (`data-zone="center"`). Tab bar auto-hides until >1 center panel is mounted.
2. `left`: Collapsible navigation & context rail (`data-zone="left"`). Starts collapsed by default.
3. `right`: Collapsible tabbed/split tools pane (`data-zone="right"`). Starts collapsed by default.
4. `topbar`: Compact header bar (`data-zone="topbar"`, `data-side="left" | "right"`, or `wb.registerAction(...)`).
5. Transient `popover` & sub-views: `wb.openPopover(...)` / `wb.openSubView(id, { mode: "right" | "fullscreen" | "popover" })`.

### `shell:workbench` Optional API
Read via `ctx.get(serviceKey("shell:workbench"))` or `ctx.declare({ inject: [workbenchKey], activate })`:
- `wb.activate(zone, id)` — Focus panel `id` in `"left" | "center" | "right"`, uncollapsing if needed.
- `wb.openRightTab(id)` — Uncollapse right pane and activate tab `id`.
- `wb.movePanel(id, zone)` — Move a mounted panel between zones.
- `wb.toggleSplit(mode?)` — Cycle or set `"none" | "vertical" | "horizontal"`.
- `wb.toggleRail(side, force?)` — Collapse/expand `"left"` or `"right"`.
- `wb.maximize(zone)` / `wb.toggleMaximize(zone)` — Expand `"center"` or `"right"` (`null` restores).
- `wb.registerAction({ id, label, icon?, side?, tooltip?, active?, badge?, onClick })` — Returns `() => void`.
- `wb.registerLauncherItem({ id, label, group?, description?, onSelect })` — Returns `() => void`.
- `wb.openSubView(id, opts?)` — Open drill-down or floating sub-view.
- `wb.openPopover({ id?, anchor?, title?, content, width?, onClose? })` — Returns `() => void`.
- `wb.closePopover()` — Close open popover.
- `wb.registerPanel({ id, title?, zone?, group?, order?, element, closeable?, onActivate? })` — Returns `() => void`.
- `wb.getState()` — Inspect current widths, collapsed flags, active tabs, split mode, and panels.

## 2. Custom Layout Override (`custom:layout`, ADR 0034)

Creating a component named `layout` (`components/layout.js` -> `custom:layout`) automatically disables `workbench-layout` on the next manifest poll without editing any panels. A custom layout MUST uphold 4 invariants:

1. **Solo-page `header.topbar` guard**:
   ```js
   if (!document.querySelector("header.topbar") && !config?.forceMount) {
     return () => {};
   }
   ```
2. **`MutationObserver` adopt + removal**: Adopt existing `shell:region` children on mount and watch `shell:region` (`{ childList: true }`) for arrivals, ignoring `STYLE`, `SCRIPT`, `LINK`, `TEMPLATE`, `DIALOG`, and `[data-workbench-ignore="true"]`. Also watch zone containers to unregister removed panels.
3. **Zero DOM re-parenting**: Keep adopted panels in permanent zone containers and hide inactive panels via CSS (`data-wb-slot="hidden"` / `display: none !important`) so terminals, iframes, and scroll offsets stay alive.
4. **LIFO disposal + `shell:workbench` provision**: Call `ctx.provide(serviceKey("shell:workbench"), api)` while active, and in the returned cleanup function disconnect observers/listeners, remove layout chrome, clean slot attributes, and append adopted panels back into `shell:region`.

## 3. CSS Tokens & Utility Classes (`theme.css`)

Always style with tokens so `design.md` and host presets apply seamlessly:
- **Surfaces & borders**: `--bg`, `--bg-subtle`, `--surface`, `--border`, `--border-strong`
- **Ink**: `--ink`, `--ink-2`, `--ink-3`, `--ink-4`, `--ink-5`
- **Action & brand**: `--action`, `--action-hover`, `--on-action`, `--accent`
- **Semantic status**: `--live` / `--live-bg` / `--live-border`, `--warn` / `--warn-bg` / `--warn-border`, `--info` / `--info-bg` / `--info-border`, `--danger` / `--danger-bg` / `--danger-border`
- **Typography & shape**: `--font-sans`, `--font-mono`, `--font-display`, `--r-sm`, `--r-md`, `--r-lg`, `--r-xl`, `--border-w`, `--card-pad`, `--gutter`

**Built-in utility classes**: `.shell-card`, `.umw-panel-head`, `.umw-panel-actions`, `.btn` (`.primary`, `.secondary`, `.ghost`, `.danger`, `.sm`), `.input`, `.tag` (`.live`, `.warn`, `.info`, `.danger`, `.dark`, `.live-dot`), `.note`, `.mono`, `.umw-kv-grid`, `.umw-kv-json`, `.umw-empty-state`, `.umw-error-banner`, `.umw-progress`, `.umw-pill-row`, `.umw-toast`.

## 4. Workspace `design.md` Theming

Place a `design.md` file in your workspace root to customize brand colors, fonts, borders, and corner radius. Supported blocks:
- YAML frontmatter (`name`, `mode: "light" | "dark"`, `colors`, `typography`, `rounded`, `spacing`)
- Fenced `:root { --bg: ...; --surface: ...; --action: ...; }` CSS block
- Prose cues (`"Square corners"`, `"Borders are 2px"`, `"No drop shadows"`)
