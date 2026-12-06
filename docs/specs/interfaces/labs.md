---
kind: spec
id: labs
title: Prompt-First Labs and the Labs Site
layer: interfaces
version: 19
---

## Intent

Show how to run models and build agents on umwelten with labs that each test one thing. Every lab starts as a prompt, gets built, records what was learned, and folds its fixes back into the packages. The same labs are the walkthroughs people read on the site and the checks that keep the behavior working.

## Invariants

- **[independent-lab-code]** (*NEVER*): Code in one `examples/NN-<slug>/` lab folder **NEVER** imports from another lab folder; shared code lives in `examples/_shared/` or in a package.

## Acceptance Criteria

- **[lab-folder-contract]**: Every `examples/NN-<slug>/` folder has a `README.md` whose frontmatter names its `title`, `track`, `status` (`proposed`, `built`, `learned` or `folded`), the one thing it `tests`, and its `run` and `smoke` commands, plus a `PROMPT.md` holding the prompt to build it; every lab with status `learned` or `folded` has a `FINDINGS.md`.
- **[offline-smoke-exits-zero]**: The `smoke` command of every lab whose status is not `proposed` runs with no API keys against offline fakes and exits 0 when all of its checks pass, printing one PASS or FAIL line per check.
- **[one-site-page-per-lab]**: `pnpm run site:build` renders one `labs/<folder>.html` page per lab that combines its README, prompt and findings, lists every lab on `labs.html` grouped by track with its status, and turns a `../NN-<slug>/` link in lab Markdown into that lab's page.

## Implementation Notes

