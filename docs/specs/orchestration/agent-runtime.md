---
kind: spec
id: agent-runtime
title: Self-Contained DurableAgent Runtime, Manifests, Jailed Workspace API, and Sandboxed Execution
domain: orchestration
tier: 1
status: active
version: 5
uses:
  - standards/per-speaker-agent-identity@1
---

## Intent

Serve a self-contained `@umwelten/agent` runtime (`serveAgent`, `loadAgentManifest`, `umwelten agent up`) exposing A2A 1.0, Timing-safe Bearer `/ask`, `/api/*` Host APIs (chat, beats, MCP servers/skills, jailed `/api/workspace/*`), `/shell/*` Umwelten Workbench UI, optional bubblewrap sandboxing, managed companion `app` proxying, and extension hooks (`extraApiHandler`, `onUpgrade`).

## Invariants

- **[jailed-workspace-api-boundary]** (*NEVER*): `/api/workspace/file` (`GET` and `PUT`) **NEVER** reads or writes outside `realpath(workspaceDir)` — rejecting empty or absolute paths, `..` traversal segments, null bytes, and escaping or dangling symlinks (`403`), rejecting files exceeding `512 KiB` (`413`), and forbidding any write inside `.git/` (`403`); when `readOnlyWorkspace` is `true`, `PUT /api/workspace/file`, `POST /api/workspace/git/commit`, and `POST /api/workspace/git/push` **NEVER** mutate the workspace (`403`).
- **[zero-secret-sandbox-env]** (*NEVER*): `buildSandboxEnv`, `buildBwrapArgs`, and `createSandboxedShellScript` **NEVER** inherit vendor API keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `GITHUB_TOKEN`, etc.) or expose real `$HOME`, `store/`, or `agent.sqlite` (`-wal`, `-shm`) to the sandboxed shell, passing only allow-listed proxy/locale variables plus explicit `manifest.keys` (`allowEnvKeys`) and overriding `HOME=/tmp/agent-home`.
- **[manifest-instructions-path-jail]** (*NEVER*): `loadAgentManifest` **NEVER** resolves an `instructions` `.md` file path outside the manifest's `rootDir`.

## Anti-Specs

- **[no-raw-path-join-workspace-io]** (*NEVER*): Workspace file endpoints **NEVER** use raw `path.join` without `realpath` + per-component `lstat` symlink verification or allow `.git/` writes.
- **[no-unhandled-upgrade-socket-leak]** (*NEVER*): `serveAgent`'s HTTP `upgrade` dispatcher **NEVER** leaves an unhandled upgrade socket open; whenever `onUpgrade` returns `false` or rejects, the socket is destroyed immediately.

## Acceptance Criteria

