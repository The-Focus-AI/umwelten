# Umwelten labs

Every folder `NN-name/` here is a lab. Each lab tests one thing about running models or building agents with umwelten on pi and pi-durable, and each one follows the same loop: **prompt → build → learn → fold the fixes back into the code.**

A lab folder holds:

- `README.md`: frontmatter (`title`, `track`, `status`, `tests`, `needs`, `run`, `smoke`, `deck`) and a walkthrough.
- `PROMPT.md`: the prompt a coding agent builds the lab from.
- `FINDINGS.md`: what building and running it taught us, once there is something to report.
- The code, when the lab is built. Labs don't import from each other; shared helpers live in `_shared/`.

Status: **Proposed** has a prompt only. **Built** runs. **Learned** has findings. **Folded back** means its fixes landed in the packages.

The site (`pnpm run site:build`) renders each lab as one page from these three files, grouped by track.

## Running a lab

```bash
pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke   # offline, faux model, exits 0 when every check passes
pnpm exec tsx examples/06-durable-crash-resume/run.ts --live --model mycel:z-ai/glm-5.3-flash   # live check against Mycel (needs MYCEL_API_KEY)
```

Each lab's `smoke:` line in its frontmatter is the command to run.

## Catalog

### Durable agents

| Lab | Tests | Status |
| --- | --- | --- |
| [06 · Crash mid-turn, resume cleanly](./06-durable-crash-resume/) | After SIGKILL mid-turn, reopening agent.sqlite keeps every committed entry and resume() finishes the turn without re-running a finished tool call. | Learned |
| [07 · Forks copy nothing](./07-durable-forks/) | Forking a DurableAgent conversation at an entry creates one conversations row with a parent, copies no entries, and leaves the parent's entries unchanged. | Learned |
| [08 · Cron survives eviction](./08-durable-cron-eviction/) | A sleeping durable AgentCronTask keeps its wake().at deadline across AgentHost idle eviction, and a transparent reload fires it on time and re-arms it. | Learned |
| [09 · Mounted repos stay read-only](./09-repo-guards/) | createRepoScopeExtension lets an Agent read a Mounted directory but blocks writes to it, leaving its checksum unchanged. | Learned |
| [10 · Serve agents over A2A](./10-agents-over-a2a/) | One AgentHost lazily opens per-agent SQLite files on request and serves each one as an A2A 1.0 agent. | Folded back |
| [11 · Pi coordinates several A2A agents](./11-a2a-coordinator/) | The pi CLI discovers, authenticates to and drives two remote A2A agents through pi-a2a. | Learned |
| [12 · A pi-durable store as Explorations](./12-durable-store-as-explorations/) | Projecting a directory turns a pi-durable agent.sqlite into one Exploration per conversation, forks included, without writing to the store. | Learned |
| [27 · Side questions on a tool-less fork](./27-side-questions-on-a-fork/) | Questions about a finished beat run on one fork per beat with tools [], so they never reach a tool, see only the session up to that beat, build on each other, and leave the main conversation unchanged. | Learned |

### Tools & UI

