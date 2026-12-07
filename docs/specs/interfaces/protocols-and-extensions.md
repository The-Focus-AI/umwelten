---
kind: spec
id: protocols-and-extensions
title: A2A, MCP Client/Server, MCP Skills, CLI Bundle, and Installable Pi Extensions
layer: interfaces
domain: interfaces
tier: 1
status: active
version: 10
uses:
  - standards/portable-agent-skills@1
  - standards/per-speaker-agent-identity@1
---

## Intent

Expose Umwelten capabilities through standard network protocols (A2A v1.0, OAuth 2.1 MCP server and MCP client on the official `@modelcontextprotocol/server` / `@modelcontextprotocol/client` SDK 2.x speaking protocol revision `2026-07-28` with the 2025-era fallback, and the MCP Skills extension `io.modelcontextprotocol/skills`), the `umwelten` CLI binary, and an installable `@umwelten/pi` extension package (`pi-package`) that works inside both the `pi` CLI and `pi-durable`.

## Invariants

- **[preserve-mcp-ui-embedded-resources]** (*NEVER*): `RemoteMcpClient` (built on `@modelcontextprotocol/client` 2.x) **NEVER** strips `ui://` `EmbeddedResource` payloads or `_meta` from `callTool` results; UI resources pass through `_uiResources` while concise text goes to the model, and the Agent bridge (`bridgeMcpClientToExtension`) keeps them in the tool result `details` (`uiResources`) for the host UI, out of the model-facing text.
- **[no-custom-mcp-jsonrpc-client]** (*NEVER*): `@umwelten/protocols` **NEVER** maintains a hand-rolled JSON-RPC MCP client, server, or custom stdio/HTTP transport; MCP clients (`RemoteMcpClient`, `discoverAgentEndpoint`) delegate to the official `@modelcontextprotocol/client` 2.x (`Client`, `StreamableHTTPClientTransport`, `SkillsClient`), and `mcp-serve` delegates to `@modelcontextprotocol/server` 2.x (`McpServer`, `createMcpHandler`) via `@modelcontextprotocol/node` (`toNodeHandler`). `@earendil-works/pi-mcp` is not used for MCP client work.
- **[mcp-skill-identity-is-server-and-uri]** (*NEVER*): The host **NEVER** keys an MCP skill's registry entry, approval, active state, or model-facing address on its `name` or `uri` alone; identity is `(serverLabel, uri)` where `serverLabel` is host-assigned (never the server's self-reported `serverInfo.name`), and a bare name resolves only when unique across every origin including local filesystem skills.
- **[mcp-skill-approval-bound-to-manifest]** (*NEVER*): An MCP skill's content **NEVER** enters model context without a user approval bound to its full `{uri, digest}` manifest (`manifestHash`); any listed or fetched entry with a different set revokes the stored approval and asks again, and every file read is verified (size, digest, and `SKILL.md` frontmatter) against the held entry.
- **[mcp-skill-no-implicit-grants]** (*NEVER*): MCP-served skills **NEVER** widen permissions: `allowed-tools` is recorded and ignored, content is wrapped `<mcp-skill origin="mcp:<label>">` as untrusted, `skill_read` reads only manifest files from the skill's own server, and code-execution tools (`bash`, `codemode`) park on per-call user approval while any MCP skill is active in the conversation.
- **[mcp-skill-state-outside-discovery-paths]** (*NEVER*): MCP skill approvals or cached content are **NEVER** written below a filesystem skill-discovery directory (`.agents/skills`, `.claude/skills`, `.pi/skills`, …), where trusted local skills live.
- **[self-contained-published-cli]** (*NEVER*): Building `packages/umwelten` (`pnpm -r build`) **NEVER** leaves unresolved workspace imports or CJS dynamic-require crashes in `dist/cli/entry.js --help`.

## Acceptance Criteria

