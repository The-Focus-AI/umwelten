---
kind: spec
id: substrate-composition
title: Substrate Component Lifecycle, 3-Rail Workbench Shell, and UI Resources
domain: foundation
tier: 1
status: active
version: 2
---

## Intent

Host live browser interfaces, an open 3-rail IDE workbench (`workbench-layout.js`, `workspace.js`, `terminal.js`), and cross-agent UI widgets on an isomorphic, zero-dependency composition runtime (`@umwelten/substrate`) where every panel is a revertible component and untrusted peer views stay isolated behind sandboxed `ui://` iframes.

## Invariants

- **[zero-dependency-substrate]** (*NEVER*): `@umwelten/substrate` **NEVER** adds runtime npm dependencies or uses `innerHTML` to render untrusted model or tool markdown text.
- **[foreign-component-sandbox]** (*NEVER*): Foreign peer components **NEVER** mount into the host DOM directly; they mount inside a sandboxed `<iframe>` and communicate exclusively via `postMessage` beacons verified against `iframe.contentWindow`.

## Anti-Specs

- **[no-unmount-on-workbench-tab-switch]** (*NEVER*): `workbench-layout.js` **NEVER** unmounts inactive center or right-pane panels from the DOM on tab switches; inactive panels park inside a hidden `.umw-wb-parking` container so live state and WebSocket connections (such as `terminal.js`) stay alive, and disposal disconnects observers and restores adopted children to `shell:region`.

## Acceptance Criteria

- **[transactional-component-lifecycle]**: Components activate only when all declared `Service` keys are provided, revert their registered cleanup effects when deactivated or unloaded, and hot-reload updated custom `/shell/custom/*.js` modules without a full page refresh.
- **[dual-transport-ui-projection]**: Publishing a `ui://` resource (`rawHtml` or absolutized `externalUrl`) produces one canonical `AgentUIResource` that projects identically as an A2A `DataPart` (`outputMode: "text/html+mcp"`) and an MCP `EmbeddedResource`.
- **[three-rail-workbench-layout]**: `workbench-layout.js` provides `serviceKey("shell:workbench")`, adopts `shell:region` elements into `left` / `center` / `right` zones via `inferZone`, supports drag-resizable rails, collapse and topbar reopen toggles, single/vertical/horizontal right-pane splits, and `localStorage` persistence (`umw.workbench.v1`), while cleanly restoring adopted elements on unmount (ADR 0034).
- **[editable-workspace-panel]**: `workspace.js` renders a live-filtered file tree, monospace editor with `Ctrl/Cmd+S` `PUT /api/workspace/file` saving and unsaved indicator, git diff viewer, commit/push controls, and `notes/findings.md` rendering via `renderMarkdown`, disabling mutations when `readOnly` is true or on `403`.
- **[websocket-ansi-terminal-panel]**: `terminal.js` connects to `ws(s)://.../api/terminal` relative to `shell:base`, strips ANSI CSI/OSC/ESC sequences (`stripAnsi`) into a `120_000`-char bounded `<pre>` viewport, sends `resize` frames via `ResizeObserver` and `input` frames for command bar, raw keystrokes, `Ctrl+C` (`\x03`), `Launch pi`, and reconnect.

## Implementation Notes

- **URL absolutization**: Relative `externalUrl` and artifact paths must be resolved against the Agent's public origin at emit time because sandboxed `mcp-ui` iframes have an opaque origin and cannot resolve relative paths.

## Verification

1. **Substrate Component, Workbench & Isolation Suite**: Run `pnpm --filter @umwelten/substrate test` (covering `packages/substrate/src/*.test.ts` and `packages/substrate/serve/serve-shell.test.ts` for `workbench-layout.js`, `workspace.js`, `terminal.js`, `theme.css`, and `node --check`).
