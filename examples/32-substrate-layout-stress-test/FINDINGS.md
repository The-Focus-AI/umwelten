# Findings — Substrate Workbench Layout Bugs & Fixes

Inspecting `@umwelten/substrate/shell/components/workbench-layout.js`, `theme.css`, and Gaia Hub's `fleet-inspector.js` / `fleet-agents.js` uncovered eight root causes behind the tab click/highlight breakage and layout instability:

1. **DOM re-parenting on tab switches & split toggles:** Moving panels between `centerBody` / `slotPrimary` / `slotSecondary` and `.umw-wb-parking` tore `<iframe>` documents down and reloaded them on every switch (breaking `fleet-inspector` solo panels and `ui://` apps), wiped panel scroll offsets, cleared text selections, and triggered `MutationObserver` removal noise. **Fix:** Panels now stay permanently inside zone containers (`leftPanelsWrap`, `centerBody`, `rightBody`) and toggle visibility strictly via `data-wb-slot="primary" | "secondary" | "hidden"`.
2. **Recreating tab & nav `<button>` nodes on every `render()`:** Calling `replaceChildren()` on `centerTabs`, `rightTabList`, and `navSection` inside click handlers destroyed the clicked button mid-gesture, breaking focus, breaking click+highlight interactions, and discarding keyboard focus. **Fix:** Cached tab/nav elements are reconciled in place (`reconcileOrder`), preserving exact button DOM identity and enabling WAI-ARIA `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard navigation.
3. **Center tab bar stretched edge-to-edge without `.umw-wb-tab-list`:** `centerTabs` used `.umw-wb-tabs` (`justify-content: space-between`) directly, stretching Gaia's 5 center tabs across the pane and overflowing horizontally under 5+ tabs. **Fix:** `centerTabs` now wraps tabs in `.umw-wb-tab-list[role="tablist"]` with left-aligned flex layout and clean horizontal scrolling.
4. **Card flex/scroll clipping:** `.umw-wb-center-body > .shell-card` forced `flex: 1; min-height: 0;` without scroll isolation. **Fix:** Primary/secondary `[data-wb-slot]` panels share `flex: 1 1 0; min-height: 0; overflow-y: auto;`, while full-bleed interactive cards (`chat`, `terminal`, `fleet-inspector`, `[data-fill="true"]`) flex cleanly to fill height.
5. **Viewport overflow & stuck drag state over iframes:** Fixed pixel widths pushed the right pane past narrow (`980px`–`1200px`) viewports, and missing pointer capture left `umw-wb-resizing` (`user-select: none`) stuck when releasing over an iframe. **Fix:** Viewport-aware width clamping via `ResizeObserver`, `setPointerCapture` with `pointercancel`/`blur` cleanup, `body.umw-wb-resizing iframe { pointer-events: none; }`, and `user-select: none` scoped strictly to workbench chrome (tabs, headers, resizers) rather than panel content.
6. **Origin-wide `localStorage` collision:** `umw.workbench.v1` shared one key across `/shell/` and `/agents/<id>/shell/`. **Fix:** Scoped persistence to `umw.workbench.v2:${pathname}`.
7. **Gaia `fleet-inspector` tab lookup & topbar order:** `b.textContent === "Inspector"` missed `"Inspector (2)"` in split mode. **Fix:** Use `serviceKey("shell:workbench")` (`openRightTab("fleet-inspector")`) with `[data-panel-id="fleet-inspector"]` fallback and consistent topbar button ordering.
8. **Solo-page guard & non-panel filtering:** `workbench-layout` now no-ops without `header.topbar` (unless `forceMount: true`) and skips `<style>`, `<script>`, `<dialog>`, and `[data-workbench-ignore="true"]`.

## Fold-Back: Promoted Built-in Layouts

The two alternate ADR 0034 layouts validated in Lab 32 have been promoted into `@umwelten/substrate`:

- `packages/substrate/shell/components/bottom-dock-layout.js` (exported `name: "bottom-dock-layout"`) — full-width top center stage with a collapsible, drag-resizable bottom dock drawer, zero DOM re-parenting, and clean LIFO disposal back to `shell:region`.
- `packages/substrate/shell/components/focus-layout.js` (exported `name: "focus-layout"`) — distraction-free centered single-stage layout with top pill switcher, zero DOM re-parenting, solo-page guard, and clean LIFO disposal back to `shell:region`.

`/custom-layout/shell/` in `examples/32-substrate-layout-stress-test/run.ts` now references `"bottom-dock-layout"` and `"focus-layout"` via `builtInComponents` instead of custom Lab 32 files, and the mock `/api/terminal` server uses `WebSocketServer({ noServer: true })` from `ws`.

## Fold-Back: Quiet-by-Default 5-Slot Chrome & `/shell/llms.txt`

To keep workbenches clean by default while still giving panels and agents clear extension seams without fighting the layout DOM:

1. **Quiet-by-default chrome:** `workbench-layout.js` starts with `leftCollapsed: true, rightCollapsed: true` (overridable per-host via `defaultLeftCollapsed` / `defaultRightCollapsed`), leaving center stage open until sidebars are toggled via compact SVG header buttons (`data-wb-toggle="left"|"right"`), `openRightTab()`, or `activate()`.
2. **Extensible `topbar`, maximize, grouped `+` launcher, and transient popovers/sub-views:** Components can contribute compact header actions (`registerAction` / `data-zone="topbar"`), group secondary tools via `data-group` / `registerLauncherItem`, maximize `center` or `right` to fullscreen (`Escape` restores cleanly and closes any open launcher menu), and open anchored popovers (`openPopover` / `openSubView`) that borrow live panel DOM nodes temporarily and restore them with zero state loss.
3. **Canonical contract & validator (`/shell/llms.txt`):** `@umwelten/substrate` now exports `SHELL_PANEL_CONTRACT`, `SHELL_LAYOUT_CONTRACT`, `validateShellComponentSource()`, and `buildShellLlmsTxt()`, served dynamically at `/shell/llms.txt` so agents (including `habitats-agent`) never guess bare imports or illegally put `shell:workbench` into `inject[]`.
