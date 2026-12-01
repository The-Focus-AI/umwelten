# What we learned

Not run yet. When it is, record the scorecard (offline and live), whether pull mode held UI SDK's reported 2-call result inside a sandboxed iframe, and which hosts or renderers supported app-provided tools.

Design findings so far:

- **The lab tested two things.** It also asked whether destructive actions stay gated on a person approved as the viewing user. That needs a verified speaker in the view host, and `runWithSpeaker` exists only in the archived ADR 0005, so the gate moved out until identity reaches the view.
- **Its prompt pointed at paths that don't exist** (`examples/lab-10-agent-operable-ui/`, `examples/15-mcp-oauth-ui-roundtrip/`) and at a direct vendor model for live runs. It now uses this folder and `mycel:` models.
- **`@ui-sdk/web` is real**, contrary to the review that flagged it: it's on npm at `0.1.0-beta.23`.
