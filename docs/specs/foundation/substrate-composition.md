---
kind: spec
id: substrate-composition
title: Substrate Component Lifecycle, 3-Rail Workbench Shell, and UI Resources
domain: foundation
tier: 1
status: active
version: 7
---

## Intent

Host live browser interfaces, an open 3-rail IDE workbench (`workbench-layout.js`, `workspace.js`, `terminal.js`), and cross-agent UI widgets on an isomorphic, zero-dependency composition runtime (`@umwelten/substrate`) where every panel is a revertible component and untrusted peer views stay isolated behind sandboxed `ui://` iframes.

## Invariants

- **[zero-dependency-substrate]** (*NEVER*): `@umwelten/substrate` **NEVER** adds runtime npm dependencies or uses `innerHTML` to render untrusted model or tool markdown text.
- **[foreign-component-sandbox]** (*NEVER*): Foreign peer components **NEVER** mount into the host DOM directly; they mount inside a sandboxed `<iframe>` and communicate exclusively via `postMessage` beacons verified against `iframe.contentWindow`.

## Anti-Specs

- **[no-unmount-on-workbench-tab-switch]** (*NEVER*): `workbench-layout.js` **NEVER** unmounts or re-parents inactive center or right-pane panels in the DOM on tab switches or split toggles; panels remain in permanent zone containers toggled via `data-wb-slot="primary" | "secondary" | "hidden"` and `aria-hidden`, keeping iframes, WebSocket connections (such as `terminal.js`), scroll positions, and text selections intact, while disposal disconnects observers and restores adopted children to `shell:region`.

## Acceptance Criteria

- **[transactional-component-lifecycle]**: Components activate only when all declared `Service` keys are provided, revert their registered cleanup effects when deactivated or unloaded, and hot-reload updated custom `/shell/custom/*.js` modules without a full page refresh.
- **[dual-transport-ui-projection]**: Publishing a `ui://` resource (`rawHtml` or absolutized `externalUrl`) produces one canonical `AgentUIResource` that projects identically as an A2A `DataPart` (`outputMode: "text/html+mcp"`) and an MCP `EmbeddedResource`.
- **[three-rail-workbench-layout]**: `workbench-layout.js` provides optional `serviceKey("shell:workbench")` (never placed in panel `inject[]`), adopts `shell:region` elements into a quiet-by-default 5-slot chrome (`leftCollapsed: true, rightCollapsed: true` by default; `center`, `left`, `right`, extensible `topbar` via `registerAction` / `data-zone="topbar"`, `+` grouped sub-launcher via `data-group` / `registerLauncherItem`, one-click `maximize` + `Escape` restore, and transient `openPopover` / `openSubView`) across 17 built-in components (`workbench-layout`, `bottom-dock-layout`, `focus-layout`, `chat`, `workspace`, `terminal`, `beats`, `connections`, `traces`, `fleet-connections`, `kpi-strip`, `data-table`, `markdown-doc`, `detail-inspector`, `activity-log`, `form-panel`, `theme-switcher`), reconciles tabs in place with WAI-ARIA keyboard nav, supports pointer-capture drag-resizing and right-pane splits, persists layout state under `umw.workbench.v2:<path>`, and restores adopted elements cleanly on unmount (ADR 0034); `bottom-dock-layout.js` and `focus-layout.js` provide swappable built-in alternatives with the same zero-reparenting and LIFO disposal contract.
- **[shell-contract-and-llms-txt]**: `@umwelten/substrate` exports `SHELL_PANEL_CONTRACT`, `SHELL_LAYOUT_CONTRACT`, `validateShellComponentSource(name, code)`, and `buildShellLlmsTxt(options)`, and `resolveShellRequest("/shell/llms.txt")` serves live active-layout/component/method contracts (`text/markdown`) for self-assembling agents.
- **[design-md-theming-system]**: `@umwelten/substrate` exports `parseDesignMd`, `compileThemeCss`, `serializeDesignMd`, `THEME_PRESETS` (`habitats-light`, `thefocus-dark-amber`, `thefocus-cream`, `swiss-editorial`, `mycel-forest`), and `DENSITY_PRESETS` (`compact`, `comfortable`, `spacious`); `createShellHandler({ theme, designMd })` compiles host visual identities into `./theme.css` and exposes `./theme.json`, while `theme-switcher.js` applies theme, density, font, padding, radius, border, and pasted `design.md` overrides live and persists user selections in `localStorage` across page reloads until Reset restores the host `design.md`.
- **[editable-workspace-panel]**: `workspace.js` renders a live-filtered file tree, monospace editor with `Ctrl/Cmd+S` `PUT /api/workspace/file` saving and unsaved indicator, git diff viewer, commit/push controls, and `notes/findings.md` rendering via `renderMarkdown`, disabling mutations when `readOnly` is true or on `403`.
- **[websocket-ansi-terminal-panel]**: `terminal.js` renders a full xterm.js (`./vendor/xterm.js` + `./vendor/xterm.css`, vendored as static assets with zero runtime npm dependencies) terminal emulator with `FitAddon`, `WebLinksAddon`, `Unicode11Addon`, and `ClipboardAddon` connected to `ws(s)://.../api/terminal?cols=N&rows=M` relative to `shell:base`, preserving full ANSI/24-bit color, alternate screen, cursor addressing, and mouse/TUI support, auto-fitting via `ResizeObserver`/`IntersectionObserver`, sending `resize` and `input` frames (plus `Cmd/Ctrl+Shift+C/V`, `Shift+Enter`, `Ctrl+C`, `Launch pi`, `Clear`, and `Reconnect`), and retaining `stripAnsi` as an exported helper.
- **[full-height-traces-and-stt-chat-panels]**: `traces.js` sets `data-fill="true"` with a full-height flex-fill scrollable table (no `320px` height cap), `⇄ Center` / `→ Right` zone move and `⤢ Full` / `↙ Restore` maximize controls via optional `serviceKey("shell:workbench")`, formats `startedAt` / `finishedAt` timestamps, `chargeMicroDollars` costs, and optional `endUser` (`Agent`) attribution, and renders an inline JSON detail card when a row is clicked; `chat.js` includes a `🎙` push-to-talk Speech-to-Text control in `.umw-chat-compose` that resamples `MediaRecorder` audio via `OfflineAudioContext` into `16 kHz` mono 16-bit PCM WAV and posts `{ audioBase64, format: "wav" }` to `POST /api/audio/transcribe` using an independent `fetch` unaffected by `poll()`'s 1.2s `AbortController`.

