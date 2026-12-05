---
title: A2A tasks carry ui:// views
track: protocols
status: learned
tests: With createA2ASurface({ uiResources: true }), an A2A task carries the ui:// views its turn produced as text/html URL artifacts on the agent's own origin, behind its bearer token, sandboxed, with an unguessable URL.
needs: [tool-calling]
run: pnpm exec tsx examples/23-a2a-view-artifacts/run.ts
smoke: pnpm exec tsx examples/23-a2a-view-artifacts/run.ts --smoke
---

# A2A tasks carry ui:// views

![A2A tasks carry ui:// views](./preview.png)

```sh
pnpm exec tsx examples/23-a2a-view-artifacts/run.ts --smoke
```

[Lab 13](../13-ui-views-from-tools/) shows a tool's view reaching the person in the chat client. This lab asks whether another agent gets it too. One `DurableAgent` with one plain tool (`show_status`, returning `withUIResources(summary, view)`) runs an offline faux model and is served over A2A with a bearer token. A second copy is served without `uiResources` as a control.

| Check | What it shows |
| --- | --- |
| `card-advertises-html` | The agent card lists `text/html` output |
| `task-carries-view` | `SendMessage` answers with the summary and a `text/html` URL artifact on the agent's origin; fetching it with the token returns the tool's HTML |
| `view-needs-token` | The same URL without the token gets 401 |
| `view-sandboxed` | The view is served with `content-security-policy: sandbox …` |
| `wrong-mac-refused` | Changing one character of the URL's MAC gets 404 |
| `off-without-option` | Without `uiResources` the same turn answers with the summary and no view artifact |

## Break it

In `packages/agent/src/durable/durable-agent.ts`, make `serveUIView` accept a missing identity (`identity = (await identify()) ?? "bypass"`). `view-needs-token` fails and the smoke exits 1.

Split out of Lab 13, whose smoke used to include these checks with authentication turned off for loopback.
