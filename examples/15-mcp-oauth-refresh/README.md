---
title: MCP OAuth sign-in once, refresh after
track: tools-ui
status: proposed
tests: RemoteMcpClient signs in to an mcp-serve OAuth 2.1 server once, and after its access token expires it keeps calling tools by refreshing, without a second sign-in.
needs: [tool-calling]
run:
smoke:
---

# MCP OAuth sign-in once, refresh after

Not built yet. [`PROMPT.md`](./PROMPT.md) is the prompt to build it from.

An agent that uses an OAuth-protected MCP server shouldn't send its person back to a sign-in page every hour. This lab signs `RemoteMcpClient` (`packages/protocols/src/mcp/client/remote.ts`) in to an `mcp-serve` server (`createMcpServeMount`, `MemoryStore`, a stub upstream identity provider) once, expires the access token, and checks the next tool call succeeds by refreshing, with no second authorization request.

The checks the build should end with:

| Check | What it shows |
| --- | --- |
| `signed-in-once` | The first connect runs one authorization request and a tool call returns the signed-in user |
| `refreshed-silently` | After the access token expires, the next tool call succeeds, the server saw a `refresh_token` grant, and there was no second authorization request |
| `old-access-refused` | The expired access token on its own gets 401 (the control: refresh is what made the call work) |

## Moved out

- **`ui://` views from an MCP tool** are already covered by Lab 13 (summary to the model, view to the user) and the `preserve-mcp-ui-embedded-resources` client tests.
- **Discovery labelling a 401 as `oauth-required`** is covered by `packages/protocols/src/discovery/discover.test.ts` since D-30.

## Known going in

- `mcp-serve`'s access-token lifetime is a constant (`ACCESS_TOKEN_TTL = 3600` in `oauth/token.ts`), so the lab expires the token through the store, not by waiting.
- The client stores tokens in a file (`authStorePath`, default `~/.umwelten/mcp-auth/`); the lab must point it at a temp dir.
