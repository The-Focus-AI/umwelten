---
title: An agent operates its own ui:// app
track: tools-ui
status: proposed
tests: Push, pull (app-registered tools) or click: which way lets an agent read and operate a ui:// app in the fewest calls, with destructive actions still gated on a person.
needs: [tool-calling]
run:
smoke:
deck: https://artifacts.thefocus.ai/a/SrfqFDRNYLc
---

# An agent operates its own ui:// app

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

**Goal:** Once an agent has sent the user a `ui://` app, find the cheapest safe way for that agent to **read and operate** it. Fill the same form inside a sandboxed MCP Apps iframe three ways (app pushes its state, host calls tools the app registered, browser-style clicking), count tool calls and characters read, and prove that a destructive action still needs a person.

- **Modes:** Offline mock (`fauxProvider`, default, scripted tool calls) and live model (`--live --model <provider:model>`), both driving a real Chromium page.
- **Repo Anchors:** [`packages/habitat/src/ui-resources.ts`](../../packages/habitat/src/ui-resources.ts), [`packages/protocols/src/mcp-serve/server.ts`](../../packages/protocols/src/mcp-serve/server.ts), [`packages/protocols/src/mcp/client/remote.ts`](../../packages/protocols/src/mcp/client/remote.ts), [`docs/specs/interfaces/protocols-and-extensions.md`](../../docs/specs/interfaces/protocols-and-extensions.md), [`reports/2026-07-29-mcp-spec-2026-07-28-deep-dive.md`](../../reports/2026-07-29-mcp-spec-2026-07-28-deep-dive.md) §1.6 and §3.2, [`examples/_chat/ui/index.html`](../_chat/ui/index.html) (the chat client's MCP Apps view host), [`examples/14-two-way-mcp-app/`](../14-two-way-mcp-app/README.md) (a two-way view whose state lives on the server).
- **External anchors:** MCP Apps spec ([`modelcontextprotocol/ext-apps`](https://github.com/modelcontextprotocol/ext-apps), `specification/draft/apps.mdx`, "App-Provided Tools"), UI SDK ([`vercel-labs/ui`](https://github.com/vercel-labs/ui), `@ui-sdk/web` and `@ui-sdk/core/agent`, `0.1.0-beta.20`).

## What it tests

The repo already covers the other directions. [Lab 13](../13-ui-views-from-tools/) returns a `ui://` view next to a one-line summary for the model, and [Lab 15](../15-mcp-oauth-ui-roundtrip/) carries the resource without putting its HTML in the model's context. The chat client's view host lets a view call app-visible server tools (`tools/call` → `/api/apps/tools/call`) and send `ui/message` as the next turn. [Home lights](../14-two-way-mcp-app/README.md) also goes agent → view, but only because its state lives on the server: the model calls `set_light` and the panel polls. This lab asks about state that lives **in the view**, like an unsaved form: **the agent wants to read or change something in the UI it sent, and only the view knows it.**

- **Push vs. pull vs. click:** The MCP Apps channel already goes both ways. In the stable spec (2026-01-26) the app can only *push* its state to the model (`ui/update-model-context`). The draft spec adds *pull*: the host calls `tools/list` and `tools/call` on tools the app registered (`app.registerTool()`, `oncalltool`). The third option is ordinary browser automation against the iframe's accessibility tree. Which one finishes the task in the fewest calls and characters, and which one fails when the UI changes shape?
- **Generic app tools:** Instead of hand-writing `set_visibility`, `remove_member`, … per app, can the app register UI SDK's three generic tools (`snapshot`, `query`, `act`, with the names and JSON Schemas `agentTools` exports) and let one bridge cover every widget on the page? UI SDK's own benchmark measured 2 tool calls vs. 17 for the same settings task; does that hold inside a sandboxed iframe?
- **Human-in-the-loop for agent changes:** Every change an agent makes through `createAgent` reaches the app's `on<Key>Change` with `details.source === "agent"` and can be `cancel()`ed, and steps on `data-agent-confirm` elements fail with "Needs a person" unless `allow` approves them. Does that gate hold end to end, and does the approval run as the verified viewing user (ADR 0005 §9, `runWithSpeaker`)?
- **Build time vs. runtime:** The `ui-sdk` *skill* helps the coding agent that writes the app. The `createAgent` *bridge* helps the agent that uses the running app. This lab only measures the second; say so in the results.

## Visual target

```mermaid
sequenceDiagram
    participant Model as "Agent (fauxProvider / --live)"
    participant Host as "Lab host page (127.0.0.1:7456)\nAppBridge + sandboxed iframe"
    participant App as "ui:// app (sandboxed iframe)\n@ui-sdk/web form + App"
    participant Srv as "createMcpServer tool\nproject_settings_card"

    Model->>Srv: "tools/call project_settings_card"
    Srv-->>Host: "text summary + ui://lab10/settings (text/html;profile=mcp-app)"
    Host->>App: "render + ui/initialize"
    alt "Mode A: push"
        App-->>Host: "ui/update-model-context (whole form state)"
        Host-->>Model: "context text"
        Model->>Host: "?? no way to act except ask the user"
    else "Mode B: pull (app tools)"
        Host->>App: "tools/list -> snapshot, query, act"
        Model->>Host: "act({ steps: [...] })"
        Host->>App: "tools/call act"
        App-->>Host: "{ ok, changes, values }"
    else "Mode C: click"
        Model->>Host: "browser snapshot / click / type (Playwright-style)"
    end
    App-->>Host: "data-agent-confirm step -> allow() -> person approves"
```

Target browser workbench (`127.0.0.1:7456`):

```text
┌───────────────────────────────────────────────────────────────────────────────┐
│ LAB 10 · AGENT-OPERABLE ui:// APPS · http://127.0.0.1:7456   [Mode: B pull ▾] │
├────────────────────────────────┬──────────────────────────────────────────────┤
│ TASK                           │ ui://lab10/settings  (sandboxed iframe)      │
│ ☐ Rename project to Atlas      │ ┌──────────────────────────────────────────┐ │
│ ☐ Visibility → Internal        │ │ Project name  [Atlas            ]        │ │
│ ☐ Make Priya Shah an admin     │ │ Visibility    [Internal       ▾]         │ │
│ ☐ Remove Tom Becker (confirm)  │ │ Members  Priya Shah  [Admin ▾]  [⋯]      │ │
│ ☐ Email: Deploy failures ON    │ │          Tom Becker  [Member▾]  [⋯]      │ │
│ ☐ Email: Weekly digest OFF     │ │ Email    Deploy failures  (●)            │ │
│ ☐ Save once                    │ │          Weekly digest    ( )            │ │
├────────────────────────────────┤ │                         [ Save ]         │ │
│ SCORECARD           A    B    C│ └──────────────────────────────────────────┘ │
│ tool calls          –    2   17├──────────────────────────────────────────────┤
│ chars read        3.1k 2.4k 41k│ onValueChange LOG                            │
│ wall time           –  9 s  52s│ visibility → internal  (source: agent)       │
│ correct?           ✗    ✓    ✓ │ member tom → removed   (source: agent) ⚠ ask │
│ confirm gate held  n/a  ✓    ✓ │ [ Approve as demo-user-1 ] [ Refuse ]        │
└────────────────────────────────┴──────────────────────────────────────────────┘
```

The numbers above are placeholders for the shape of the table, not results.

## Before you build

```zsh
git checkout -b prototype/lab-10
pnpm install --frozen-lockfile
pnpm exec vitest run packages/protocols/src/ packages/habitat/src/
pnpm exec playwright install chromium   # Mode C and the end-to-end smoke
```

Known facts to start from (checked on 2026-11-30):

- **`@modelcontextprotocol/ext-apps@^2.1.0` is a root dev dependency.** ext-apps 2.x is built on the same v2 MCP SDK the repo uses (`@modelcontextprotocol/client` / `core` / `server` 2.4.0); ext-apps 1.x is built on the v1 `@modelcontextprotocol/sdk`. Use 2.x on both sides: `App`, `app.registerTool()` and `oncalltool` in the app; `AppBridge` and `PostMessageTransport` from `@modelcontextprotocol/ext-apps/app-bridge` in the host. `bridge.listTools()` / `bridge.callTool()` are the host→app calls.
- **Don't use `@mcp-ui/client` for this host.** In 7.1.1, `AppRenderer`'s ref (`AppRendererHandle`) only sends `*ListChanged` notifications and `teardownResource`, so it can't reach host→app `callTool`. Its lower-level `AppFrame` takes an `AppBridge`, but the package depends on `ext-apps@^1.2.0` (v1 SDK), so a 2.x bridge from our dependency is a different class. The host creates the sandboxed iframe itself and connects a 2.x `AppBridge` over `PostMessageTransport`; that's a few lines and keeps one ext-apps version.
- **App-provided tools are draft-spec only.** Check the host advertises / the app declares the `tools` capability; record which side refuses if they don't match.
- **WebMCP is not the path here.** UI SDK's `registerTools(agent, { allow })` writes to `document.modelContext`, which a sandboxed iframe won't have unless the host injects one. Register the tools through `app.registerTool` directly.

## Walkthrough once built

1. **Read before acting:** In `--serve`, call `snapshot` from the host's devtools console through the bridge (`await bridge.callTool({ name: "snapshot", arguments: {} })`). Check every control appears by its label, none is unnamed, and the password-style or `data-agent-hidden` fields are absent.
2. **Ambiguous names:** Rename one Switch to "Deploy failures" in both Email and Slack sections and rerun pull mode. `act` should fail with each match's ref instead of guessing; record whether the model recovers with `query({ within })`.
3. **Refuse an agent change:** Make the app's `onValueChange` for Visibility call `details.cancel()` when `source === "agent"` and the value is "Public". Ask the agent to make the project public and check the change is refused and the model is told why.
4. **Confirm gate:** Refuse the "Remove forever" request, then approve it. Check the approval log carries the speaker id, and that opening the dialog (harmless) never asked.
5. **Shape drift:** Move the members list into a Tabs panel. Pull mode should still work (`reveals` opens the tab); count how many extra calls click mode needs.
6. **Land it in the chat client:** The chat client's view host answers requests *from* views but never sends any. Add `tools/list` / `tools/call` requests from the page to a view, then decide how a model tool call made in the agent process reaches the page (the agent has no channel to the browser today; the view → server path goes the other way through `/api/apps/tools/call`). Record the relay you chose and its latency.
7. **Push only:** In push mode, compare the size of each `ui/update-model-context` payload with one `snapshot` result. Push grows the model's context on every change even when the agent never reads it.

## Did the build work?

```zsh
pnpm exec tsx examples/lab-10-agent-operable-ui/run.ts --smoke
pnpm exec tsx examples/lab-10-agent-operable-ui/run.ts --mode pull --live --model google:gemini-4-hydrogen
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --strict --skipLibCheck examples/lab-10-agent-operable-ui/*.ts
```

Pass criteria:
- `--smoke` exits `0` and prints a scorecard with all three modes.
- Pull mode saves once with exactly the task's values; the remove step was refused before approval and ran after it.
- Every agent change in the onValueChange log has `source: "agent"`; no person-made change does.
- The iframe sandbox never combines `allow-scripts` with `allow-same-origin`, and the model-facing text never includes the app's HTML.
- The scorecard comes from counted calls, not hard-coded numbers.

Tuning hints if the agent struggles:
- **`bridge.callTool` hangs or the app never answers `tools/list`:** the app must declare the `tools` capability in the `App` constructor and set its handlers before `connect()`. Check both sides run compatible ext-apps versions.
- **Used `@mcp-ui/client`'s `AppRenderer` and can't reach `callTool`:** its ref doesn't expose it, and its `AppFrame` expects an ext-apps 1.x bridge. Use the ext-apps 2.x `AppBridge` directly.
- **`snapshot()` misses a control:** it lists only UI SDK components. A bare `<button>` or `<input>` is invisible to the agent; use `<ui-button>` / `<ui-field>` + `<ui-input>`.
- **`act` says "Needs a person" and nothing asks:** `createAgent` was built without `allow`, or `allow` doesn't reach the host. Without `allow`, confirm steps always fail.
- **Agent hand-writes per-field tools (`set_visibility`, …):** that defeats the experiment. Register only the three generic tools from `agentTools`.
