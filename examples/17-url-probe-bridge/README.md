---
title: Probe any URL and bridge A2A to MCP
track: tools-ui
status: proposed
tests: One probe classifies any URL as A2A or MCP with its auth scheme, and a thin bridge exposes an A2A habitat as MCP tools with its ui:// views.
needs: [tool-calling]
run:
smoke:
---

# Probe any URL and bridge A2A to MCP

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

**Goal:** Build a single inspector & adapter where pasting *any* URL detects whether it speaks A2A or MCP (plus its capabilities and auth scheme via `discoverAgentEndpoint`), and exposes a thin bridge translating a remote A2A `DurableHabitat` (including `ui://` `DataPart`s) into standard MCP tools.

- **Modes:** Offline mock end-to-end suite (default), loopback web inspector (`--serve --port 7458`), and `--probe <url>` CLI mode for external URLs.
- **Repo Anchors:** [`packages/protocols/src/discovery/discover.ts`](../../packages/protocols/src/discovery/discover.ts), [`packages/protocols/src/mcp-serve/server.ts`](../../packages/protocols/src/mcp-serve/server.ts), [`packages/habitat/src/ui-resources.ts`](../../packages/habitat/src/ui-resources.ts), [`packages/protocols/node_modules/@leocavalcante/pi-a2a/src/client.ts`](../../packages/protocols/node_modules/@leocavalcante/pi-a2a/src/client.ts).

## What it tests

- **Zero-guesswork discovery:** Given arbitrary path-mounted URLs (`/habitats/research`, `/agents/demo/mcp`, `/.well-known/agent-card.json`), does `discoverAgentEndpoint` reliably classify `kind: "a2a" | "mcp"` and `auth: "open" | "bearer" | "oauth-required"`?
- **Protocol translation (`A2A -> MCP`):** How cleanly can a remote A2A agent (long-running task + text + `DataPart` `text/html+mcp`) be wrapped as an MCP tool so any off-the-shelf MCP host (`pi`, Claude Desktop, Cursor) can call it and still receive `ui://` `EmbeddedResource`s?

## Visual target

```mermaid
sequenceDiagram
    participant MCPHost as "MCP Client (RemoteMcpClient)"
    participant Bridge as "MCP <-> A2A Bridge (127.0.0.1:7458)"
    participant Probe as "discoverAgentEndpoint"
    participant A2AAgent as "Remote A2A DurableHabitat"

    Bridge->>Probe: "Probe target URL"
    Probe-->>Bridge: "EndpointCard(kind=a2a, skills=[research], streaming=true)"
    Bridge->>Bridge: "Register MCP tool ask_research"
    MCPHost->>Bridge: "callTool(ask_research, { prompt })"
    Bridge->>A2AAgent: "sendText + waitForTask (Bearer token)"
    A2AAgent-->>Bridge: "Completed Task (text + ui:// DataPart)"
    Bridge-->>MCPHost: "CallToolResult (text + EmbeddedResource ui://)"
```

Target URL Probe & Bridge console / UI card:

```text
╔══════════════════════════════════════════════════════════════════════════════╗
║ UNIVERSAL ENDPOINT PROBE & MCP-A2A BRIDGE · http://127.0.0.1:7458            ║
╠══════════════════════════════════════════════════════════════════════════════╣
│ Paste URL: [ http://127.0.0.1:52910                    ] [Probe] [Bridge]   │
│                                                                              │
│ ┌─ PROBE RESULT ──────────────────────────────────────────────────────────┐  │
│ │ Kind: a2a   Auth: bearer   Streaming: true   Version: 0.6.0             │  │
│ │ Endpoint URL: http://127.0.0.1:52910/a2a                                │  │
│ │ Capabilities (1 skill):                                                 │  │
│ │   • release-auditor — Audits diff & emits ui:// readiness card          │  │
│ └─────────────────────────────────────────────────────────────────────────┘  │
│ ┌─ BRIDGED AS MCP SERVER ─────────────────────────────────────────────────┐  │
│ │ MCP URL: http://127.0.0.1:7458/mcp                                      │  │
│ │ Exposed Tool: ask_release_auditor(message: string)                      │  │
│ │ Last Bridged Call: text=22 chars | _uiResources=1 (ui://audit/card)     │  │
│ └─────────────────────────────────────────────────────────────────────────┘  │
╚══════════════════════════════════════════════════════════════════════════════╝
```

## Before you build

Verify endpoint discovery tests pass first:

```zsh
pnpm exec vitest run packages/protocols/src/discovery/discover.test.ts
```

## Walkthrough once built

1. **Test live URL detection (`--probe`):** Run `--probe` against a `GaiaHost` root (`http://127.0.0.1:7430`), a child Habitat (`http://127.0.0.1:7430/habitats/research`), and Lab 05's MCP server (`http://127.0.0.1:7455/mcp`) and verify every `kind` and `auth` badge.
2. **Test live UI bridge (`--serve`):** Paste a running A2A Habitat URL into `http://127.0.0.1:7458`, mount it as an MCP tool, and inspect the converted `CallToolResult` (`text` vs. `_uiResources`) right in the browser.
3. **Wire the bridge into `pi` (`pi mcp`):** Point a standard Pi session at `http://127.0.0.1:7458/mcp` so `pi` can call a remote A2A Habitat through ordinary MCP tooling without `pi-a2a`.

## Did the build work?

```zsh
pnpm exec tsx examples/lab-08-url-bridge/run.ts --smoke
pnpm exec tsc --noEmit --target ES2022 --module NodeNext --moduleResolution NodeNext --esModuleInterop --strict --skipLibCheck examples/lab-08-url-bridge/run.ts
```

Pass criteria:
- `--smoke` confirms `discoverAgentEndpoint` distinguishes `a2a` vs. `mcp`, the bridge starts cleanly, and `RemoteMcpClient` receives both text and `_uiResources` containing `ui://bridge/report`.

Tuning hints if the agent struggles:
- **`DataPart` shape mismatch from A2A task artifacts:** Check `packages/habitat/src/ui-resources.ts` (`uiResourceToA2APart` and `UI_OUTPUT_MODE = "text/html+mcp"`) to see the exact `part.data` and `part.metadata` properties emitted on completed A2A tasks.
- **`RemoteMcpClient` URL or auth errors on open loopback MCP:** Inspect `packages/protocols/src/mcp/client/remote.ts` to confirm open MCP endpoints connect without triggering OAuth redirect errors.
