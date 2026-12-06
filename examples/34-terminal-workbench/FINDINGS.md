# Findings — Lab 34: Terminal Workbench & Generic `/api/terminal` WebSocket

1. **Generic Shell Defaults Without Habitats Traces:** `serveAgent()` includes `terminal` in `DEFAULT_SHELL_COMPONENTS` while excluding `traces`, so generic workbenches boot an interactive terminal cleanly with zero Habitats or Mycel coupling.
2. **Environment Secret Sanitization:** `attachTerminalWebSocket()` strips sensitive host variables matching `/(?:^|_)(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL)$/i` by default (`LAB34_TEST_API_KEY=UNSET`) while passing through explicit allowlisted proxy/runtime env (`HTTPS_PROXY`, `NODE_USE_ENV_PROXY`).
3. **Nested Route & Clean Exit Handling:** `handleUpgrade()` matches both `/api/terminal` and nested `.../api/terminal` paths (such as `/agents/demo/api/terminal`) while returning `false` on unrelated paths, and interactive shells exit cleanly (`{ type: "exit", code: 0 }`) on `exit 0`.