- **[agent-manifest-and-cli-up]**: `loadAgentManifest` validates `agent.json` (or custom `manifestFile`) via `AgentManifestSchema`, resolves relative `.md` instructions, `readOnly` paths, `skills` directories, and `shell.customDir`, and `umwelten agent up` starts `serveAgent` on port `7460` (configurable) serving `/health`, `/readyz`, `/a2a`, `/api/*`, and `/shell/`.
- **[bearer-auth-and-loopback-ask]**: `POST /ask` verifies Bearer tokens via SHA-256 `timingSafeEqual` and permits unauthenticated loopback requests only when `allowUnauthenticatedLoopback` is true and `x-forwarded-for` is absent; `/readyz` returns `503` when closing or when a managed `app` subprocess has exited.
- **[workspace-files-and-git-endpoints]**: `GET /api/workspace/files` walks `workspaceDir` skipping `.git`, `node_modules`, and symlinks (capped at `1000` entries), while `GET/PUT /api/workspace/file`, `GET /api/workspace/git/diff`, `POST /api/workspace/git/commit`, and `POST /api/workspace/git/push` operate on `workspaceDir` and obey `readOnlyWorkspace`.
- **[api-and-upgrade-extensibility-hooks]**: `serveAgent` delegates unmatched `/api/*` requests to `extraApiHandler` before returning `404`, routes HTTP `upgrade` requests through `onUpgrade` (e.g. WebSocket `/api/terminal`), exposes `server` (`=== httpServer`), and reverse-proxies `/` to a managed `app` subprocess on `$PORT` while keeping `/shell/*` active (disabling `workbench-layout` whenever `custom:layout` is present, ADR 0034).
- **[two-scope-beat-and-session-introspection]**: `createBeatLens` separates single-turn evaluation (`BEAT_LENSES`: `over`, `quality`, `open` via `POST /api/beats/ask`) from whole-session `spec-distill` introspection across the entire conversation (`SESSION_LENSES`: `intent`, `decisions`, `rules`, `ogis`, `distill` via `POST /api/beats/session/ask`), injecting active workspace `docs/standards/` and `docs/specs/` context into session forks and marking cached session snapshots stale when newer turns complete.
- **[ui-resource-view-and-artifact-promotion]**: `transcript()` extracts direct `AgentUIResource` `details` objects from `publish_ui_resource` alongside `details.uiResources` arrays; `/api/ui-resources` lists emitted views, `/api/ui-resources/view` serves sandboxed `text/html` (`Cache-Control: no-store`), `/api/ui-resources/promote` writes dated HTML artifacts (plus optional `@the-focus-ai/artifacts` publish), and `GET /api/artifacts/:filename` enforces strict filename validation (`403` on path traversal).
- **[generic-terminal-websocket]**: `attachTerminalWebSocket` serves interactive resizable PTY shells (`TIOCSWINSZ` + `SIGWINCH` via Python `pty.openpty()` bridge with `script`/pipe fallbacks, UTF-8 `StringDecoder`, initial `?cols=&rows=` query dims, `ready` handshake, and `resize`/`signal`/`input` frames) on `/api/terminal` and nested `.../api/terminal` paths (returning `false` on unrelated paths), strips sensitive host variables (`/(?:^|_)(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL)$/i`) by default while passing allow-listed proxy/CA/locale env vars, and `serveAgent()` includes `terminal` in `DEFAULT_SHELL_COMPONENTS` (without `traces`).
- **[local-outbound-mcp-server]**: `createAgentMcpHandler` exposes Streamable HTTP `/mcp` with `ask`, registered domain tools (forwarding `ui://` embedded resources), and workspace skills behind timing-safe Bearer SHA-256 authentication, `excludeTools` filtering, and `mcpServer: false` opt-out (`404`).
- **[live-generation-and-openai-sse]**: `observeLiveGeneration` streams `pi.live` deltas with `queueMicrotask` dispatch and trailing committed `AssistantEntry` tail flushes while `hasRunningTool` detects active `ToolSlot`s; `createOpenAiCompletionsHandler` serves OpenAI-compatible `POST /api/v1/chat/completions` (`stream: true` SSE and `stream: false` JSON) and performs tool-safe disconnect handling (aborting text generation while preserving running durable tools).

## World Assumptions

- **[bwrap-linux-namespace-availability]**: `isBwrapAvailable()` enables `bwrap` `--unshare-pid` / `--ro-bind / /` isolation on Linux hosts where `bwrap --version` exits `0`, falling back to `env -i` + `createRepoScopeExtension` on non-Linux hosts such as macOS (if Linux `bwrap` lacks user-namespace permissions, sandboxed tool calls fail at spawn time).

## Oracles

- **[agent-runtime-suite-oracle]**: `pnpm --filter @umwelten/agent test` (including `packages/agent/src/runtime/server.test.ts`, `terminal.test.ts`, `beats.test.ts`, `live.test.ts`, and `openai-compat.test.ts`), `pnpm --filter @umwelten/cli test` (`packages/cli/src/cli.test.ts`), `examples/34-terminal-workbench/run.ts --smoke`, and `examples/35-local-mcp-server/run.ts --smoke` verify `loadAgentManifest` traversal rejection, `bwrap` arg/env isolation, Bearer SHA-256 `/ask` and `/mcp` auth, jailed `/api/workspace/*` (`403`/`404`/`413`), `readOnlyWorkspace`, `extraApiHandler`, `onUpgrade`, `/api/terminal` PTY/resize/UTF-8/secret sanitization, `createAgentMcpHandler`, `observeLiveGeneration`, `createOpenAiCompletionsHandler`, `custom:layout` override, managed `app` proxying, dual-scope beat & whole-session `spec-distill` introspection, and `umwelten agent up` CLI registration.
