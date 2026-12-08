# Umwelten Shell — Architecture, Layouts & Component Guide

> **A progressive-disclosure, zero-build UI workspace system built on [`@umwelten/substrate`](../README.md).**
> Every panel is a plain browser ES module with zero bundlers and zero layout lock-in. Layouts are swappable components that organize panels into clean, quiet-by-default chrome without ever unmounting live state.

**Companion docs:** [Component Cookbook (`COOKBOOK.md`)](./COOKBOOK.md) · [Theming & CSS Reference (`DESIGN.md`)](./DESIGN.md) · [HTTP Serving Contract (`SERVING-CONTRACT.md`)](./SERVING-CONTRACT.md) · [Substrate Runtime Overview (`../README.md`)](../README.md)

---

## 1. Why Substrate & Umwelten Shell Work This Way

Most agent UIs run into three walls:

1. **Agents struggle with build pipelines**: Writing TypeScript/React + Vite/Webpack just to add a small inspector panel or status widget breaks fast live iteration.
2. **Panels get tightly coupled to one layout**: Once a chat view or file browser assumes a 3-column shell, you can't preview it standalone inside an MCP `ui://` iframe, embed it cleanly in another host, or switch to a focused view without rewriting components.
3. **Switching tabs kills live state**: If switching a right-pane tab unmounts DOM nodes, interactive terminals drop their WebSocket PTY sessions, embedded iframes reload, and scroll offsets disappear.

Umwelten Shell avoids all three through a clean split between **Runtime**, **Panels**, and **Layouts**:

```mermaid
flowchart TD
  Host["Host Server (serveAgent / createShellHandler)"] -->|"GET /shell/*"| Assets["Static & Dynamic Shell Surface (index.html, shell.js, theme.css, theme.json, llms.txt)"]
  Host -->|"GET /shell/manifest.json"| Manifest["Component Manifest (built-ins + custom/*.js)"]
  Manifest -->|"polled every 2s"| Loader["Browser Loader (transactional HMR)"]
  Loader -->|"mounts with Context + Services"| Layout["Active Layout Component (workbench / bottom-dock / focus / custom:layout)"]
  Loader -->|"mounts into shell:region"| Panels["Independent Panels (chat, terminal, custom:*, ...)"]
  Panels -->|"append section.shell-card"| Region["main#region"]
  Layout -->|"MutationObserver adopts & slots via CSS"| Region
  Host -->|"GET /shell/solo/:id/"| Solo["Solo Projection (ui://shell/:id MCP iframe)"]
```

- **Zero build step, zero runtime dependencies**: Component modules are plain browser ES modules importing `serviceKey` from `"../substrate/index.js"`.
- **Transactional hot module replacement (HMR)**: [`shell.js`](./shell.js) polls `manifest.json` every 2 seconds. When a custom file changes or is added in `customDir`, `Loader.reload(id)` imports the new module **before** disposing the old fiber—if an edit throws on load, the previous working UI keeps running and the error is recorded cleanly.
- **Reversible effects (LIFO cleanup)**: Every component returns a teardown inverse (`return () => ...`). Disposing a panel, layout, or sub-tree cleanly unwinds listeners, timers, services, and DOM nodes automatically.

---

## 2. The Progressive-Disclosure 5-Slot Chrome (`workbench-layout`)

By default, [`workbench-layout.js`](./components/workbench-layout.js) opens **quietly**: only `center` owns the viewport while `left` navigation and the `right` inspector/tools pane stay collapsed until you open them or an action activates a tab. Chrome controls stay out of the way until components register into them.

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ [◧] [left actions...]   Shell / agent-id       [right actions...] [◨]      │ 4. topbar
├──────────┬──────────────────────────────────────────┬──────────────────────┤
│ Views    │ [Chat] [Notes]                       [⤢] │ [Files][Term] [Split][+][⤢][›] │
│  • Chat  │                                          │                      │
│  • Notes │                                          │  Right Pane          │
│          │   Center Stage                           │  (tabs + vertical /  │
│ Panels   │   (auto-hides tab bar when <= 1 view;    │   horizontal split)  │
│  • Files │    hover-reveal corner [⤢] button)       │                      │
│  • Term  │                                          │   ┌──────────────┐   │
│          │                                          │   │ + Sub-Launcher│   │
│ [Left    │                                          │   │   Panels     │   │
│  Cards]  │                                          │   │   Tools      │   │
│          │                                          │   └──────────────┘   │
│  1. left │                 2. center                │       3. right       │
└──────────┴──────────────────────────────────────────┴──────────────────────┘
                         + 5. Transient popovers / drill-down sub-views
