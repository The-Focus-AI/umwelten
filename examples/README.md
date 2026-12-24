# Umwelten labs

Every folder `NN-name/` here is a lab. Each lab tests one claim about running models or building agents with umwelten on **Pi** (`@earendil-works/pi-ai`) and **Pi Durable** (`@earendil-works/pi-durable`), and follows the same loop: **prompt → build → learn → fold the fixes back into the packages.**

A lab folder holds:

- `README.md`: frontmatter (`title`, `track`, `status`, `tests`, `needs`, `run`, `smoke`, `deck`) and a walkthrough with visual preview (`./preview.png`).
- `PROMPT.md`: the prompt a coding agent builds the lab from.
- `FINDINGS.md`: what building and running it taught us, once there is something to report.
- `preview.png`: real browser screenshot (UI/Shell/Voice labs) or offline `--smoke` verification & architecture sheet.
- Code, when the lab is built. Labs never import from each other; shared helpers live in [`_shared/`](./_shared/) or in a package (and [`_chat/`](./_chat/) for MCP skill fixtures).

Status: **Proposed** has a prompt only. **Built** runs offline & live. **Learned** has findings. **Folded back** means its fixes landed in the packages.

The site (`pnpm run site:build`) renders each lab as one page from these files, grouped across 5 capability tracks.

## Running a lab

```bash
pnpm exec tsx examples/06-durable-crash-resume/run.ts --smoke   # offline, faux model, exits 0 when every check passes
pnpm exec tsx examples/06-durable-crash-resume/run.ts --live --model mycel:z-ai/glm-5.3-flash   # live check against Mycel (needs MYCEL_API_KEY)
```

Each lab's `smoke:` line in its frontmatter is the offline verification command. To regenerate all lab screenshots:

```bash
pnpm exec tsx scripts/capture-lab-screenshots.ts
```

## Catalog (5 Capability Tracks)

### 01 · Durable Runtime (`durable-runtime`)

Crash-safe SQLite journals, copy-nothing forks, durable cron timers across idle eviction, read-only repo guards, and multi-tenant `AgentHost` isolation.

| Lab | Tests | Status |
| --- | --- | --- |
| [Crash mid-turn, resume cleanly](./06-durable-crash-resume/) | After `SIGKILL` mid-turn, reopening `agent.sqlite` keeps every committed entry and `resume()` finishes the turn without re-running a finished tool call. | Learned |
| [Forks copy nothing](./07-durable-forks/) | Forking a `DurableAgent` conversation at an entry creates one `conversations` row with a parent, copies no entries, and leaves the parent's entries unchanged. | Learned |
| [Side questions on a tool-less fork](./27-side-questions-on-a-fork/) | Questions about a finished beat run on one fork per beat with `tools: []`, so they never reach a tool, see only the session up to that beat, and leave the main conversation unchanged. | Learned |
| [Cron survives eviction](./08-durable-cron-eviction/) | A sleeping durable `AgentCronTask` keeps its `wake().at` deadline across `AgentHost` idle eviction, and a transparent reload fires it on time and re-arms it. | Learned |
| [Mounted repos stay read-only](./09-repo-guards/) | `createRepoScopeExtension` lets an Agent read a Mounted directory but blocks writes to it, leaving its checksum unchanged. | Learned |
| [A pi-durable store as Explorations](./12-durable-store-as-explorations/) | Projecting a directory turns a pi-durable `agent.sqlite` into one Exploration per conversation, forks included, without writing to the store. | Learned |

### 02 · Protocols & Multi-Agent (`protocols`)

A2A 1.0 agent servers & coordinators, shared workspace sandboxes, MCP OAuth 2.1 refresh, A2A-to-MCP bridges, and cross-harness session promotion.

