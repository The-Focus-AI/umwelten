---
title: Terminal Workbench & Generic /api/terminal WebSocket
track: surfaces
status: learned
tests: serveAgent() boots a generic workbench with terminal (without Habitats traces), streams real interactive shell I/O over WS /api/terminal, strips sensitive host secrets, exits cleanly, and routes nested .../api/terminal paths via attachTerminalWebSocket().
needs: [tool-calling]
run: pnpm exec tsx examples/34-terminal-workbench/run.ts
smoke: pnpm exec tsx examples/34-terminal-workbench/run.ts --smoke
---

# 34 · Terminal Workbench

![Terminal Workbench and generic /api/terminal WebSocket](./preview.png)

Validates the generic `/api/terminal` WebSocket server and `terminal` shell panel inside `@umwelten/agent`, with zero Habitats or Mycel dependencies.

## Usage

```bash
# Offline verification (--smoke)
pnpm exec tsx examples/34-terminal-workbench/run.ts --smoke

# Interactive workbench on http://127.0.0.1:7464/shell/
pnpm exec tsx examples/34-terminal-workbench/run.ts --port 7464
```

## Checks (`--smoke`)

| Check | What it proves |
| --- | --- |
| `shell-has-terminal-no-traces` | `GET /shell/manifest.json` includes `workbench-layout` and `terminal` and excludes `traces`; `GET /shell/components/terminal.js` returns `200`. |
| `terminal-ws-exec` | `WS /api/terminal` executes `pwd -P && echo LAB34_TERM_OK` and streams JSON `output` frames containing the workspace path and `LAB34_TERM_OK`. |
| `terminal-secret-sanitization` | `LAB34_TEST_API_KEY` is stripped by default `envFilter` (`UNSET`), while explicitly allowed `env` (`HTTPS_PROXY`) passes through. |
| `terminal-clean-exit` | Sending `exit 0\n` emits `{ type: "exit", code: 0 }` and closes the socket cleanly. |
| `nested-terminal-upgrade` | `attachTerminalWebSocket()` accepts `/agents/demo/api/terminal`, runs `echo NESTED_LAB34_OK`, and returns `false` on unrelated paths. |