```

### The 5 Slots

1. **`center` (Main Stage)** — Hosts primary views (`chat`, `kpi-strip`, `data-table`, `markdown-doc`). Its tab bar stays hidden (`hidden`) while only 1 center panel exists, and shows a subtle hover-revealed expand button (`.umw-wb-center-expand-float`) to toggle fullscreen without clutter.
2. **`left` (Navigation & Context Rail)** — Starts collapsed (`leftCollapsed: true`). Lists navigation buttons grouped by `"Views"` (center panels) and `"Panels"` (right panels), plus any custom cards placed in `zone: "left"` (like `fleet-connections`).
3. **`right` (Tabbed & Split Tools Pane)** — Starts collapsed (`rightCollapsed: true`). Automatically opens when `wb.openRightTab(id)` or `wb.activate("right", id)` runs (e.g., clicking a row in `data-table` with `detail-inspector`'s `autoOpen: true`). Includes **Single / Vertical Split (`|`) / Horizontal Split (`—`)**, secondary pane selector, **Maximize (`⤢`)**, and the **`+` Sub-Launcher** dropdown grouped by `data-group`.
4. **`topbar` (Extensible Header Slot)** — Compact SVG sidebar toggle icons (`data-wb-toggle="left"|"right"`) plus two auto-hiding action groups (`.umw-wb-topbar-left`, `.umw-wb-topbar-right`) populated by `wb.registerAction(...)` or declarative elements with `data-zone="topbar"` and `data-side="left"|"right"`.
5. **Transient `popover` & Sub-Views** — Lightweight anchored dialogs (`wb.openPopover(...)`) and temporary panel projections (`wb.openSubView(id, { mode: "right" | "fullscreen" | "popover" })`) that let actions in chat, cards, or the topbar reveal focused tools without claiming permanent screen real estate.

### Manifest Configuration & Persistence

You can configure `workbench-layout` via its entry `config` object in `manifest.json` (or `createShellHandler` / `serveAgent`):

| Key | Type | Default | Description |
|---|---|---|---|
| `defaultLeftCollapsed` | `boolean` | `true` | Initial left-rail collapsed state before any saved user preference |
| `defaultRightCollapsed` | `boolean` | `true` | Initial right-pane collapsed state before any saved user preference |
| `defaultLeftWidth` | `number` | `230` | Initial left width in px (clamped to `160..440`) |
| `defaultRightWidth` | `number` | `520` | Initial right width in px (clamped to `260..980`) |
| `leftTitle` | `string` | `"Workbench"` | Heading inside the left rail header |
| `zones` | `Record<string, "left" \| "center" \| "right">` | `{}` | Override inferred zone placement for specific panel IDs |
| `order` | `Record<string, number>` | `{}` | Override tab/nav sort order for specific panel IDs |
| `storageKey` | `string` | `umw.workbench.v2:<base.pathname>` | Explicit `localStorage` key (scoped by path by default so sub-agents on one origin never collide) |
| `forceMount` | `boolean` | `false` | Bypass the solo-page `header.topbar` guard (for headless test harnesses) |

User-adjusted rail widths, collapsed flags, split mode, and active tab IDs persist in `localStorage`. Transient `maximizedZone` is **never** persisted so refreshing the page never traps the user in fullscreen. `ResizeObserver` continuously clamps rail widths so center stage keeps at least `260px`.

### Optional `shell:workbench` Service API

Look up `serviceKey("shell:workbench")` inside event handlers with `ctx.get(workbenchKey)`, or attach mount-time topbar actions / launcher commands reactively via `ctx.declare({ inject: [workbenchKey], activate(subView) { const wb = subView.get(workbenchKey); ... } })` (which works regardless of module load order and cleanly stays idle on `/shell/solo/<id>/`):

| Method | Signature & Behavior |
|---|---|
| `activate(zone, id)` | Focus panel `id` in `"left" \| "center" \| "right"` (or move it if `zone` differs), uncollapsing that side and clearing any conflicting maximize |
| `openRightTab(id)` | Shorthand for `activate("right", id)` |
| `movePanel(id, zone)` | Reassign a mounted panel's zone (`"left" \| "center" \| "right"`) cleanly |
| `toggleSplit(mode?)` | Set `"none" \| "vertical" \| "horizontal"` or cycle through them |
| `toggleRail(side, force?)` | Toggle or explicitly set collapsed state for `"left"` or `"right"` |
| `maximize(zone)` | Expand `"center"` or `"right"` to full viewport (`null` restores previous layout) |
| `toggleMaximize(zone)` | Toggle maximize for `"center"` or `"right"` |
| `registerAction(spec)` | `{ id, label, icon?, side?: "left" \| "right", tooltip?, active?, badge?, onClick } => () => void` (reconciles in place by `id`) |
| `registerLauncherItem(spec)` | `{ id, label, group?, description?, onSelect } => () => void` (adds custom commands to the right `+` menu) |
| `openSubView(id, opts?)` | `{ mode?: "right" \| "fullscreen" \| "popover", anchor?, title?, content?, width?, onClose? }` — opens a panel or custom view cleanly |
| `openPopover(spec)` | `{ id?, anchor?, title?, content, width?, onClose? } => () => void` — opens an anchored popover (`content` can be `string` or `HTMLElement`) |
| `closePopover()` | Closes the currently open popover and restores any borrowed panel |
| `registerPanel(spec)` | `{ id, title?, zone?, group?, order?, element, closeable?, onActivate? } => () => void` — programmatic registration without appending to `shell:region` |
| `getState()` | Returns `{ leftWidth, rightWidth, leftCollapsed, rightCollapsed, splitMode, maximizedZone, activeCenterId, activeRightId, secondaryRightId, actions, popoverOpen, panels }` |

### Zero DOM Re-Parenting & Tab Reconciliation Invariants

- **Permanent zone containers**: Once adopted, panel elements stay inside `leftPanelsWrap`, `centerBody`, or `rightBody` for their entire lifetime.
- **CSS-only slot switching**: Switching tabs or toggling splits only toggles `data-wb-slot="primary" | "secondary" | "hidden"` and `aria-hidden`, where `[data-wb-slot="hidden"] { display: none !important; }`. WebSocket terminals, embedded `<iframe>` documents, scroll positions, and text selections stay completely intact.
- **In-place tab reconciliation**: `reconcileOrder()` reuses existing `<button role="tab">` DOM nodes across renders so keyboard focus is preserved across `ArrowLeft` / `ArrowRight` / `Home` / `End` WAI-ARIA navigation.
- **Pointer-capture drag safety**: Resizer dividers use `setPointerCapture` plus `pointercancel` and `window.blur` cleanup, disabling iframe pointer events (`body.umw-wb-resizing iframe { pointer-events: none; }`) while dragging.

---

## 3. Services, Capabilities & Cross-Panel Communication

Components reach page resources and host capabilities through **Services** (`serviceKey(id)`), never through globals:

| Service Key | Scope | Put in `inject[]`? | Purpose |
|---|---|---|---|
| `shell:region` | Always provided by `shell.js` | **Yes** | Target `<main id="region">` element where panels append their root `<section class="shell-card">` |
| `shell:base` | Always provided by `shell.js` | **Yes** (if calling APIs) | Shell base `URL` for deriving `../api/...`, `ws(s)://.../api/terminal`, and `./theme.json` |
| `shell:workbench` | Provided only when a layout mounts (absent on `/shell/solo/<id>/` and bare grid) | **NEVER** — read via `ctx.get(...)` | Optional layout control (`openRightTab`, `registerAction`, `openPopover`, `maximize`, etc.) |
| `shell:tools` | Provided by agent/habitat hosts | Optional | Brokered authenticated MCP `tools/call` proxy (`await view.get(toolsKey).call(name, args)`) |
| `shell:conversation` | Provided by chat/agent hosts | Optional | Live conversation turns / posting into the agent thread |
| `shell:selection` | Provided by `workbench-layout` / host when shared | Optional | Shared reactive selection state |

