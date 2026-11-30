# Prompt

```text
Build a self-contained lab prototype under `examples/lab-10-agent-operable-ui/` that measures how an agent can operate a `ui://` MCP App it sent: by the app pushing state, by the host calling tools the app registered, or by browser-style clicking.

Read these first and match their exact types and invariants:
- `examples/18-agent-operable-ui/README.md` (this lab)
- `docs/specs/interfaces/protocols-and-extensions.md` (preserve-mcp-ui-embedded-resources)
- `packages/habitat/src/ui-resources.ts` (`buildHabitatUIResource`)
- `packages/protocols/src/mcp-serve/server.ts`, `packages/protocols/src/mcp-serve/types.ts`
- `examples/13-ui-views-from-tools/FINDINGS.md` and `examples/15-mcp-oauth-ui-roundtrip/README.md` (sandbox and token-split rules)
- `examples/_chat/ui/index.html` (how the chat client already hosts views: JSON-RPC over `postMessage`, `ui/initialize`, view → server `tools/call`) and `examples/14-two-way-mcp-app/server.ts`
- The `.d.ts` files of `@modelcontextprotocol/ext-apps` (`App`, `AppBridge`, `PostMessageTransport`), and `@ui-sdk/web` / `@ui-sdk/web/agent` (`createParts`, `createAgent`, `agentTools`). Install the `ui-sdk` skill (`npx skills@latest add vercel-labs/ui --skill ui-sdk`) and follow its build-interface and agent-ready references for the form. Don't read compiled `dist/*.js`.

Requirements:
1. The app (`app/settings.html`, bundled to one inline HTML string with esbuild): a project settings form built only from UI SDK web components — Field + Input "Project name", Select "Visibility", a members list with a per-row Select "Role for <name>" and a per-row Menu "Actions for <name>" whose "Remove member" item opens an AlertDialog whose confirm button is "Remove forever" with `data-agent-confirm="Removes <name> from the project"`, an Accordion of Switches ("Email: Deploy failures", "Email: Weekly digest", "Slack: …"), and a "Save" Button. Same fields and labels as UI SDK's `benchmarks/agent/src/settings.ts`. Every control has a unique accessible name.
2. Inside the app, connect `new App(...)` over `PostMessageTransport` and declare the `tools` capability. Create one `createAgent({ allow })` bridge and register `snapshot`, `query`, `act` with `app.registerTool`, using the names, descriptions and input schemas from `agentTools` verbatim; each handler calls the matching `agent` method and returns its result as JSON text. `allow` asks the host (a `ui/message` or a custom request) when `step.confirm` is set, and resolves with the person's answer. The app also pushes its full state with `ui/update-model-context` after every change (Mode A). On Save it posts the saved values to the host exactly once.
3. The MCP side: a `createMcpServer` instance on 127.0.0.1 with one tool `project_settings_card` that returns a one-sentence text summary plus `buildHabitatUIResource({ uri: "ui://lab10/settings", html })`.
4. The host (`host.ts`, a small server on 127.0.0.1:7456 serving `host.html`): renders the resource in an iframe it creates itself, connected to an `AppBridge` (ext-apps 2.x, `PostMessageTransport`) the host owns, sandboxed with `allow-scripts` only (never with `allow-same-origin`). It shows the task checklist, the scorecard, the app's onValueChange log (every entry with its `source`), and Approve / Refuse buttons for confirm requests. Approval records the speaker id (`demo-user-1` offline).
5. An agent runner (`run.ts`) with three modes that run the same task (rename to Atlas, visibility Internal, Priya Shah admin, remove Tom Becker and confirm, Email Deploy failures on, Weekly digest off, Slack untouched, save):
   - `--mode push`: the model gets only the pushed context and no way to act; record that the task can't complete.
   - `--mode pull`: the model's tools are the three app tools, routed through `bridge.callTool`.
   - `--mode click`: the model's tools are Playwright accessibility snapshot / click / type / press on the iframe.
   Default to `fauxProvider` with a scripted, realistic tool-call sequence per mode; `--live --model <provider:model>` uses a real model with the same system prompt for every mode. Count tool calls, characters returned by tools, and wall time per mode. A run is correct when the app saved once with exactly those values.
6. `--smoke`: launches Chromium headless, runs all three modes offline, and asserts: pull mode is correct with ≤ 3 tool calls; click mode is correct; push mode is reported as unable to act; the remove step was refused without approval and succeeded after Approve; every agent change in the log has `source: "agent"`; the model-facing text never contains the app's HTML. Prints the scorecard as a table and exits 0.
7. `--serve`: starts host + MCP server for manual use. Bind everything to 127.0.0.1, keep scratch state in `mkdtemp`, clean up in `finally`, no `any`, strict `tsc --noEmit` clean.
```