| Lab | Tests | Status |
| --- | --- | --- |
| [13 · A plain tool returns a ui:// view](./13-ui-views-from-tools/) | A plain tool that returns withUIResources gives the model a short summary and the user a ui:// view, and the view stays with the conversation. | Folded back |
| [23 · A2A tasks carry ui:// views](./23-a2a-view-artifacts/) | An A2A task carries its turn's ui:// views as text/html URL artifacts on the agent's origin, behind its bearer token, sandboxed, with an unguessable URL. | Learned |
| [14 · Two-way MCP App](./14-two-way-mcp-app/) | A ui:// view calls app-only tools on its MCP server through the host without a model turn, while the model changes the same state from chat. | Folded back |
| [15 · MCP OAuth sign-in once, refresh after](./15-mcp-oauth-refresh/) | RemoteMcpClient signs in to an mcp-serve OAuth 2.1 server once, and after its access token expires keeps calling tools by refreshing, without a second sign-in. | Learned |
| [16 · Many MCP tools behind tool_search](./16-mcp-tool-search/) | With 60 bridged MCP tools deferred behind tool_search, each turn's prompt carries far fewer tokens than with all 60 offered, and the model still calls the right tools. | Proposed |
| [17 · An A2A agent as an MCP tool](./17-a2a-to-mcp-bridge/) | Through a thin A2A→MCP bridge, an MCP client calls an A2A agent as one tool and gets its answer plus its ui:// view as an embedded resource, without holding the A2A token. | Learned |
| [18 · An agent operates its own ui:// app](./18-agent-operable-ui/) | For state that lives only inside a ui:// app, pull (calling tools the app registered) finishes a form task in fewer calls than clicking, while push alone can't finish it. | Proposed |
| [28 · A beat lens in the chat sidebar](./28-beat-lens-in-chat/) | The chat example's Beats tab asks lens questions about a finished beat on one tool-less fork per beat, while the main chat keeps running; the lens never reaches a tool or changes the main transcript, and a running beat is refused. | Learned |
| [32 · Substrate layout examples & stress test](./32-substrate-layout-stress-test/) | Live 6-scenario gallery and Chrome CDP stress harness for 3-rail workbench tabs, zero-reload iframes, text highlight/scroll preservation, Gaia 9-component layout, 14-tab overflow, and runtime ADR 0034 layout swaps. | Learned |

### Code & ship

| Lab | Tests | Status |
| --- | --- | --- |
| [19 · The coding grader tells a fix from a partial fix and from cheating](./19-coding-grader/) | Grading a pi-durable coding agent's checkout with held-out tests gives full marks only to a complete fix, fails partial fixes, and scores 0 when a protected test is edited and committed. | Learned |
| [24 · Our coding agent distils specs from a session](./24-agent-distils-specs/) | umwelten's own coding agent turns a prototype session and its diff into spec packs that pass check-specs and contain the behaviors it established. | Learned |
| [25 · spec-verify catches planted bugs](./25-spec-verify-catches-planted-bugs/) | Run by our coding agent against a service with planted violations, spec-verify fails exactly those rules and passes the rest. | Learned |

## Support folders

These are not labs. They hold shared code and tools the labs and the site use.

| Folder | What it is |
| --- | --- |
| [`_chat/`](./_chat/) | The chat client and MCP skill server that labs 13, 14 and 28 plug into (`pnpm run demo:mcp-skills`). |
| [`_coding-bench/`](./_coding-bench/) | The coding benchmark CLI over Lab 19's grader: model matrix, live `mycel:` runs and the site's results table (`pnpm run bench:code`, `bench:interactive`). |
| [`_skill-bench/`](./_skill-bench/) | A/B bench for agent skills over Labs 24 (`spec-distill`) and 25 (`spec-verify`): pass rate per check by skill variant and model (`pnpm run bench:skills`). |
| [`_model-watch/`](./_model-watch/) | The model matrix runner behind the site's Model Explorer (`pnpm run site:bench`). |
| [`_model-showdown/`](./_model-showdown/) | Report generator for model-watch results. |
| [`_shared/`](./_shared/) | Model roster, model matrix and the offline mock runtime. |

## Moved to private `habitats-*` repos

Labs covering Mycel Exchange, the zero-key egress proxy, and standalone/habitat deployment moved alongside the extracted services into the private `habitats-*` repositories:

| Former Lab / Demo | Destination Repo | What it covers |
| --- | --- | --- |
| `01-local-model-on-mycel`, `02-mycel-model-selection`, `03-mycel-prompt-caching`, `20-system-one-decisions`, `26-pdf-extraction` | `The-Focus-AI/habitats-mycel` | Local GPU supplier dial-in, Mycel catalog selection, prompt caching, `/v1/decisions` Brier ranking, and PDF extraction through Mycel |
| `05-zero-key-agents`, `_client-env` | `The-Focus-AI/habitats-auth-proxy` | Per-agent zero-key MITM HTTPS egress proxy and client-environment perimeter gateway |
| `21-eject-standalone-agent` | `The-Focus-AI/habitats-agent` | Ejecting a standalone agent repository |