### Choosing the Right Communication Pattern

- **Shared UI & Loose Events (`../substrate/ui.js`)**: Import `el`, `svgEl`, `createPanelHead`, `createEmptyState`, `createErrorBanner`, `SHELL_EVENTS`, `emitShellEvent`, and `onShellEvent` for consistent token-styled DOM without `innerHTML`. Standard events include `shell:select` (`data-table`/`thread-rail`/`checklist-panel`/`diff-viewer` → `detail-inspector`), `shell:form-submit` (`form-panel` → `activity-log`), `shell:session-select` (`thread-rail` → `transcript-view`), `shell:beat-select` (`transcript-view` ↔ `classifier-beats`), `shell:thread-refresh`, `shell:approval-decision` (`approval-gate`), `shell:notify` (toast in `command-palette`), and `shell:command`.
- **Typed Local State (`ctx.provide(myKey, store)`)**: Between two cooperating custom panels in the browser—dependents automatically drain/reactivate cleanly across HMR reloads.
- **Host HTTP / WebSocket Endpoints**: Use `new URL("../api/...", base)` so relative paths work identically whether mounted at `/shell/` or `/agents/<id>/shell/`.
- **Private Backend Operations (`shell:tools`)**: Browser code stays untrusted; call named MCP tools backed by server validation and credentials rather than passing raw secrets to the browser.

