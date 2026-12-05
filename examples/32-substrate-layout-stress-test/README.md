---
title: Substrate layout, 15-component framework & design.md theming stress test
track: surfaces
status: learned
tests: 20 Chrome CDP checks spanning zero DOM re-parenting, WAI-ARIA tablists, 10 dynamic closeable tabs, text selection/scroll retention, reload persistence, sibling HMR, 6-viewport sweep, Gaia replica, live ADR 0034 layout swaps, 15-component catalog + mock WS terminal, cross-component selection/form loops, 5 theme presets, 3 densities, and server/client design.md round-trip
needs: none
run: pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts
smoke: pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke
---

# 32 · Substrate Layout, 15-Component Framework & Theming Stress Test

Interactive gallery and 20-check automated Chrome CDP stress harness for `@umwelten/substrate` Shell layouts, the 15-component built-in framework, and the `design.md` visual identity compiler.

![Substrate layout, 15-component framework & design.md theming stress test](./preview.png)

## Live scenarios

Start the gallery locally on `http://127.0.0.1:7490`:

```bash
pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts
```

Then open:

- **`/`** — Gallery index with links to all 8 live scenarios
- **`/catalog/shell/`** — Complete **15-component showcase** (`workbench-layout`, `fleet-connections`, `chat`, `kpi-strip`, `data-table`, `markdown-doc`, `workspace`, `detail-inspector`, `terminal` over RFC 6455 mock WS, `activity-log`, `beats`, `form-panel`, `connections`, `traces`, `theme-switcher`)
- **`/branded/shell/`** — Server-injected **TheFocus.AI Dark & Amber `design.md`** (`Ink #0E1014`, `Slate #1A1E26`, `Cream #F3F1EA`, `Amber #F2B33D`, `0px` square corners, `2px` borders) applied automatically across both full workbench and `/branded/shell/solo/kpi-strip/`
- **`/workbench/shell/`** — 3-rail IDE workbench with `nav-status`, `stress-controls`, `selectable-text`, `hmr-clock`, `chat`, `Overview`, `iframe-probe`, `live-editor`, and `traces`
- **`/gaia-clone/shell/`** — 9-component Gaia Hub replica (`fleet-connections` left; `Chat`/`Agents`/`Nodes`/`Keys`/`Users` center; `Inspector` iframe + `Traces` right)
- **`/custom-layout/shell/`** — Runtime ADR 0034 layout swapper (`3-Rail Workbench` ↔ `Bottom-Dock Drawer` ↔ `Focus Mode` ↔ `Bare Grid`) via manifest reconciliation with zero page reload
- **`/tab-overflow/shell/`** — 14-tab overflow bar with horizontal scrolling, WAI-ARIA `ArrowLeft`/`ArrowRight`/`Home`/`End` navigation, and sibling HMR reload
- **`/bare/shell/`** — ADR 0034 base CSS auto-fill grid when no layout component is active

## Running `--smoke`

```bash
pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke
```

Checks `node --check` on all 15 built-ins + 10 Lab 32 components, fetches all 13 HTTP routes (`200 OK`), and drives headless Chrome over CDP through all 20 stress checks with strict zero console/page error enforcement.
