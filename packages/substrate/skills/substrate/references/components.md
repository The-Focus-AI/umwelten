# Built-In `@umwelten/substrate` Component Catalog (25 Components)

Pass any subset via `builtInComponents` to `createShellHandler()` or `serveAgent({ shell: { builtInComponents: [...] } })`, optionally as `{ id, config }`.

Inspect every component live with theme/density/config controls in the Substrate Gallery (`pnpm run substrate:gallery` or `umwelten substrate gallery`).

## 1. Layouts (3)
- `workbench-layout` — Quiet-by-default 3-rail IDE (`center`, collapsible `left` & `right`, topbar actions, split view, `+` launcher, popovers).
- `bottom-dock-layout` — Full-width stage + resizable bottom drawer drawer persisted in `localStorage`.
- `focus-layout` — Distraction-free centered reader (`940px`) + top pill switcher.

## 2. Conversation & Agent (9)
- `thread-rail` (`left`) — Unified switcher for pinned threads (voice), active/idle `DurableAgent` threads, and historical sessions.
  - Config: `{ title?, actions?, threads?, sessions?, activeId?, endpoint?, sessionsEndpoint?, newEndpoint?, pollMs? }`
  - Events: emits `shell:session-select`, `shell:select`, `shell:thread-refresh`; listens to `shell:thread-refresh`, `shell:session-select`.
- `chat` (`center`) — Full streaming `DurableAgent` chat composer with tool call cards, inline `ui://` iframes, STT mic, and thread reset.
  - Config: `{ title?, autoTitle?, endpoint? }`
- `transcript-view` (`center`) — Lightweight read-only beat stream with `renderMarkdown`, tool tags, inline `topicShift` dividers, and errored-turn banners.
  - Config: `{ title?, sessionTitle?, beats?, endpoint?, selectedBeat? }`
  - Events: emits & listens to `shell:beat-select`; listens to `shell:session-select`.
- `classifier-beats` (`right`) — Fast System 1 session pulse SVG strip (`svgEl`), calibrated probabilities (`is_over`, `topic_shift`, `open_loops`), auto-title, visible error banner + New-thread recovery, and beat Q&A.
  - Config: `{ title?, autoTitle?, beats?, lastError?, endpoint?, classifyEndpoint?, askEndpoint?, newThreadEndpoint? }`
  - Events: emits & listens to `shell:beat-select`; emits `shell:thread-refresh`.
- `approval-gate` (`right`) — HITL approval queue with risk/status filters, args/diff preview, reviewer note, Approve/Reject/Approve-All actions, and quiet topbar badge when in workbench.
  - Config: `{ title?, items?, endpoint?, decisionEndpoint? }`
  - Events: emits `shell:approval-decision`, `shell:notify`.
- `beats` (`right`) — Legacy spec-distill beat timeline & rubric inspector (`GET /api/beats`).
- `traces` (`right`) — Live agent execution spans & tool call trace timeline (`GET /api/traces`).
- `terminal` (`right`) — Interactive xterm.js PTY WebSocket terminal (`/api/terminal`).
- `workspace` (`right`) — File tree & text editor backed by `/api/files`.

## 3. Data & Visualization (9)
- `kpi-strip` (`center`) — Responsive metric tiles with deltas, trend badges, and SVG sparklines.
  - Config: `{ title?, items?: [{ label, value, delta?, trend?, spark? }], endpoint?, pollMs? }`
- `chart-panel` (`center`) — Zero-dependency SVG charts (`type: "line" | "bar" | "distribution"`) with mode switcher and legend.
  - Config: `{ title?, subtitle?, type?, labels?, series?: [{ name, values, color? }], endpoint? }`
- `data-table` (`center`) — Filterable, sortable, CSV-exportable table. Emits `shell:select`.
  - Config: `{ title?, columns, rows?, endpoint?, itemsKey?, exportCsv? }`
- `detail-inspector` (`right`) — Key-value & JSON viewer synced to `shell:select`.
  - Config: `{ title?, initialItem?, autoOpen? }`
- `checklist-panel` (`right`) — Step tracker with `.umw-progress` completion bar, status filters, and click-to-cycle status (`shell:select`).
  - Config: `{ title?, steps?: [{ id?, title, status }], interactive?, endpoint? }`
- `diff-viewer` (`center`) — Unified / Split code diff viewer with file picker, `+N/-M` counts, and Copy Patch.
  - Config: `{ title?, files?: [{ path, additions, deletions, hunks }], mode?, endpoint? }`
- `activity-log` (`right`) — Filterable structured event stream; subscribes to `shell:form-submit`.
- `form-panel` (`right`) — Schema-driven form emitting `shell:form-submit` and/or POSTing to `endpoint`.
- `markdown-doc` (`center`) — Safe Markdown renderer with auto-generated heading TOC and copy button.

## 4. Chrome & Utilities (4)
- `command-palette` (`topbar`) — Global `Cmd/Ctrl+K` launcher across custom `commands` & mounted panels + floating `shell:notify` toast stack.
  - Config: `{ title?, commands?: [{ id, label, group?, shortcut?, targetPanel?, zone? }] }`
- `theme-switcher` (`right`) — Live preset switcher (`5` themes), density switcher (`3` densities), and live `design.md` CSS override tester.
- `connections` (`right`) — Connected MCP/A2A tools, skills, and capabilities panel (`/api/servers`).
- `fleet-connections` (`left`) — Left-rail multi-agent fleet & endpoint status switcher.