---

## 4. The 4 Layout Modes & Swapping Layouts (ADR 0034)

Because panels only append themselves to `shell:region` and use `data-*` attributes as hints, **the same set of panels works unmodified across 4 layout modes**:

| Layout Component | Behavior | When to Use |
|---|---|---|
| `workbench-layout` | Quiet-by-default 3-rail IDE (`center`, collapsible `left`/`right`, topbar actions, split, `+` sub-launcher, maximize, popovers) | Full agent workbenches, multi-tool apps, hubs |
| `bottom-dock-layout` | Full-width center stage + collapsible, vertically drag-resizable bottom drawer (persists in `localStorage`) | Code/canvas/table-first UIs with auxiliary terminal/logs underneath |
| `focus-layout` | Centered `min(940px, 100%)` single stage + compact top pill switcher | Reading, writing, distraction-free demos & reviews |
| *No layout component* | Bare responsive CSS Grid (`grid-template-columns: repeat(auto-fill, minmax(320px, 1fr))`) | Minimal diagnostic dashboards |

### Hot-Swapping via `custom:layout` (ADR 0034)

When running under `serveAgent()`, its default `transformEntries` hook checks every manifest poll:
**if an entry with `id === "custom:layout"` (i.e., `layout.js` in `customDir`) is present, `workbench-layout` is automatically marked `disabled: true`.**

When `Loader` swaps layouts, the departing layout runs its inverse—disconnecting observers, stripping `data-wb-*` attributes, removing its chrome DOM, and appending every live panel back into `shell:region`. The incoming layout immediately adopts those exact live DOM nodes without resetting a single terminal, iframe, or editor buffer.

### 4 Mandatory Invariants for Custom Layouts (`layout.js`)

1. **Solo-page `header.topbar` guard**: Return an empty disposer if `!document.querySelector("header.topbar") && !config?.forceMount` so `/shell/solo/<id>/` iframes render just the target panel cleanly.
2. **`MutationObserver` adopt + removal**: Adopt existing `shell:region` children, watch `region` (`{ childList: true }`) for async/HMR arrivals (ignoring `STYLE`, `SCRIPT`, `LINK`, `TEMPLATE`, `DIALOG` and `[data-workbench-ignore="true"]`), and watch zone containers to unregister unmounted panels.
3. **CSS slot visibility (zero re-parenting)**: Keep mounted panels inside their zone containers and hide inactive ones via `display: none` (`data-*` slot attributes), never removing/re-appending on tab changes.
4. **LIFO disposal + `shell:workbench` provision**: Call `ctx.provide(serviceKey("shell:workbench"), api)` on mount, and in the returned inverse remove chrome/styles/listeners, strip slot attributes, and return adopted panels to `shell:region`.

