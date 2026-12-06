# MCP skills chat

Reference fixtures and end-to-end tests for MCP skills (`io.modelcontextprotocol/skills`, protocol `2026-07-28`), MCP Apps (`ui://`), and `serveAgent()` from `@umwelten/agent`.

The bespoke chat host and UI (`agent.ts`, `beats.ts`, `chat-ui.ts`, `ui/`) have been folded into `@umwelten/agent` (`serveAgent()`) and `@umwelten/substrate` (`/shell/`).

| File | Role |
| :--- | :--- |
| `skill-server.ts` (`:7701`) | Standalone MCP skill server serving `skills/` and sample tools/views. No model, no agent. |
| `skills/` | Sample skill fixtures (`haiku`, `incident-triage`, `release-notes`). |
| `demo-model.ts` | Deterministic offline model for running MCP-skills e2e tests without API keys. |
| `e2e.ts` | End-to-end check driving `skill-server.ts` + `serveAgent()` (`env: "local"`, `demo-model.ts`). |
| `focus-skills-e2e.ts` | End-to-end OAuth DCR + PKCE check driving `apps/focus-skills` + `serveAgent()`. |
| `conformance.sh` | Official MCP conformance scenarios against `:7701`. |

```bash
pnpm tsx examples/_chat/skill-server.ts --port 7701

pnpm run demo:mcp-skills               # e2e check against serveAgent()
pnpm run demo:focus-skills             # OAuth DCR + PKCE e2e against apps/focus-skills
pnpm run demo:mcp-skills:conformance   # official conformance scenarios against :7701
```

## What `serveAgent()` provides

| Step | Who | Protocol |
| :--- | :--- | :--- |
| Connect by URL | `discoverAgentEndpoint` → `RemoteMcpClient` | `server/discover` (2026-07-28), `tools/list`, `skills/list` |
| Catalog | `McpSkillHost` → `skills` prompt section | name, description, origin only; nothing is read |
| Model wants a skill | `skill_load("label/name")` parks on approval | approval card shows the manifest hash + files |
| Approve | `McpSkillApprovalSignal` → verified `resources/read` | size, digest, frontmatter checked; content wrapped `<mcp-skill origin="mcp:label">` |
| Supporting files | `skill_read` | only manifest files, only from the skill's own server |
| Skill wants to run code | `bash` parks on a per-call approval while any MCP skill is active | `allowed-tools` is ignored |
| Server changes a file | refresh → manifest hash differs → approval revoked | next load asks again |
| Tool returns custom UI | `ui://` embedded resource kept in result `details`, not sent to the model | `/shell/` renders it inline in a sandboxed iframe |
| View talks back (MCP Apps) | `/shell/` handles `ui/initialize`; `tools/call` goes to `POST /api/apps/tools/call` | app-only tools (`_meta.ui.visibility: ["app"]`) never offered to the model |
| New chat | `POST /api/chat/new` | fresh conversation; approvals and connections stay, active skills reset |
| Ask about a beat | `/shell/` Beats tab → `POST /api/beats/ask` (`packages/agent/src/runtime/beats.ts`) | a lens (`over`, `quality`, `open`) or free question about a finished beat runs on one fork per beat made at its answer with `tools: []` ([Lab 28](../28-beat-lens-in-chat/)) |

Skill identity is `(server label, uri)`. Two servers can both serve `skill://deploy/SKILL.md`; they are different skills, addressed as `alpha/deploy` and `beta/deploy`. A bare name works only when it is unique across every origin.

## A2A agent skills vs MCP skills

- An **A2A agent skill** (agent card `skills[]`) says what an agent can do for you. It has no content.
- An **MCP skill** is a `SKILL.md` package with a digest manifest that a host may load into its own model's context.

An Agent's A2A card may advertise the MCP skills it **serves** (`createA2ASurface({ servedMcpSkills })`), as agent skills with `id: "mcp-skill:<SKILL.md uri>"` and tag `mcp-skill`. It never advertises MCP skills it has **loaded** from elsewhere: those are per-conversation, approval-bound, third-party content.

## Pointing it at the standards skill server

```bash
pnpm tsx examples/_chat/skill-server.ts --port 7703 --skills ../standards/skills --name standards
```

Then connect `http://127.0.0.1:7703/mcp` as `standards` in `/shell/`'s **Connections** panel or via `POST /api/servers`.
