# Habitats Ecosystem Architecture Plan

**Date:** 2026-12-02  
**Status:** Draft (Approved to build locally across feature branches)  
**Scope:** `The-Focus-AI/umwelten`, `The-Focus-AI/habitats-auth-proxy`, `The-Focus-AI/habitats-mycel`, `The-Focus-AI/habitats-gaia`, `combray/habitat-ontology`, `The-Focus-AI/habitats`

---

## 1. The Simplified Layer Cake (Building Blocks vs. Operational Services)

Today, three different places (`habitats-gaia/gaia/agent.ts`, `habitat-ontology/habitat/server.ts`, and `umwelten/examples/_chat/agent.ts`) each hand-roll their own slightly incompatible single-agent server and UI, while both `habitats-gaia` and `habitat-ontology` duplicate MITM proxy wrappers around `umwelten/examples/05-zero-key-agents/proxy.ts`.

Consolidating into four clean repositories separates **reusable building blocks** from **operational services**:

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│  1. BUILDING BLOCKS — The-Focus-AI/umwelten  (published library + CLI)       │
│  No fleet daemon, no Exchange DB, no MITM proxy lab imports.                 │
│                                                                              │
│  • @umwelten/pi         Pi runtime, Mycel HTTP client, Pi session extension  │
│  • @umwelten/sessions   Cross-harness Explorations, beats, search, promotion │
│  • @umwelten/evaluation EvalSuite, PairwiseRanker, Jev calibration           │
│  • @umwelten/protocols  A2A 1.0, MCP 2.x client/server, MCP Skills, OAuth    │
│  • @umwelten/habitat    DurableHabitat + Self-Contained Habitat Runtime      │
│                         (habitat.json loader, git workspace, bwrap sandbox,  │
│                          canonical HTTP/A2A/Host-API server)                 │
│  • @umwelten/substrate  The UMWELTEN SHELL (zero-build ESM shell + standard  │
│                         reusable components: chat, beats, connections,       │
│                         workspace, traces, fleet-connections)                │
└───────────────────────────────────────┬──────────────────────────────────────┘
                                        │
        ┌───────────────────────────────┼───────────────────────────────┐
        ▼                               ▼                               ▼
┌───────────────────┐       ┌───────────────────────┐       ┌───────────────────────┐
│habitats-auth-proxy│       │    habitats-mycel     │       │     habitats-gaia     │
│(zero umwelten dep)│       │                       │       │                       │
│Zero-key egress    │       │LLM Gateway & Tracing: │       │Fleet Manager (Mycel   │
│credential vault:  │       │• Wire-level traces &  │       │dial-in pattern):      │
│• MITM HTTPS proxy │       │  micro-dollar ledger  │       │• Hub (:7420):         │
│• SQLite/env store │       │  across all sessions  │       │  WSS /fleet/connect,  │
│• CA bundle + audit│       │• Commercial Vendors   │       │  Caddy *.domain,      │
│• `auth-proxy up`  │       │• Sub-module:          │       │  auth & A2A/Shell     │
│• `auth-proxy run` │       │  `supplier` (optional │       │  router, Gaia agent   │
│                   │       │  dial-in GPU supply)  │       │• Node (`gaia-node`):  │
│                   │       │• UI: Umwelten Shell   │       │  - `up`: clones git   │
│                   │       │  components           │       │    repos + runs self- │
│                   │       │                       │       │    contained Habitat  │
│                   │       │                       │       │  - `connect`: dials   │
│                   │       │                       │       │    any local Habitat  │
│                   │       │                       │       │    into the fleet     │
│                   │       │                       │       │• UI: Umwelten Shell   │
└─────────┬─────────┘       └───────────┬───────────┘       └───────────┬───────────┘
          │                             │                               │
          └─────────────────────────────┼───────────────────────────────┘
                                        ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  THE HABITATS OPERATING ENVIRONMENT                                          │
