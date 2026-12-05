# Prompt — Whole-Session `spec-distill` Introspection & UI Resource Artifacts

Upgrade `@umwelten/agent` (`packages/agent/src/runtime/{beats,server}.ts`) and `@umwelten/substrate` (`packages/substrate/shell/components/{beats,chat}.js` and `serve/serve-shell.ts`) to fix four rough edges discovered during live Workbench usage:

1. **Separate Whole-Session `spec-distill` Introspection from Single-Turn Evaluation**:
   - Single-turn `BEAT_LENSES` (`over`, `quality`, `open`) answer whether an individual turn is finished, good, and what remains open.
   - Whole-session `SESSION_LENSES` (`intent`, `decisions`, `rules`, `ogis`, `distill`) run via `POST /api/beats/session/ask` across the **entire conversation** up to the latest finished turn, grounded in workspace `docs/standards/*.md`, `docs/specs/`, and `docs/decisions.jsonl` (`spec-distill` Mutation Tiers and 4-status rationale format), automatically flagging `stale` when new turns land.
   - Make `Session` the default mode in `Session & Beats` (`beats.js`), keeping `Turns` as the second mode and clearing stale poll errors when `GET /api/beats` succeeds.
2. **Show Tool Call Inputs in Chat (`chat.js`)**:
   - Show an inline preview of passed arguments (`command`, `path`, `url`, JSON) in `<summary>` and formatted **Input** / **Output** blocks inside expanded tool details.
3. **Render, Expand, View, and Promote `publish_ui_resource` Outputs**:
   - Extract direct `AgentUIResource` objects from `publish_ui_resource` `ToolResultEntry.details` alongside `withUIResources()` arrays.
   - Prevent vertical flex shrinking (`flex-shrink: 0`) so inline iframes remain readable, add **Expand** (`<dialog>` full-viewport preview), **Open ↗** (`GET /api/ui-resources/view`), and **Promote to Artifact** (`POST /api/ui-resources/promote` saving into `/api/artifacts/:filename` with optional `@the-focus-ai/artifacts` publish).
4. **Serve Shell Assets with `Cache-Control: no-store`**:
   - Ensure browser reloads always pick up edited built-in components immediately.

Add a self-contained `--smoke` check in `examples/33-session-introspection-and-ui-artifacts/run.ts` covering all behaviors with an offline faux model.
