---
kind: spec
id: durable-habitats
title: Host-Agnostic DurableAgents and Multi-Agent Host (@umwelten/agent)
domain: orchestration
tier: 1
status: active
version: 8
uses:
  - standards/per-speaker-agent-identity@1
---

## Intent

Run each Agent's conversations, forks, tasks, schedules, and UI state inside a host-agnostic `@earendil-works/pi-durable` `Harness` (`Storage` + optional `ExecutionEnv`), allowing dozens of API-only or repo-backed Agents (`DurableAgent`, `AgentHost`) to share a single Node runtime while isolating client deployments behind a trusted perimeter gateway for credential injection, LLM/HTTP proxying, and correlated audit tracing.

## Invariants

- **[mounted-repo-read-only-boundary]** (*NEVER*): Coding tools (`write`, `edit`) **NEVER** modify files inside a Mounted read-only repository or outside the Agent's allowed Owned and Mounted roots; writes succeed only inside the Owned repository and Agent work directory.
- **[zero-container-api-habitats]**: Opening a `DurableAgent` with `env: undefined` omits filesystem and shell tools completely while keeping custom HTTP/MCP tools, `ui://` resources, and durable tasks active.
- **[zero-secret-habitat-runtime]** (*NEVER*): Production client Agents **NEVER** hold raw upstream LLM provider keys or external SaaS/MCP OAuth secrets in their process environment; all LLM and external HTTP/MCP traffic traverses the trusted `perimeter-gateway` over an internal-only network with no direct internet egress.
- **[perimeter-correlated-audit-trace]** (*NEVER*): The `perimeter-gateway` **NEVER** forwards an LLM completion or outbound HTTP/MCP request without recording a correlated audit span (`trace_id`, `agent_id`, `speaker_id`, status, latency, and secret-redaction count) into the client-local audit ledger.

## Anti-Specs

- **[no-habitat-package-or-aliases]** (*NEVER*): `@umwelten/agent` (`packages/agent`), `@umwelten/cli` (`umwelten agent up`), and `umwelten` **NEVER** export backward-compatibility `Habitat` / `DurableHabitat` / `HabitatHost` / `serveHabitat` / `loadHabitatManifest` aliases or `@umwelten/habitat` package shims.

## Acceptance Criteria

- **[sqlite-recovery-and-zero-copy-fork]**: Committing turns in a `DurableAgent` backed by `openNodeSqliteStorage`, closing the `Harness`, reopening the same `agent.sqlite` file, and calling `fork(atEntryId)` preserves parent history while isolating new turns on the forked conversation.
- **[multiplexed-host-eviction-and-wake]**: `AgentHost` opens each Agent's `.sqlite` store on demand, at most once even under concurrent first requests, refuses agent ids that could name a path outside its data directory, evicts idle `Harness` instances past `idleEvictMs` when `wake().active` is `false`, keeps scheduled wakeup timers armed, and transparently reopens evicted Agents on the next request or alarm.
- **[crash-resume-without-tool-rerun]**: After the process holding `agent.sqlite` is killed with `SIGKILL` mid-turn, reopening the file keeps every committed entry, `inspect()` lists the interrupted generation as unfinished, and `resume()` completes the turn without re-running a tool call whose result was already committed.
- **[tool-views-stay-out-of-model-context]**: When a tool passed to `DurableAgent.open({ tools })` returns `ui://` views (`withUIResources`), the model receives only the rest of the result, while the views are kept in the tool result's `details.uiResources` and in `ConversationUIResourcesDoc` and survive reopening the store.
- **[durable-turn-fanout-and-cron]**: Registering `TurnAnnotationProbe`s records post-run annotations in `ConversationAnnotationsDoc` via `GenerationTask` `afterRun` child tasks, and configured cron schedules sleep durably via `AgentCronTask` (`runtime.sleepUntil`).
- **[client-environment-hybrid-egress]**: A Client Environment separates a two-plane boundary where the `perimeter-gateway` serves named reverse-proxy egress routes (`/egress/<service>/*`, `/egress/mcp/<name>/*`) with method/path ACLs and response secret-scrubbing plus an optional CA-backed forward proxy when `CodingTools` `bash` is enabled.

## Implementation Notes