- **[durable-a2a-v1-endpoint]**: Mounting `DurableAgent.createA2ASurface()` (`@leocavalcante/pi-a2a/durable`) serves `GET /.well-known/agent-card.json` and `POST /a2a` (`A2A-Version: 1.0`), deduplicating retries by `messageId` and returning committed task artifacts.
- **[mcp-2026-07-28-negotiation]**: `RemoteMcpClient` and `discoverAgentEndpoint` negotiate `2026-07-28` via `server/discover` against an SDK 2.x server (including an authenticated `createMcpServeMount`) and fall back to `initialize` for 2025-era servers; `discoverAgentEndpoint` tags capabilities `mcp-tool`, `mcp-skill`, or `a2a-skill`, takes an A2A 1.0 card's endpoint from its JSON-RPC `supportedInterfaces` entry, and labels an MCP server that answers 401 `oauth-required` only when it advertises OAuth (`resource_metadata` or protected-resource metadata), otherwise `bearer` (D-30).
- **[mcp-skills-server-and-host]**: `createMcpServer` / `createMcpServeMount` accept a `SkillsExtension` (`loadSkills(dir)`), and `McpSkillHost` lists skills lazily (no `resources/read` before load), rejects unlisted/size/digest/frontmatter mismatches, and revokes approval on manifest change.
- **[mcp-skills-in-durable-harness]**: `createMcpSkillsExtension` renders a stable `skills` prompt section (name, description, origin), parks `skill_load` on `McpSkillApprovalSignal` keyed by manifest hash, records active skills in `ActiveMcpSkillsDoc` (`fork: "current"`), and gates code-execution tools while a skill is active.
- **[a2a-advertises-served-mcp-skills-only]**: An Agent's A2A card advertises MCP skills it **serves** as agent skills with `id: "mcp-skill:<SKILL.md uri>"` and tag `mcp-skill` (`createA2ASurface({ servedMcpSkills })`), and never advertises MCP skills it has **loaded** from other servers.
- **[mcp-serve-request-metering]**: `/mcp` accepts only unexpired **access** tokens as bearers (never refresh tokens), and `McpServeConfig.onRequest` reports every authenticated JSON-RPC request (user, OAuth client, method, params, and `clientInfo` from `_meta["io.modelcontextprotocol/clientInfo"]` or `initialize`) before serving it. `apps/focus-skills` uses it to record `skill_users` and `skill_usage` rows, a `SKILL.md` `resources/read` counting as a load.
- **[mcp-app-tool-visibility]**: A tool whose MCP Apps `_meta.ui.visibility` excludes `"model"` is never offered to the model, and a view's `tools/call` reaches its own MCP server through the agent without starting a model turn or adding to the transcript, while calls to tools the server did not list or did not mark visible to apps are refused.
- **[a2a-ui-view-artifacts]**: With `createA2ASurface({ uiResources: true })` the agent card advertises `text/html` output, and each completed task carries the `ui://` HTML views its turn produced as URL artifacts on the agent's own origin, served behind the A2A endpoint's authentication with an unguessable per-view MAC and a `sandbox` content security policy.
- **[a2a-to-mcp-bridge]**: `createA2AToMcpBridge` (`fetchA2AViewArtifacts`) exposes a remote A2A 1.0 agent as one MCP tool on `@modelcontextprotocol/server`, fetches same-origin `text/html` `ui://` artifacts with `redirect: "error"` and the bridge's bearer token, embeds them as MCP `resource` blocks, refuses cross-origin artifact fetches, and never leaks the A2A bearer token or `/a2a/ui/` URLs onto the MCP wire.
- **[installable-pi-extension-package]**: Loading `@umwelten/pi` into a Pi `ExtensionAPI` host registers `umwelten_session_search`, `umwelten_promote_knowledge`, and `/umwelten-explorations` without duplicating Pi's native provider/`models.json` layer, while `@umwelten/pi/durable` exports the `pi-durable` Harness extensions.

## Implementation Notes

