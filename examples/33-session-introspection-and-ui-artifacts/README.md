---
title: Whole-Session Spec-Distill Introspection & Interactive UI Artifacts
track: surfaces
status: folded
tests: Dual-scope Session & Beats introspection (whole-conversation spec-distill lenses anchored to docs/standards/ vs single-turn Beat evaluation), transparent tool call Input/Output blocks, readable ui:// iframes with Expand modal, standalone /api/ui-resources/view, and durable /api/ui-resources/promote artifact publishing.
needs: [tool-calling]
run: pnpm exec tsx examples/33-session-introspection-and-ui-artifacts/run.ts
smoke: pnpm exec tsx examples/33-session-introspection-and-ui-artifacts/run.ts --smoke
---

# 33 · Whole-Session `spec-distill` Introspection & UI Artifacts

Extends [Lab 28](../28-beat-lens-in-chat/) inside `@umwelten/agent` and `@umwelten/substrate` so conversation inspection matches `spec-distill` governance and `publish_ui_resource` outputs become first-class interactive artifacts:

![Whole-Session spec-distill introspection alongside transparent tool inputs and interactive UI resource artifacts](./preview.png)

## What Was Folded Into Packages

1. **Dual-Scope Session & Beats ([`beats.ts`](../../packages/agent/src/runtime/beats.ts), [`beats.js`](../../packages/substrate/shell/components/beats.js)):**
   - **Session** *(default tab)*: runs tool-less forks anchored to the latest finished turn covering the **entire conversation**, seeded with workspace `docs/standards/`, `docs/specs/`, and next `D-N` id:
     - `Intent & Glossary`, `Decisions (JSONL)`, `Tiered Rules & Standards`, `Open & OGIS Grilling`, and `Full Spec Distill` via `POST /api/beats/session/ask`.
     - Automatically flags `stale: true` when newer turns arrive and forks cleanly on the next question.
   - **Turns**: isolates single-turn verification (`Is it over?`, `Is it good?`, `Still open`) on `POST /api/beats/ask` and clears stale poll error banners cleanly once reconnected.
2. **Transparent Tool Inputs ([`chat.js`](../../packages/substrate/shell/components/chat.js)):**
   - Shows inline command/path/argument previews directly in collapsed `<summary>` rows (`Used bash ls -la`) and both **Input** and **Output** blocks inside expanded tool details.
3. **Interactive `ui://` Artifacts ([`server.ts`](../../packages/agent/src/runtime/server.ts), [`serve-shell.ts`](../../packages/substrate/serve/serve-shell.ts)):**
   - Extracts direct `publish_ui_resource` `details` objects alongside `withUIResources()` arrays.
   - Prevents flex vertical crushing (`flex-shrink: 0`) so inline UI iframes render at readable height (`380px` default) with **Expand** (full-viewport `<dialog>` modal), **Open ↗** (`/api/ui-resources/view`), and **Promote to Artifact** (`POST /api/ui-resources/promote` -> `/api/artifacts/<YYYY-MM-DD>-<slug>.html` plus optional `artifacts.thefocus.ai` publish).
   - Serves Shell modules with `Cache-Control: no-store`.

## Usage

```zsh
pnpm exec tsx examples/33-session-introspection-and-ui-artifacts/run.ts --smoke
pnpm exec tsx examples/33-session-introspection-and-ui-artifacts/run.ts --workspace . --port 7460
```

## Checks

| Check | What it proves |
| --- | --- |
| `chat-tool-args-and-ui-extracted` | `GET /api/state` preserves tool call `arguments` and extracts direct `publish_ui_resource` `details` into `message.ui`. |
| `ui-view-endpoint` | `GET /api/ui-resources` lists `ui://demo/landing`; `GET /api/ui-resources/view` serves `200 text/html` with sandbox CSP and `Cache-Control: no-store`. |
| `ui-promote-local-artifact` | `POST /api/ui-resources/promote` persists an HTML artifact served by `GET /api/artifacts/:filename`, and path traversal (`..%2Fescape.html`) returns `403`. |
| `dual-scope-beats-and-session` | Turn-level `lenses` (`over`, `quality`, `open`) reject session-only lenses on `/api/beats/ask`, while `/api/beats/session/ask` runs `decisions` across all finished turns. |
| `session-staleness-and-refresh` | A newer turn marks `session.stale: true`, and the next session ask re-forks cleanly at beat 3. |
| `shell-assets-no-store` | `chat.js` and `beats.js` serve `200` with `Cache-Control: no-store`, tool arg formatting, artifact promotion, and `Session & Beats`. |

## Break it

In [`packages/agent/src/runtime/server.ts`](../../packages/agent/src/runtime/server.ts), revert `extractMessageUiResources(message.details)` to only check `details.uiResources`; `chat-tool-args-and-ui-extracted`, `ui-view-endpoint`, and `ui-promote-local-artifact` immediately fail and `--smoke` exits `1`.