- **`pi-durable` `Tx` & task commit contract**: Inside `TaskRuntime.commit((tx) => ..., ctx)`, mutate documents via `await tx.doc(DocToken, ...)` and return the next `TaskState` (`sleeping` | `running` | `terminal`) from the callback; never call `Harness` read methods inside a `commit()` callback or it will deadlock on the single-writer line.
- **Single writer**: only one process may hold an `agent.sqlite` open; a recovering process opens it only after the previous holder has exited. Reaching mid-turn on a loaded machine can take well over a minute, so Lab 06 waits 120 s (`LAB06_MIDTURN_TIMEOUT_MS`).
- **Plain-HTTP proxy forwards**: Node's `http.request` throws synchronously on a non-`http:` URL, so a forward proxy must reject an `https://` URL sent as plain HTTP (400) before calling it, or one request kills the proxy for every agent.
- **`inspect()` lists unfinished tasks only**: a finished tool call is absent from it, not reported as terminal. Resuming on a different model needs `configure({ model })` before `resume()`, because the conversation stores the model it started with.
- **Probes see text only**: `TurnAnnotationProbe.evaluate` gets the last user and assistant text; auditing tool calls needs a `ToolTask` `afterTool` hook. `ConversationAnnotationsDoc` is `fork: "initial"`, so a fork starts with no annotations.
- **pi 1.7 tagged results**: from pi-durable 1.6.1, the transaction form of `Conversation.submit(tx, draft)` is `admit(tx, draft)`, `beforeCompact` returns `{ kind: "summary", summary }` or `{ kind: "decline" }`, `onYield` returns `{ kind: "continue", continue }`, `SignalState` is `{ kind: "value" | "expired" }`, and tool parks are `{ kind: "sleep" | "wait", ... }`; `beforeTool` gates still return `{ sleep }`. The SQLite schema (2) and stored task versions are unchanged from 1.6, so existing `agent.sqlite` files open as they are.
- **pi-a2a 0.5.1 is patched**: it calls `conversation.submit(tx, …)`, which pi-durable 1.6.1 renamed, so every A2A message hangs. `patches/@leocavalcante__pi-a2a@0.5.1.patch` (in `pnpm-workspace.yaml` `patchedDependencies`) renames the call to `admit`; drop it when pi-a2a ships a release for pi-durable ≥ 1.6.1. pnpm 11 skips a newly added patch until `node_modules/.pnpm-workspace-state-v1.json` is removed or the lockfile changes.
- **Tool-less forks**: `fork(at, { tools: [] })` passes pi-durable `AgentChange.tools` (registrations, not the names `AgentState.tools` stores). The fork's requests keep the parent's `toolsAdded` system messages and add one `toolsRemoved`, so the offered set is the replay of both.
- **Repo guard wiring**: `DurableAgent.open` installs `createRepoScopeExtension` only when `env` is set. A blocked call commits an ordinary error tool result carrying a diagnostic with code `blocked`; it checks only a tool's `path` argument.
- **`fauxProvider` tool rounds in tests**: `@earendil-works/pi-ai`'s `fauxAssistantMessage(blocks)` defaults `stopReason` to `"stop"`; pass `{ stopReason: "toolUse" }` whenever scripting tool-call turns for `pi-durable`.

## Verification

1. **DurableAgent, Repo Scope & Provisioning Suite**: Run `pnpm --filter @umwelten/agent test` (`packages/agent/`) and `pnpm exec tsx examples/10-habitats-over-a2a/host.ts`.
2. **Lifecycle labs**: `pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke`, `07-durable-forks`, `08-durable-cron-eviction`, `09-repo-guards`, and `27-side-questions-on-a-fork` (same flag) each exit 0; `pnpm exec tsx examples/13-ui-views-from-tools/run.ts --smoke` checks the view split.
3. **Per-agent egress proxy**: `pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke` exits 0 with zero key hits in agent output and the audit log.
4. **Client Environment Perimeter & Trace Suite**: Run `pnpm run demo:client-env -- --smoke` and verify correlated `llm.completion` + `http.egress` + `policy.denied` audit spans with zero secret leakage.

## Open Callouts

- **[client-environment-hybrid-egress]** describes the reverse-proxy `/egress/*` routes in `examples/_client-env`. D-14 chose a per-agent MITM forward proxy (Lab 05) instead; the perimeter has not adopted it yet. That proxy also drops the method/path ACLs this rule names: it only injects keys and blocks nothing (D-27).
- **[zero-secret-habitat-runtime]** can fail in practice: importing `@umwelten/pi` loads the nearest `.env` above the working directory into the process, so an agent started below a `.env` holding keys gets them (D-15).
- **[mounted-repo-read-only-boundary]** is enforced for `write` and `edit` only; `bash` can still write into a Mounted repository.