---

## 5. Complete 25-Component Built-In Catalog

Every built-in lives in [`packages/substrate/shell/components/`](./components/). Zone inference falls back cleanly: explicit `data-zone` wins, otherwise `workbench-layout.js` infers zone and sort order automatically.

### Layouts (3)

| Component ID | Purpose | Key `config` Options |
|---|---|---|
| `workbench-layout` | Quiet-by-default 5-slot 3-rail IDE chrome | `defaultLeftCollapsed`, `defaultRightCollapsed`, `defaultLeftWidth`, `defaultRightWidth`, `leftTitle`, `zones`, `order`, `storageKey`, `forceMount` |
| `bottom-dock-layout` | Full-width stage + vertically resizable bottom drawer | `defaultOpen`, `defaultHeight`, `zones`, `storageKey`, `forceMount` |
| `focus-layout` | Centered `940px` single-stage reader + top pill bar | `forceMount` |

### Conversation & Agent Panels (9)

| Component ID | Inferred Zone (Order) | Purpose | Host Endpoints / Events |
|---|---|---|---|
| `thread-rail` | `left` | Unified left rail for pinned threads (voice), active/idle `DurableAgent` threads, and historical sessions with search filter & `+ New` | `{ title?, actions?, threads?, sessions?, activeId?, endpoint?, newEndpoint? }`; emits `shell:session-select`, `shell:select`, `shell:thread-refresh` |
| `chat` | `center` (`10`) | Multi-thread chat, safe Markdown transcript, compose box, pending approvals, sandboxed `ui://` MCP App iframes | `../api/threads`, `../api/chat`, `../api/apps/tools/call` |
| `transcript-view` | `center` | Lightweight read-only beat stream with `renderMarkdown`, tool tags, inline `topicShift` dividers, and errored-turn banners | `{ title?, sessionTitle?, beats?, endpoint?, selectedBeat? }`; syncs via `shell:beat-select` & `shell:session-select` |
| `classifier-beats` | `right` | Fast System 1 session pulse SVG strip (`svgEl`), calibrated probabilities (`is_over`, `topic_shift`, `open_loops`), auto-title, error banner + `New thread` recovery, and beat Q&A | `{ title?, autoTitle?, beats?, lastError?, endpoint?, askEndpoint? }`; syncs via `shell:beat-select` & `shell:thread-refresh` |
| `approval-gate` | `right` + `topbar` badge | Human-in-the-loop (HITL) approval queue with risk badges, args/diff preview, reviewer note, Approve/Reject/Approve-All actions | `{ title?, items?, endpoint?, decisionEndpoint? }`; emits `shell:approval-decision`, `shell:notify` |
| `workspace` | `right` (`10`) | Filtered file tree, `Ctrl/Cmd+S` monospace editor, git diff/commit/push, `notes/findings.md` viewer (honors `readOnly`) | `../api/workspace/files`, `../api/workspace/file`, git routes |
| `terminal` | `right` (`20`) | Full xterm.js PTY terminal (`xterm.js` + Fit/WebLinks/Unicode11/Clipboard addons) with live resize, `Ctrl+C`, `Launch pi`, `Clear`, `Reconnect` | WebSocket `ws(s)://.../api/terminal` |
| `beats` | `right` (`30`) | Legacy dual-scope Session & Beats inspector (`spec-distill` view + per-turn evaluation forks) | `../api/beats`, `../api/beats/ask`, `../api/beats/session/ask` |
| `traces` | `right` (`50`) | Recent LLM/Mycel traces & Egress Audit tables with click-to-inspect JSON detail card & Center/Full toggle | `../api/traces`, `../api/audit` |

### Data & Visualization Panels (9)