│                                                                              │
│  • Any Habitat repo (e.g. habitat-ontology):                                 │
│      git repo + habitat.json + skills/ + optional components/*.js + devenv   │
│      Starts in Pi + Umwelten Shell locally; flips to Gaia with zero rewrite. │
│  • The-Focus-AI/habitats (Multi-user Web UI):                                │
│      Shared rooms attaching live agents from Gaia over A2A + ui:// solo views│
└──────────────────────────────────────────────────────────────────────────────┘
```

### Canonical `74xx` Port Map (Collision-Free)

| Port | Service | Scope |
|---|---|---|
| `7420` | `habitats-gaia` Hub (`HTTP` API, `WSS /fleet/connect`, agent router) | Public behind Caddy (`gaia.<domain>` + `*.<domain>`) |
| `7438` | `habitats-mycel` Exchange (`HTTP` OpenAI API, `WSS /suppliers/connect`, `/account`) | Public behind Caddy on dedicated VM (ADR 0030) |
| `7439` | `habitats-mycel` Supplier `llama-swap` runtime | Loopback on GPU host |
| `7441+` | Managed agent processes on a `gaia-node` (`GAIA_AGENT_PORT_BASE`) | Loopback on node |
| `7453` | `habitats-auth-proxy` MITM egress proxy | Loopback on host |
| `7454` | `habitats-auth-proxy` admin API | Loopback |
| `7460` | `habitat-ontology` Engineering Habitat server | Loopback (exposed to fleet via `gaia-node connect`) |
| `7480` | `habitat-ontology` Omnigraph server | Loopback |

---

## 2. Core Reusable Building Blocks (Inside `umwelten`)

### A. The Self-Contained Habitat Runtime (`@umwelten/habitat`)

One declarative unit driven by a repo's `habitat.json`:

```json
{
  "id": "ontology",
  "name": "Engineering Habitat",
  "model": "mycel:default",
  "instructions": "habitat/INSTRUCTIONS.md",
  "skills": "habitat/skills",
  "readOnly": ["docs", "fixtures", "habitat/skills"],
  "keys": ["mycel"],
  "mcp": [],
  "shell": {
    "components": ["chat", "beats", "connections", "workspace", "traces"],
    "customDir": "habitat/components"
  },
  "app": "scripts/ontology-server"
}
```

`serveHabitat(config)` provides identically in dev and prod:
1. **Workspace + Durability:** Clones or attaches a git repo (owned read/write branch + declared `readOnly` paths), opens `store/habitat.sqlite` + `data/agent.sqlite` (`$DATABASE_PATH`), and calls `harness.resume()` on boot.
2. **Sandboxed Shell (`bwrap`):** Encapsulates `agent-sandbox` / `sandbox-shell` (empty env except `habitats-auth-proxy` proxy vars + `$DATABASE_PATH`, kernel-enforced `readOnly` binds, `habitat.sqlite` hidden from `bash`).
3. **One Canonical HTTP Surface:**
   - `GET /health` & `GET /readyz`
   - `GET /.well-known/agent-card.json` & `POST /a2a` (A2A 1.0 with `ui://` view artifacts)
   - `POST /ask` (Bearer token check via timing-safe SHA-256 digest)
   - `/api/*` — Host API (`GET /api/state`, `POST /api/chat`, `POST /api/chat/new`, `GET /api/beats`, `POST /api/beats/ask`, `GET/POST /api/servers`, `POST /api/skills/approve`, `POST /api/apps/tools/call`, `GET /api/workspace`, `GET /api/audit`, `GET /api/traces`)
   - `/shell/*` — Umwelten Shell via `@umwelten/substrate/serve`
   - `/` — redirects to `/shell/` by default (or proxies to `app` when declared)
4. **Zero-Key Posture:** Never reads vendor keys directly; uses `MYCEL_URL` + placeholder credential routed through `habitats-auth-proxy`.

### B. The Umwelten Shell & Reusable Components (`@umwelten/substrate`)

Promotes `examples/_chat/` into first-class zero-build plain-ESM `ComponentSpec` modules under `packages/substrate/shell/components/`, preserving `SERVING-CONTRACT.md` (`shell:region`, `shell:base`, `./manifest.json`, `./solo/<id>/`):

| Component | Purpose | Endpoints (`shell:base`) |
|---|---|---|
| `chat.js` | Thread list, Markdown stream, compose box, `ui://` sandboxed iframes | `/api/state`, `/api/chat`, `/api/chat/new`, `/api/apps/tools/call` |
| `beats.js` | Deterministic Beat Lens + side-question forks | `/api/beats`, `/api/beats/ask` |
| `connections.js` | Attached MCP/A2A endpoints, OAuth sign-in, MCP skill approval cards | `/api/servers`, `/api/skills/approve` |
| `workspace.js` | Git branch, modified files, commits, `notes/findings.md` | `/api/workspace` |
| `traces.js` | Cross-session Mycel LLM traces/cost + `habitats-auth-proxy` audit | `/api/traces`, `/api/audit` |
| `fleet-connections.js` | Live WebSocket connection status (shared by Gaia Hub & Mycel) | `/api/fleet` or `/api/customer/suppliers` |

Because the Shell uses strictly relative URLs and zero build steps, it works identically locally, over Gaia's reverse WebSocket tunnel, and via `./solo/<id>/` inside `The-Focus-AI/habitats` rooms.

---

## 3. `habitats-mycel` (Tracing First, GPU Supply Second)

- **Core Job — LLM Gateway, Cross-Session Tracing & Metering (`packages/mycel`):**
  - Records `X-Mycel-End-User`, `X-Mycel-Session-Id`, `X-Mycel-Trace-Id`, model, supplier, tokens, micro-dollar charge, latency, and status for every completion across every Habitat session.
  - Exposes `GET /api/traces` for live inspection by any Habitat's `traces.js` Shell tab or Gaia Hub.
  - Supports **NeonStore** (production Exchange VM per ADR 0030), **SqliteStore** (`node:sqlite` for persistent local dev/client perimeters), and **MemoryStore** (tests).
- **Sub-Module — Local GPU Supply (`packages/supplier`):**
  - Lightweight dial-in daemon (`WSS /suppliers/connect`, ADR 0023) with zero Exchange DB imports; uses `@earendil-works/pi-ai` directly instead of `@umwelten/pi`.

---

## 4. `habitats-gaia` Fleet Manager (Mycel Pattern)

Replaces the single-host monolith with two packages mirroring `mycel` + `supplier`:
- **`packages/gaia-hub` (`:7420`):**
  - `WSS /fleet/connect` with Bearer hash auth, `WIRE_VERSION = 1`, `FleetRegistry` in RAM (connected = online, disconnected = offline; stale socket displacement `CLOSE.DISPLACED = 4000`; 30s pings; NO `connected` column in SQLite).
  - Edge router for `Host: <agent-id>.<domain>` (and `/agents/<agent-id>/*`), `GET /internal/caddy-ask`, Bearer/JWKS enforcement, Gaia's own fleet management `DurableHabitat`, and Umwelten Shell (`/shell/`).
- **`packages/gaia-node` (zero Hub DB imports):**
  - **`gaia-node up`** (Managed Linux Host): runs `habitats-auth-proxy`, clones git repos, loads `habitat.json`, spawns `serveHabitat()` inside `bwrap`, handles Hub RPCs (`agent.*`, `key.*`, `audit.recent`).
  - **`gaia-node connect`** (Thin Connector — macOS & Linux): dials out to Hub over `WSS /fleet/connect` and exposes already-running loopback Habitats (e.g., `ontology=http://127.0.0.1:7460`) through the Hub router.
- **`gaia up` (Single-Host Convenience):** Starts `gaia-hub` + auto-provisioned local `gaia-node` + `habitats-auth-proxy` in one command.

---

## 5. Dev → Production Operating Loop

1. **Build by hand locally:** `devenv shell` → iterate with `pi` → `devenv up` → open `http://127.0.0.1:7460/shell/` (Chat, Beats, Connections, Workspace, Traces).
2. **Verify:** Inspect sessions/beats/traces; run `devenv test` (`spec-verify`, `EvalSuite`).
3. **Flip to production (zero code change):**
   - **Mode A (Managed Host):** `gaia agent create <id> --node prod-1 --repo <git-url> --grant mycel,github` → `gaia-node` clones & boots `habitat.json` in `bwrap`.
   - **Mode B (Dial-In Attach):** `gaia-node connect --hub https://gaia.thefocus.ai --agent ontology=http://127.0.0.1:7460` → exposed immediately at `https://ontology.<domain>/`.

---

## 6. Phased Execution Plan

1. **Phase 1 — `The-Focus-AI/habitats-auth-proxy`:** Zero-`umwelten`-dep MITM proxy, SQLite `VaultStore`, admin API, `auth-proxy up|run|key|agent|audit` CLI, `devenv.nix`, `bootstrap/`.
2. **Phase 2 — `The-Focus-AI/umwelten`:** `serveHabitat()` + `habitat.json` + `bwrap` sandbox + Beat Lens in `@umwelten/habitat`; reusable ESM Shell components (`chat`, `beats`, `connections`, `workspace`, `traces`, `fleet-connections`) in `@umwelten/substrate`.
3. **Phase 3 — `The-Focus-AI/habitats-mycel` + Prune `umwelten`:** Extract `packages/mycel`, `packages/supplier`, `apps/mycel-client`, `deploy/mycel`; add `SqliteStore` + `GET /api/traces` + `devenv.nix` + `bootstrap/`; remove Mycel/Supplier from `umwelten`.
4. **Phase 4 — `The-Focus-AI/habitats-gaia`:** Refactor into `packages/gaia-hub` + `packages/gaia-node` (`up` and `connect`), backed by `habitats-auth-proxy` and `serveHabitat()` + Umwelten Shell.
5. **Phase 5 — `habitat-ontology` & `habitats`:** Adopt `habitat.json`, `auth-proxy run`, `serveHabitat()`, and `gaia-node connect` in `habitat-ontology`; wire `habitats` rooms to Gaia Hub.
