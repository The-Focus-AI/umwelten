# Prompt — Terminal Workbench

Build `examples/34-terminal-workbench/run.ts` demonstrating `@umwelten/agent`'s generic `/api/terminal` WebSocket handler and `terminal` workbench panel in isolation.

1. In interactive mode (`--port N`, `--workspace PATH`), boot `serveAgent()` with `DEFAULT_SHELL_COMPONENTS` (which includes `workbench-layout`, `terminal`, `workspace`, `chat` and excludes Habitats' `traces`) and print the `/shell/` URL until `SIGINT`/`SIGTERM`.
2. In `--smoke` mode, run 5 real HTTP/WebSocket checks against a temp workspace + faux model and print `PASS <check>: ...` or `FAIL <check>: ...`:
   - `shell-has-terminal-no-traces`: verify `/shell/manifest.json` and `/shell/components/terminal.js`.
   - `terminal-ws-exec`: connect over Node's built-in `WebSocket` to `/api/terminal` and run `pwd -P && echo LAB34_TERM_OK`.
   - `terminal-secret-sanitization`: set `process.env.LAB34_TEST_API_KEY` and verify it is `UNSET` inside the terminal shell while `HTTPS_PROXY` from `terminal.env` is preserved.
   - `terminal-clean-exit`: send `exit 0\n`, assert `{ type: "exit", code: 0 }`, and verify clean close.
   - `nested-terminal-upgrade`: mount standalone `attachTerminalWebSocket()` on a raw Node HTTP server, verify `/agents/demo/api/terminal` works, and verify unrelated paths return `false`.
3. Clean up temp dirs, servers, and restored env vars in `finally`. Strict ESM TypeScript, no `any`.
