---
title: An A2A habitat as an MCP tool
track: tools-ui
status: proposed
tests: Through a thin A2A→MCP bridge, an ordinary MCP client calls an A2A habitat as one tool and gets its text answer plus its ui:// view as an MCP embedded resource, without ever holding the habitat's A2A token.
needs: [tool-calling]
run:
smoke:
---

# An A2A habitat as an MCP tool

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

Most hosts (pi, Claude Desktop, Cursor) speak MCP, not A2A. This lab puts a thin bridge in front of a `DurableHabitat`'s A2A surface so an MCP client can call it as one tool, `ask_<agent>`, and still get the view the habitat's turn produced.

The bridge has to translate what the habitat really sends. With `createA2ASurface({ uiResources: true })` a completed task carries each view as a `text/html` **URL artifact** on the agent's origin, behind its bearer token (see [Lab 23](../23-a2a-view-artifacts/)). The bridge fetches that URL with the token it holds and returns the HTML as an MCP `EmbeddedResource` under the view's original `ui://` URI.

The checks the build should end with:

| Check | What it shows |
| --- | --- |
| `answer-arrives` | The MCP tool result's text is the habitat's answer |
| `view-arrives` | The result carries one `ui://` embedded resource with the habitat's view HTML, under the URI the habitat's tool gave it |
| `token-stays-in-bridge` | Nothing the MCP client receives contains the A2A token or a `/a2a/ui/` URL |

## Moved out

- **Probing any URL as A2A or MCP** (`discoverAgentEndpoint`) was the other half. Its two bugs, ignoring `supportedInterfaces` and labelling bearer-only MCP as OAuth, were fixed with regression tests (D-30); a URL inspector UI can be its own lab later.

## Known going in

- `packages/habitat/src/ui-resources.ts` still exports `uiResourceToA2APart` (`text/html+mcp` DataParts), but the habitat's A2A surface doesn't use it; don't build the bridge against that shape.
- pi-a2a 0.5.1 also requires the token for the agent card.
