# Prompt — Fast Session Submodels

Build `examples/37-session-submodels/run.ts` + `fixtures.ts` to benchmark fast System One classifiers and small chat models on session-level housekeeping signals across 10 multi-turn transcripts:

1. `is_over` (`finished` | `waiting_on_user` | `waiting_on_agent`): calibrated 3-way choice probability and accuracy vs ground truth.
2. `topic_shift` (`bool`): whether the final user message pivots to an unrelated subject (`brierScore` + threshold accuracy).
3. `auto_title`: crisp 3–6 word plain title reflecting the *latest* topic, scored on word count compliance (`<= 7` words) and keyword hit rate.
4. Support native `@earendil-works/pi-ai` `models.classify()` (`openrouter:cloudflare/clef-flash`, `github-copilot:gpt-6-luna-decisions`, `ollama:clef-flash:latest`), Mycel `/v1/decisions`, and auto-discovered structured chat fallback, plus offline `--smoke` verification.