## Implementation Notes

- **URL absolutization**: Relative `externalUrl` and artifact paths must be resolved against the Agent's public origin at emit time because sandboxed `mcp-ui` iframes have an opaque origin and cannot resolve relative paths.

## Oracles

- **[pin-substrate-unit-and-workbench-suites]**: `pnpm --filter @umwelten/substrate test:run` passes (12 test files, 102 tests) covering `src/*.test.ts` (including `contract.test.ts` and `theme.test.ts`), `serve/serve-shell.test.ts`, `serve/workbench-layout.test.ts`, and `serve/layouts.test.ts` (zero re-parenting, quiet 5-slot progressive chrome, tab DOM identity, WAI-ARIA nav, scoped `umw.workbench.v2:<path>` async persistence, viewport clamping, `/shell/llms.txt`, and built-in `bottom-dock-layout` / `focus-layout`).
- **[pin-theme-localstorage-over-host-design-md]**: When a host configures `createShellHandler({ designMd })` (e.g., TheFocus.AI Dark & Amber) and a browser user switches to `thefocus-cream` in `theme-switcher` and reloads, `thefocus-cream` persists via `localStorage` until the user clicks Reset to restore the host `design.md`.
- **[pin-lab-32-cdp-stress-harness]**: `pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts --smoke` passes `node --check` on all 17 built-ins + 8 Lab 32 components, 13/13 HTTP routes, and 20/20 Chrome CDP checks with 0 console errors.
- **[pin-traces-fill-and-chat-stt-wav]**: `traces.js` and `chat.js` pass `node --check` and `validateShellComponentSource` with `0` errors (never referencing `shell:workbench` in `inject[]`), `traces.js` renders `startedAt` and `chargeMicroDollars` across full pane height (`data-fill="true"`), and `chat.js` encodes `16 kHz` mono PCM WAV (`RIFF`/`WAVEfmt `) before calling `POST /api/audio/transcribe`.
