# Findings — Live Test Session (Gemini 4 Hydrogen on `127.0.0.1:7460/shell/`)

Testing the upgraded Workbench live against `google:gemini-4-hydrogen` on `/Users/wschenk/The-Focus-AI/umwelten` surfaced four immediate real-world bugs that were resolved and folded into the packages:

1. **Conflating Whole-Session Spec Distillation with Single-Beat Evaluation**:
   - **Observation**: Asking "Intent" or "Decisions" on the latest beat alone missed cross-turn decisions settled earlier in the session and ignored active Tier 0 rules in `docs/standards/`.
   - **Fix**: Split `createBeatLens` and `beats.js` into default whole-session **Session** mode (`SESSION_LENSES`: `Intent & Glossary`, `Decisions (JSONL)`, `Tiered Rules & Standards`, `Open & OGIS Grilling`, `Full Spec Distill` with `loadWorkspaceSpecContext`) and per-turn **Turns** mode (`BEAT_LENSES`: `Is it over?`, `Is it good?`, `Still open`).

2. **Invisible Tool Call Inputs (`Used bash`)**:
   - **Observation**: Chat showed `Used bash` / `Used write`, forcing the user to expand output without seeing what command or arguments were passed.
   - **Fix**: `chat.js` now displays an inline argument summary right inside `<summary>` (`Used bash ls -la`) and separates **Input** (`$ <command>`) and **Output** inside `<details>`.

3. **Missing & Vertically Crushed `publish_ui_resource` Previews**:
   - **Observation**: First, `transcript()` only read `message.details.uiResources` (from `withUIResources()`) and dropped `publish_ui_resource` which writes `{ uri, mimeType, text }` directly onto `message.details`. Second, once extracted, `.umw-ui-card` lacked `flex-shrink: 0` inside the flexing `.umw-chat-log` column container, crushing the iframe vertically to ~30px beneath a tall Markdown reply.
   - **Fix**: Added `extractMessageUiResources()`, `flex-shrink: 0` with `380px` default frame height, a full-viewport `<dialog class="umw-ui-modal">` (**Expand**), `GET /api/ui-resources/view` (**Open ↗**), and `POST /api/ui-resources/promote` + jailed `GET /api/artifacts/:filename` (**Promote to Artifact**).

4. **`Cache-Control: no-cache` Held Stale Component Modules**:
   - **Observation**: Switching `serve-shell.ts` from `no-cache` to `no-store` ensured reloads fetch updated built-in ES modules immediately without revalidation ambiguity.