| Lab | Tests | Status |
| --- | --- | --- |
| [Serve agents over A2A](./10-agents-over-a2a/) | One `AgentHost` lazily opens per-agent SQLite files on request and serves each one as an A2A 1.0 agent whose card points at a reachable endpoint. | Folded back |
| [Pi coordinates several A2A agents](./11-a2a-coordinator/) | The `pi` CLI discovers, authenticates to, and drives two remote A2A agents through `pi-a2a`. | Learned |
| [A2A tasks carry `ui://` views](./23-a2a-view-artifacts/) | An A2A task carries its turn's `ui://` views as `text/html` URL artifacts on the agent's origin, behind its bearer token, sandboxed, with an unguessable URL. | Learned |
| [An A2A agent as an MCP tool](./17-a2a-to-mcp-bridge/) | Through a thin A2A→MCP bridge, an MCP client calls an A2A agent as one tool and gets its answer plus its `ui://` view as an embedded resource, without holding the A2A token. | Folded back |
| [MCP OAuth sign-in once, refresh after](./15-mcp-oauth-refresh/) | `RemoteMcpClient` signs in to an `mcp-serve` OAuth 2.1 server once, and after its access token expires keeps calling tools by refreshing without a second sign-in. | Learned |
| [Many MCP tools behind `tool_search`](./16-mcp-tool-search/) | With 60 bridged MCP tools deferred behind `tool_search`, each turn's prompt carries far fewer tokens than with all 60 offered, and the model still calls the right tools. | Proposed |
| [Local agent outbound MCP server](./35-local-mcp-server/) | `serveAgent()` exposes Streamable HTTP `/mcp` with `ask`, domain tools (`ui://` resources), and workspace skills behind Bearer auth, `excludeTools`, and `mcpServer: false`. | Learned |

### 03 · Workbench & Surfaces (`surfaces`)

Two-way `ui://` MCP Apps, Beat Lens sidebars, zero-build `@umwelten/substrate` components, ADR 0034 swappable layouts, and single-file `design.md` theming.

| Lab | Tests | Status |
| --- | --- | --- |
| [Substrate layout, 15-component framework & `design.md` stress test](./32-substrate-layout-stress-test/) | Live 6-scenario gallery and 20-check Chrome CDP stress harness spanning 3-rail tabs, zero-reload iframes, Gaia 9-component layout, 15-component catalog, ADR 0034 layout swaps, and `design.md` presets. | Folded back |
| [A plain tool returns a `ui://` view](./13-ui-views-from-tools/) | A plain tool that returns `withUIResources` gives the model a short summary and the user a `ui://` view, and the view stays with the conversation. | Folded back |
| [Two-way MCP App](./14-two-way-mcp-app/) | A `ui://` view calls app-only tools on its MCP server through the host without a model turn, while the model changes the same state from chat. | Folded back |
| [A beat lens in the chat sidebar](./28-beat-lens-in-chat/) | The chat example's Beats tab asks lens questions about a finished beat on one tool-less fork per beat, while main chat stays live and running beats are refused. | Folded back |
| [An agent operates its own `ui://` app](./18-agent-operable-ui/) | For state that lives only inside a `ui://` app, pulling registered app tools finishes a form task in fewer calls than clicking. | Proposed |
| [Whole-session `spec-distill` introspection & UI artifacts](./33-session-introspection-and-ui-artifacts/) | Dual-scope Session & Beats introspection, inline tool args, readable `ui://` iframes with Expand modal, `/api/ui-resources/view`, and `/api/ui-resources/promote`. | Folded back |
| [Terminal workbench & generic `/api/terminal`](./34-terminal-workbench/) | `serveAgent()` boots a generic workbench with `terminal` (without `traces`), streams `/api/terminal` WebSocket shell I/O, strips host secrets, and exits cleanly. | Learned |
| [Typeahead intent router & substrate inventory](./38-typeahead-intent-router/) | Dual-model workbench with live substrate intent classification, visual metric/weather/timer cards, and a full testable substrate inventory panel. | Learned |
| [Classifier-powered beats viewer](./39-classifier-beats/) | Workbench-attached Beats Inspector powered by `models.classify()` & local Ollama submodels with surface/error handling and thread recovery. | Learned |

### 04 · Conversational Voice (`voice`)

Full-duplex cascaded WebSocket voice, OpenAI SSE BYO-LLM edge bridges for ElevenLabs / Deepgram / Vapi, and dual-brain Gemini Live + `DurableAgent` SQLite memory sync, powered by `@umwelten/voice` (`umwelten/voice`).