| Component ID | Inferred Zone (Order) | Key `config` Options | Endpoints / Events |
|---|---|---|---|
| `kpi-strip` | `center` (`15`) | `{ title?, items?: [{ label, value, delta?, trend?, spark? }], endpoint?, pollMs?, zone? }` | Optional polling endpoint |
| `chart-panel` | `center` | `{ title?, subtitle?, type?: "line"\|"bar"\|"distribution", labels?, series?, endpoint?, zone? }` | Zero-dependency SVG charts with mode switcher & legend |
| `data-table` | `center` (`20`) | `{ title?, columns, rows?, endpoint?, itemsKey?, pollMs?, zone?, exportCsv? }` | Emits `shell:select` (`{ source, title, item }`), writes `shell:selection` |
| `diff-viewer` | `center` | `{ title?, files?: [{ path, additions, deletions, hunks }], mode?: "unified"\|"split", endpoint?, zone? }` | Unified & Split diff hunks + Copy Patch; emits `shell:select` |
| `markdown-doc` | `center` (`25`) | `{ title?, markdown?, endpoint?, zone? }` | Safe Markdown (`renderMarkdown` `.umw-md`) + heading TOC |
| `detail-inspector` | `right` (`15`) | `{ id?, title?, initialItem?, initialSource?, emptyText?, autoOpen?, zone? }` | Listens to `shell:select`; `autoOpen: true` calls `openRightTab(id)` |
| `checklist-panel` | `right` | `{ title?, steps?: [{ id?, title, status }], interactive?, endpoint?, zone? }` | Progress bar, status filter pills, click-to-cycle status (`shell:select`) |
| `activity-log` | `right` (`25`) | `{ id?, title?, entries?: [{ ts, level, source, message }], endpoint?, pollMs?, zone? }` | Listens to `shell:form-submit`; severity filter + pause |
| `form-panel` | `right` (`35`) | `{ id?, title?, description?, submitLabel?, endpoint?, method?, fields: [...], zone? }` | Dispatches `shell:form-submit`; POSTs validated values |

### Chrome & Utility Panels (4)

| Component ID | Inferred Zone (Order) | Key `config` Options | Behavior / Events |
|---|---|---|---|
| `command-palette` | `topbar` / `center` solo | `{ title?, commands?: [{ id, label, group?, shortcut?, targetPanel?, zone? }] }` | Global `Cmd/Ctrl+K` launcher across custom commands & mounted panels + floating `shell:notify` toast stack |
| `theme-switcher` | `right` (`60`) | `{ title?, zone? }` | Reads `./theme.json`; live switches 5 presets, 3 densities, fonts/radii & imports/exports `design.md` |
| `connections` | `right` (`40`) | `{ title?, zone? }` | Attached MCP/A2A endpoints, OAuth sign-in triggers, skill catalog, pending approvals (`../api/servers`) |
| `fleet-connections` | `left` (`10`) | `{ endpoint?, title?, pollMs?, itemsKey?, zone? }` | HTTP polling/WS (`../api/fleet` or custom endpoint) |

---

## 6. Solo Pages, MCP Resources (`ui://`), and Isolation Realms

- **Solo pages (`/shell/solo/<id>/`)**: Serves an isolated page containing only component `<id>` plus any `provides` manifest entries (without `header.topbar`). Because all built-in layouts check `header.topbar` before mounting—and panels never put `shell:workbench` in `inject`—**any panel seamlessly doubles as a standalone MCP `ui://shell/<id>` iframe resource**.
- **Authoring contract (`/shell/llms.txt`)**: Every running shell dynamically serves `/shell/llms.txt` built by [`buildShellLlmsTxt`](../src/contract.ts), advertising the active layout, active theme, mounted component IDs, exact `shell:workbench` signatures, and static validation rules used by `validateShellComponentSource()`.
- **Realms (`ctx.isolate(key, realm)`)**: Hosts embedding panels from multiple peers on one page can isolate `shell:region` or `shell:tools` per subtree so agents share a browser page without service collisions.

---

## Next Steps

- **Browse the interactive Substrate Gallery**: Run `pnpm run substrate:gallery` (or `umwelten substrate gallery`) to inspect all 25 built-in panels, design tokens, themes, densities, and 5 workbench demos live.
- Ready to build? Open [`COOKBOOK.md`](./COOKBOOK.md) for 14 complete, copy-pasteable recipes.
- Want to brand your shell or use built-in UI classes? Read [`DESIGN.md`](./DESIGN.md).
- Want to run the 20+ headless Chrome stress scenarios? Run `pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts` (see [`examples/32-substrate-layout-stress-test/README.md`](../../../examples/32-substrate-layout-stress-test/README.md)).
