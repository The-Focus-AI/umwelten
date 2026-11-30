---
title: MCP OAuth and the ui:// round trip
track: tools-ui
status: proposed
tests: An OAuth 2.1 MCP server and RemoteMcpClient keep ui:// views and _meta out of the model's text while preserving them for the user.
needs: [tool-calling]
run:
smoke:
---

# MCP OAuth and the ui:// round trip

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

**Goal:** Exercise an OAuth 2.1 `mcp-serve` Streamable HTTP server (`createMcpServer` / `MemoryStore`) paired with `RemoteMcpClient` (`@modelcontextprotocol/client` 2.x) and inspect the exact split between **concise text sent to the LLM** and **full `ui://` `EmbeddedResource` + `_meta` payloads preserved for the human**.

- **Modes:** Automated offline loopback OAuth 2.1 stub + interactive `RemoteMcpClient` inspector (plus `--live` against any real external MCP URL).
- **Repo Anchors:** [`packages/protocols/src/mcp-serve/server.ts`](../../packages/protocols/src/mcp-serve/server.ts), [`packages/protocols/src/mcp-serve/memory-store.ts`](../../packages/protocols/src/mcp-serve/memory-store.ts), [`packages/protocols/src/mcp/client/remote.ts`](../../packages/protocols/src/mcp/client/remote.ts), [`docs/specs/interfaces/protocols-and-extensions.md`](../../docs/specs/interfaces/protocols-and-extensions.md).

## What it tests

- **`preserve-mcp-ui-embedded-resources`:** Does `RemoteMcpClient.callTool(...)` strip HTML noise from the model-facing text block while preserving `ui://` `EmbeddedResource` payloads and `_meta` in `_uiResources`?
- **OAuth 2.1 PKCE loop:** Does `401` + `WWW-Authenticate` discovery (`/oauth/register`, `/oauth/authorize`, `/oauth/upstream-callback`, `/oauth/token`) flow cleanly end-to-end against `MemoryStore`?
- **Non-interactive discovery safety:** Does `discoverAgentEndpoint` answer `"oauth-required"` cleanly on `401` without accidentally opening a browser auth flow?

## Visual target

```mermaid
sequenceDiagram
    participant Probe as "discoverAgentEndpoint"
    participant Client as "RemoteMcpClient (MCP SDK 2.x)"
    participant Server as "createMcpServer (127.0.0.1:7455)"
    participant Up as "Local Stub OAuth Upstream (:0)"

    Probe->>Server: "POST /mcp (no token)"
    Server-->>Probe: "401 Unauthorized (non-interactive -> oauth-required)"
    Client->>Server: "Dynamic client registration + PKCE authorize"
    Server->>Up: "Upstream OAuth redirect -> code exchange"
    Up-->>Server: "upstream tokens + userId"
    Server-->>Client: "Bearer access_token"
    Client->>Server: "callTool(ui_card)"
    Server-->>Client: "text summary + ui:// EmbeddedResource + _meta"
    Note over Client: "Split: 18-tok text -> LLM, full HTML -> Human UI"
```

Target split-pane terminal/browser inspector:

```text
╔══════════════════════════════════════════════════════════════════════════════╗
║ MCP OAUTH + ui:// ROUND-TRIP LAB · server=http://127.0.0.1:7455              ║
╠══════════════════════════════════════════════════════════════════════════════╣
║ 1. Discovery Probe: kind=mcp  auth=oauth-required (browser NOT launched)     ║
║ 2. OAuth PKCE Grant: client=lab-cli  user=demo-user-1  token=sha256:4a1e..   ║
╠──────────────────────────────────────┬───────────────────────────────────────╣
║ WHAT THE MODEL SEES (text blocks)    │ WHAT THE HUMAN RENDERS (_uiResources) ║
│                                      │                                       │
│ tool: release_readiness_card         │ uri: ui://release/v0.6-card           │
│ text: "Release v0.6 readiness check: │ mimeType: text/html                   │
│   4 passing suites, 1 pending."      │ _meta: { "ui/panel": "summary" }      │
│                                      │                                       │
│ estimated tokens: ~16 tokens         │ rawHtml bytes: 2,418 bytes (0 tokens!)║
╚══════════════════════════════════════┴───────────────────────────────────────┘
```

## Before you build

Confirm `mcp-serve` mount tests and `discoverAgentEndpoint` pass before starting:

```zsh
pnpm exec vitest run packages/protocols/src/
```

## Walkthrough once built

1. **Observe `401` safety during probing:** Run `--probe http://127.0.0.1:7455/mcp` while `--serve` is running and verify discovery immediately reports `oauth-required` with zero interactive prompts.
2. **Test real `RemoteMcpClient` PKCE browser flow:** Connect to `--serve` using a temporary `~/.umwelten` or Safari login flow, authorize via the local upstream stub, and inspect the cached client/token JSON (`0600` permissions).
3. **Measure token savings:** Compare byte size of `_uiResources[0].text` vs. the concise model text returned by `show_dashboard_card`.

## Did the build work?

```zsh
pnpm exec tsx examples/lab-05-mcp-oauth-ui/run.ts --smoke
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --strict --skipLibCheck examples/lab-05-mcp-oauth-ui/run.ts
```

Pass criteria:
- `--smoke` exits `0`, asserting `auth === "oauth-required"`, successful PKCE token issuance, `echo_identity` success, and `_uiResources` + `_meta` preservation in `RemoteMcpClient`.
- Plain text response passed to the model does NOT duplicate raw HTML tags.

Tuning hints if the agent struggles:
- **`McpHttpServer` public URL mismatch on port `0`:** Inspect `packages/protocols/src/mcp-serve/public-url.ts` and pass `getPublicBaseUrl` or use `createMcpServeMount` with an explicit Node `http.createServer` listened on `0` so the OAuth metadata returns the actual bound loopback port (`http://127.0.0.1:<port>`).
- **PKCE redirects:** Have the automated `--smoke` harness follow HTTP `302` redirects manually (`redirect: "manual"`) so it deterministically extracts `code` and `state` without opening a browser.