- **Frontmatter parsing**: the site reads flat `key: value` lines; values may be wrapped in double quotes, and `needs` is a `[a, b]` list.
- **Support folders** start with `_` (`_chat`, `_coding-bench`, `_skill-bench`, `_model-watch`, `_model-showdown`, `_shared`) and are not labs. `_model-watch` keeps the old Jev pilot's 60 cases in `_model-watch/jev-fixtures.ts`. `_chat` retains `skill-server.ts`, `skills/`, `demo-model.ts`, and `e2e.ts` / `focus-skills-e2e.ts` running over `serveAgent()` (its bespoke host/UI were retired and folded into `@umwelten/agent` and `@umwelten/substrate`).
- **Voice prototypes (`@umwelten/voice`, Labs 29–31)**: `29-voice-cascaded-stream`, `30-voice-byo-llm-bridge`, and `31-voice-live-dual-brain` graduated into `@umwelten/voice` (published as `umwelten/voice`) alongside `observeLiveGeneration` + `createOpenAiCompletionsHandler` in `@umwelten/agent`, with shared `AudioWorklet` pipelines (`components/lib/audio-worklets.js` served at `/api/voice/audio-worklets.js`) and leaf panel directories (`voicePanelDir("cascaded" | "byo-edge" | "dual-brain")`) so `scanCustomComponents` mounts only the active panel.
- **ADR 0034 built-in layouts (Lab 32, folded)** and **A2A → MCP bridge (Lab 17, folded)**: `bottom-dock-layout` and `focus-layout` are shipped in `@umwelten/substrate` (`packages/substrate/shell/components/`), and `createA2AToMcpBridge()` is exported from `@umwelten/protocols`.
- **Mock mode is offline**: `examples/_shared/mock-runtime.ts` rejects any non-loopback `fetch`; a model a lab uses in mock mode must be passed to `setupExampleRuntime` or `resolvePiModel` resolves it on the real provider.
- **Skill bench** (`_skill-bench`, D-53): runs Labs 24 and 25 as subprocesses through their `--skills-root <dir>` and `--report <file>` options (and Lab 24's `--fixture <dir>` for cases the bench owns under `cases/`, such as the attribution trap, D-55), so a lab stays independent and a crashed run can't stop the bench; `--variant <label>=<dir>` compares an edited skill copy with the installed one.
- **Numbering**: a claim split out of a lab becomes a new lab numbered after the last; narrowed labs keep their number with a folder name stating the one claim (D-37). Support code that serves several labs or the site goes in a `_` folder (`_coding-bench` holds the bench CLI over Lab 19's grader).
- **Break it**: each built lab's README names a code change that makes its smoke exit 1, and that was checked (D-38).
- **Live mode**: labs that call Mycel take `--live --model mycel:<id>` and need `MYCEL_URL=https://mycel.thefocus.ai`, because `@umwelten/pi` defaults it to `http://localhost:7438`.
- **Beat lens in the chat example** (`_chat/beats.ts`, Lab 28): a beat is a user entry and everything up to the next one; its answer is the latest assistant text entry, and a finished beat whose text is followed by a tool result or failed call has no answer. Lens questions go to one fork per beat with `tools: []`, reserved before the first `await` so two clicks can't make two forks. Lens state lives in agent memory keyed by answer entry id, so after a restart the tab starts empty and old forks stay in SQLite. The page re-renders on every 700 ms poll, so inputs must sit outside the re-rendered HTML.
- **Dual-scope Session & Beats + UI artifacts (Lab 33, folded)**: `@umwelten/agent` (`beats.ts`, `server.ts`) and `@umwelten/substrate` (`beats.js`, `chat.js`, `serve-shell.ts`) separate whole-conversation `spec-distill` introspection (`Session` default tab anchored to `docs/standards/` & `docs/specs/` via `POST /api/beats/session/ask`) from per-turn evaluation (`Turns`: `over`, `quality`, `open`), surface tool call arguments inline + expanded `Input`/`Output`, extract direct `publish_ui_resource` `details`, prevent flex vertical crushing on `.umw-ui-card`, add an Expand `<dialog>` modal, `GET /api/ui-resources/view`, and `POST /api/ui-resources/promote`, and serve Shell assets with `Cache-Control: no-store`.
- **Faux models that hold a turn**: a `FauxResponseFactory` may return a promise, but it must re-append itself before awaiting, or concurrent requests (a lens alongside a main turn) get no response.

## Verification

1. **Folder contract and independence**: `for d in examples/[0-9][0-9]-*/; do test -f $d/README.md -a -f $d/PROMPT.md || echo MISSING $d; done` prints nothing, and `rg -n "from ['\"]\.\./[0-9]{2}-" examples/[0-9][0-9]-*` finds no matches.
2. **Smokes**: run each non-proposed lab's `smoke:` line from its README with no `*_API_KEY` set; each exits 0.
3. **Site**: `pnpm run site:build`, then open `build/site/labs.html` and one page per track.

## Open Callouts

- Labs 16 and 18 are `proposed` (prompt only) and have one claim each, not yet built.
- Labs are still built by Amp, not yet by umwelten's own pi-durable coding agent (`D-23`); Lab 25 is the first where that agent does the lab's work (running spec-verify), D-50. In Lab 24 it runs spec-distill but passed 1 of 3 live runs (D-52).
- Lab 07 is trimmed to forks only.
- Lab 28 (Beats tab in the chat example) is built on Lab 27's mechanism (D-45) and was folded + upgraded into `@umwelten/agent` and `@umwelten/substrate` as dual-scope **Session & Beats** + interactive `ui://` artifact viewing/promotion in Lab 33 (`D-64`, `D-65`); restart persistence of lens state remains in-memory across reboots. Lab 29 is now `29-voice-cascaded-stream` (alongside Labs 30–31 for BYO-LLM edge and dual-brain Live voice, D-60); System One verdicts on beats remains unwritten.
- Lab 11 has one recorded live pass through Mycel; its stability is not shown.
- Labs 01–03, 05, 20, 21, 26, and `_client-env` moved to the private `habitats-*` repos (`habitats-mycel`, `habitats-auth-proxy`, `habitats-agent`), D-59.