| Lab | Tests | Status |
| --- | --- | --- |
| [Cascaded streaming voice on `DurableAgent`](./29-voice-cascaded-stream/) | `AudioWorklet` PCM capture and streaming STT feed `DurableAgent`; `LiveDoc` deltas stream through `SpeakabilityChunker` to Multi-Context TTS; runtime voice selector + `set_voice` tool; tool-safe barge-in aborts generation while preserving running tools. | Folded back |
| [Managed voice edge BYO-LLM bridge](./30-voice-byo-llm-bridge/) | OpenAI-compatible streaming `POST /api/v1/chat/completions` fronts `DurableAgent` for ElevenLabs Agents, Deepgram Voice Agent API, or Vapi; durable tools execute normally; disconnect preserves running tools or aborts text generation. | Folded back |
| [Dual-brain Gemini Live + `DurableAgent`](./31-voice-live-dual-brain/) | Fast S2S Talker (`gemini-3.8-live`) answers chitchat directly (mirrored to `agent.sqlite` + `VoiceMetaEntry`), delegates heavy tasks to `DurableAgent` via `NON_BLOCKING` tools with bidirectional SQLite memory sync, self-updatable voice selector, and GoAway session resumption. | Folded back |
| [Multi-thread voice workbench](./36-threads-voice-workbench/) | Custom workbench pane pairing SQLite-backed multi-thread persistence (`thread_create`, `thread_switch`, `thread_list`) with live voice transport. | Learned |
| [One conversation, many agents](./40-one-conversation/) | One text and voice composer routes each turn by effort and topic while independent agents work in parallel. | Learned |
| [Ambient agency](./41-ambient-agency/) | Recall related exchanges as you type and let slow work move aside without restarting it. | Built |

### 05 · Evals, Specs & Verification (`evals-specs`)

Held-out coding graders with tamper checks, automated spec distillation from traces, and adversarial `spec-verify` harnesses.

| Lab | Tests | Status |
| --- | --- | --- |
| [The coding grader tells a fix from a partial fix and from cheating](./19-coding-grader/) | Grading a pi-durable coding agent's checkout with held-out tests gives full marks only to a complete fix, fails partial fixes, and scores 0 when a protected test is edited and committed. | Learned |
| [Our coding agent distils specs from a session](./24-agent-distils-specs/) | Umwelten's own coding agent turns a prototype session and its diff into spec packs that pass `check-specs` and contain the behaviors it established. | Learned |
| [spec-verify catches planted bugs](./25-spec-verify-catches-planted-bugs/) | Run by our coding agent against a service with planted violations, `spec-verify` fails exactly those rules and passes the rest. | Learned |
| [Fast session submodels (`is_over`, `topic_shift`, `auto_title`)](./37-session-submodels/) | Evaluates fast classifiers (`clef-flash`) and local title generators (`inkling-2-mini`) against 10 session transcripts with Brier & latency scoring. | Learned |

## Support folders

These are not labs. They hold shared code and tools the labs and the site use.

| Folder | What it is |
| --- | --- |
| [`_chat/`](./_chat/) | Reference MCP skill server (`skill-server.ts`), sample `skills/`, offline `demo-model.ts`, and MCP-skills conformance/e2e demos running over `serveAgent()` (`pnpm run demo:mcp-skills`). |
| [`_coding-bench/`](./_coding-bench/) | The coding benchmark CLI over Lab 19's grader: model matrix, live `mycel:` runs, and the site's results table (`pnpm run bench:code`, `bench:interactive`). |
| [`_skill-bench/`](./_skill-bench/) | A/B bench for agent skills over Labs 24 (`spec-distill`) and 25 (`spec-verify`): pass rate per check by skill variant and model (`pnpm run bench:skills`). |
| [`_model-watch/`](./_model-watch/) | The model matrix runner behind the site's Model Explorer (`pnpm run site:bench`). |
| [`_model-showdown/`](./_model-showdown/) | Report generator for model-watch results. |
| [`_shared/`](./_shared/) | Model roster, model matrix, Mycel provider helper, offline mock runtime, and `lab-harness.ts` smoke helpers. |

## Moved to private `habitats-*` repos

Labs covering Mycel Exchange, the zero-key egress proxy, and standalone/habitat deployment moved alongside the extracted services into the private `habitats-*` repositories:

| Former Lab / Demo | Destination Repo | What it covers |
| --- | --- | --- |
| `01-local-model-on-mycel`, `02-mycel-model-selection`, `03-mycel-prompt-caching`, `20-system-one-decisions`, `26-pdf-extraction` | `The-Focus-AI/habitats-mycel` | Local GPU supplier dial-in, Mycel catalog selection, prompt caching, `/v1/decisions` Brier ranking, and PDF extraction through Mycel |
| `05-zero-key-agents`, `_client-env` | `The-Focus-AI/habitats-auth-proxy` | Per-agent zero-key MITM HTTPS egress proxy and client-environment perimeter gateway |
| `21-eject-standalone-agent` | `The-Focus-AI/habitats-agent` | Ejecting a standalone agent repository |
