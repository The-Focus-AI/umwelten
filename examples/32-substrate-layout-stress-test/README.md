---
title: Substrate layout, 17-component framework & design.md theming stress test
track: surfaces
status: folded
tests: 21 Chrome CDP checks spanning quiet 5-slot progressive chrome, zero DOM re-parenting, WAI-ARIA tablists, 10 dynamic closeable tabs, text selection/scroll retention, reload persistence, sibling HMR, 6-viewport sweep, Gaia replica, live ADR 0034 layout swaps, 17-component catalog + mock WS terminal, cross-component selection/form loops, 5 theme presets, 3 densities, server/client design.md round-trip, and /shell/llms.txt contract
needs: none
run: pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts
smoke: pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke
---

# 32 · Substrate Layout, 17-Component Framework & Theming Stress Test

Interactive gallery and 21-check automated Chrome CDP stress harness for [`@umwelten/substrate`](../../packages/substrate/README.md) Shell layouts, the 17-component built-in framework, the quiet-by-default 5-slot progressive workbench chrome, and the `design.md` visual identity compiler.

![TheFocus.AI Dark & Amber Branded Workbench](./preview.png)

> **Documentation:** [Shell Architecture Guide (`GUIDE.md`)](../../packages/substrate/shell/GUIDE.md) · [13 Component Recipes (`COOKBOOK.md`)](../../packages/substrate/shell/COOKBOOK.md) · [Design Tokens & CSS Classes (`DESIGN.md`)](../../packages/substrate/shell/DESIGN.md)

## Quiet-by-Default 5-Slot Chrome Gallery

| Quiet Default (Center Stage + Topbar Actions) | Expanded Rails + Grouped `+` Sub-Launcher |
|---|---|
| ![Quiet default workbench](./quiet-default.png) | ![Expanded workbench with launcher](./expanded-launcher.png) |

| Fullscreen Maximize (`Escape` to Restore) | Anchored Topbar Popover Sub-View |
|---|---|
| ![Maximized right pane](./maximized.png) | ![Anchored popover from topbar](./popover.png) |

| Habitats Light (`17`-Component Catalog) | Scenarios Gallery Index |
|---|---|
| ![Habitats Light 17-component catalog](./habitats-light.png) | ![Lab 32 gallery index](./gallery.png) |

## Live scenarios

Start the gallery locally on `http://127.0.0.1:7490`:

```bash
pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts
```

Then open:

- **`/`** — Gallery index with links to all 8 live scenarios
- **`/catalog/shell/`** — Complete **17-component framework showcase** (`workbench-layout`, `fleet-connections`, `chat`, `kpi-strip`, `data-table`, `markdown-doc`, `workspace`, `detail-inspector`, `terminal` over RFC 6455 mock WS, `activity-log`, `beats`, `form-panel`, `connections`, `traces`, `theme-switcher`, plus `bottom-dock-layout` & `focus-layout` on `/custom-layout/shell/`)
- **`/branded/shell/`** — Server-injected **TheFocus.AI Dark & Amber `design.md`** (`Ink #0E1014`, `Slate #1A1E26`, `Cream #F3F1EA`, `Amber #F2B33D`, `0px` square corners, `2px` borders) applied automatically across both full workbench and `/branded/shell/solo/kpi-strip/`
- **`/workbench/shell/`** — Quiet-by-default 5-slot IDE workbench with `nav-status`, `stress-controls` (contributing the `"Chrome Info"` topbar popover trigger + `"Stress"` launcher group), `selectable-text`, `hmr-clock`, `chat`, `Overview`, `iframe-probe`, `live-editor`, `traces`, plus live `/workbench/shell/llms.txt`
- **`/gaia-clone/shell/`** — 9-component Gaia Hub replica (`fleet-connections` left; `Chat`/`Agents`/`Nodes`/`Keys`/`Users` center; `Inspector` iframe + `Traces` right)
- **`/custom-layout/shell/`** — Runtime ADR 0034 layout swapper (`workbench-layout` ↔ `bottom-dock-layout` ↔ `focus-layout` ↔ Bare Grid) via manifest reconciliation with zero page reload
- **`/tab-overflow/shell/`** — 14-tab overflow bar with horizontal scrolling, WAI-ARIA `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation, and sibling HMR reload
- **`/bare/shell/`** — ADR 0034 base CSS auto-fill grid when no layout component is active

## Running `--smoke` (and regenerating screenshots)

```bash
pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke
# Re-capture all 7 gallery screenshots cleanly into examples/32-substrate-layout-stress-test/:
pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke --screenshots
```

Checks `node --check` on all 17 built-ins + 8 Lab 32 components, fetches all 13 HTTP routes (`200 OK`) plus `/workbench/shell/llms.txt`, and drives headless Chrome over CDP through all 21 checks with strict zero console/page error enforcement.
