# Prompt

```text
Build a self-contained script that opens a DurableHabitat with one plain @umwelten/pi tool returning withUIResources(summary, buildHabitatUIResource(view)), driven by a scripted faux model that calls the tool once and then answers from its summary. Serve it over A2A with createA2ASurface({ uiResources: true, bearerToken }) on a loopback HTTP server, plus a second copy without uiResources as a control. Check, one PASS/FAIL line each and exit 1 on any failure: the card lists text/html output; SendMessage answers with the summary and a text/html URL artifact on the agent's origin that returns the tool's HTML with the token; the same URL without the token is refused; the view is served with a sandbox CSP; a URL with one changed MAC character gets 404; the control answers without a view artifact.
```
