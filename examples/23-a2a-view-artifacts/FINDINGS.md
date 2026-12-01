# What we learned

## The answer

Another agent gets the view, and only with the token. With `uiResources: true` a completed task carries each `ui://` view as a `text/html` URL artifact under `/a2a/ui/…` on the agent's own origin. Fetching it needs the same bearer token as `/a2a` (401 without), it's served with a `sandbox` CSP, and a URL with a wrong MAC gets 404. Without the option the same turn carries the summary only.

## What going through it found

- **Lab 13 never tested the authentication.** Its A2A checks ran with `allowUnauthenticatedLoopback`, so a view server that ignored the token passed them. This lab sets a bearer token; bypassing the identity check in `serveUIView` fails `view-needs-token`.
- **A first break test passed by mistake.** `"bypass" ?? auth ? await auth(req) : …` parses as `("bypass" ?? auth) ? …`, so auth still ran. A break test has to be checked for actually breaking something.

## Gotchas

- **pi-a2a 0.5.1 authenticates the agent card too.** `GET /.well-known/agent-card.json` gets 401 without the token, so a client has to know the token before it can read the `securitySchemes` the card advertises. A2A expects the public card to be readable; this is upstream behavior in `a2aHttpHandler`, not changed here.
- **Views are served on the agent's origin** because pi-a2a only accepts URL artifacts there; a separate view host wouldn't work.
- **The URL's MAC key is per surface instance.** Restarting the agent invalidates every view URL it handed out.

## Not tested

- A2A streaming (`SendStreamingMessage`) artifacts.
- More than one view per turn (the surface sends at most four).
- A real A2A client rendering the view.

## Smoke run

```text
  PASS  card-advertises-html: card lists text/html output
  PASS  task-carries-view: answer has the summary; view URL on the agent's origin → 200, the tool's HTML
  PASS  view-needs-token: without the bearer token → 401
  PASS  view-sandboxed: content-security-policy: sandbox allow-scripts allow-forms
  PASS  wrong-mac-refused: one changed character in the URL → 404
  PASS  off-without-option: without uiResources: summary present, view artifact absent

  6/6 passed
```
