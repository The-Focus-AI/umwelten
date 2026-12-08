# Prompt — Classifier-First Beats Explorer

Build `examples/39-classifier-beats/run.ts` + Substrate components (`session-picker.js`, `session-transcript.js`, `classifier-beats.js`) replacing the heavy `spec-distill` prose-fork Beats panel:

1. Auto-classify finished beats in a single native Pi `models.classify()` pass across 4 signals: `turn_status` (`finished` | `waiting_on_user` | `waiting_on_agent`), `topic_shift` (`bool`), `quality` (`satisfied` | `partial` | `needs_work`), and `has_open_loops` (`bool`), plus lightweight `auto_title` on beat #1 or topic pivots (`>= 0.65`).
2. Support both live `serveAgent` conversations (`/api/clf-beats/live`, surfacing `lastError` and beat-level `error` with a **New thread** recovery button) and historical cross-harness sessions from `@umwelten/sessions` (`/api/clf-beats/sessions`, `/api/clf-beats/history`).
3. Render an interactive **SVG Beat Health & Topic-Shift Strip**, beat timeline rows, calibrated probability bars, and an optional free-form System 2 side-question form (`/api/clf-beats/ask`) with zero `spec-distill`.
4. Include offline `--smoke` tests verifying manifest exclusions (`!ids.has("beats")`), contract validation for all 3 components, historical session discovery/beats, native `Provider.classifiers` scoring, side questions, live turn auto-classification, and errored beat classification.