- **A2A version header**: `@a2a-js/sdk` v1.x defaults missing `A2A-Version` HTTP headers to `"0.3"`; callers speaking A2A 1.0 JSON-RPC to `@leocavalcante/pi-a2a/server` must include `A2A-Version: 1.0` (sent automatically by `@a2a-js/sdk` v1.3 `Client`).
- **mcp-serve auth hand-off**: `mcp-serve` validates its own Bearer tokens, then hands the principal to `createMcpHandler`'s per-request factory as `AuthInfo.extra.userId` (the SDK treats `authInfo` as pass-through and never parses headers itself).
- **Client opt-in**: SDK 2.x `Client` defaults to `versionNegotiation: { mode: "legacy" }`; umwelten clients pass `{ mode: "auto" }` to reach `2026-07-28`.
- **A2A skills vs MCP skills**: an A2A agent skill is an advertised capability with no content; an MCP skill is a `SKILL.md` package with a digest manifest. See `packages/protocols/src/mcp/skills/a2a.ts`.
- **Focus skills server** (`apps/focus-skills`): The-Focus-AI/standards `skills/` at a pinned commit, served by `createMcpServeMount` behind a GitHub OAuth App upstream; deployable as one Vercel Node function (Build Output API). `mcp-serve` supports Client ID Metadata Documents (`client_id_metadata_document_supported: true`), RFC 9728 `/mcp` resource URLs (including `/.well-known/*/mcp` path-inserted forms), RFC 8252 ephemeral loopback redirects, and DCR as fallback.
- **Conformance**: `@modelcontextprotocol/conformance` 0.1.16 has 2025-era scenarios only; the applicable ones (`server-initialize`, `ping`, `tools-list`, `resources-list`, `dns-rebinding-protection`) pass against the example skill server, which validates localhost Host/Origin.

- **pi-a2a 0.5.1 authenticates the agent card**: with `bearerToken` or `authenticate` set, `GET /.well-known/agent-card.json` also gets 401 without credentials, so a client needs the token before it can read the card's `securitySchemes`.
- **pi-a2a URL artifacts** are accepted only on the agent's own origin, which is why views are served under `<endpointUrl>/ui/…` rather than from a separate host.
- **Two-way view round trip**: view → host page (`postMessage`) → agent (`POST /api/apps/tools/call`) → `RemoteMcpClient.callToolForApp` → MCP server, answered under the same JSON-RPC id; credentials and visibility checks stay server-side. The host tags each view iframe with the server it came from, re-sends the latest `ui/notifications/tool-result` after `ui/notifications/initialized` so a re-rendered view isn't stale, and acknowledges older MCP-UI `{ type, messageId }` messages with `ui-message-received` / `ui-message-response`.
- **ext-apps version**: `@modelcontextprotocol/ext-apps` 2.x matches the SDK 2.x client; `@mcp-ui/client` `AppFrame` depends on ext-apps 1.x and does not accept a 2.x `AppBridge`.

- **MCP client sign-in mid-session**: when a refresh is refused (`invalid_grant`) the SDK clears the stored tokens and starts a new authorization, then the request throws `UnauthorizedError`; `RemoteMcpClient` waits for that sign-in, reconnects and retries the call once (D-54). Its loopback callback page answers `Connection: close`, or a browser reuses the keep-alive socket and a later sign-in's redirect reaches the finished listener.

## Verification

1. **Protocols, Pi Extension & Published Binary Check**: Run `pnpm exec vitest run packages/protocols/ packages/pi/ packages/cli/` (covering `packages/protocols/src/a2a/mcp-bridge.test.ts` and `examples/17-a2a-to-mcp-bridge/run.ts --smoke`) followed by `pnpm --filter umwelten build && node packages/umwelten/dist/cli/entry.js --help`.
2. **MCP Skills Host & Harness Suite**: Run `pnpm exec vitest run packages/protocols/src/mcp packages/agent/src/durable/mcp-skills.test.ts`, then `pnpm run demo:mcp-skills` (chat host ↔ skill server end to end), `pnpm run demo:focus-skills` (GitHub sign-in against a fake upstream, 15 skills, a load, usage rows) and, with the skill server running on `7701`, `pnpm run demo:mcp-skills:conformance`.
3. **Views and two-way apps**: `pnpm exec tsx examples/13-ui-views-from-tools/run.ts --smoke` (model gets a summary, the user a view), `pnpm exec tsx examples/23-a2a-view-artifacts/run.ts --smoke` (A2A view artifacts behind a bearer token; a view server that skips authentication fails it) and `pnpm run demo:mcp-skills` (the board view's app-only call runs through the host, not the model or transcript); `pnpm exec tsx examples/14-two-way-mcp-app/smoke.ts` exits 0 with 9 PASS lines (app-only visibility, view calls without a model turn, model round trip, `ui://` vs text split).

## Open Callouts

- An agent cannot yet read or change state that lives only inside a view it rendered (an unsaved form). MCP Apps' draft app-provided tools would allow it, but the chat client's view host does not call `tools/list` or `tools/call` on a view; Lab 18 holds the design (D-21).
- The home lights view learns about the agent's changes by polling every 2 seconds; there is no server push.
