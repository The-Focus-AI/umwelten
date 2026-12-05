---
title: MCP OAuth sign-in once, refresh after
track: protocols
status: learned
tests: RemoteMcpClient signs in to an mcp-serve OAuth 2.1 server once, and after its access token expires it keeps calling tools by refreshing, without a second sign-in.
needs: [tool-calling]
run: pnpm exec tsx examples/15-mcp-oauth-refresh/run.ts
smoke: pnpm exec tsx examples/15-mcp-oauth-refresh/run.ts
---

# MCP OAuth sign-in once, refresh after

Built from [`PROMPT.md`](./PROMPT.md). What it taught us is in [`FINDINGS.md`](./FINDINGS.md).

![MCP OAuth sign-in once, refresh after](./preview.png)

An agent that uses an OAuth-protected MCP server shouldn't send its person back to a sign-in page every hour. This lab signs `RemoteMcpClient` (`packages/protocols/src/mcp/client/remote.ts`) in to an `mcp-serve` server (`createMcpServeMount`, `MemoryStore`, a stub upstream identity provider) once, expires the access token, and checks the next tool call succeeds by refreshing, with no second authorization request.

The checks:

| Check | What it shows |
| --- | --- |
| `signed-in-once` | The first connect runs one authorization request and a tool call returns the signed-in user |
| `refreshed-silently` | After the access token expires, the next tool call succeeds, the server saw a `refresh_token` grant, and there was no second authorization request |
| `old-access-refused` | The expired access token on its own gets 401 (the control: refresh is what made the call work) |

## Run it

```bash
pnpm exec tsx examples/15-mcp-oauth-refresh/run.ts
```

Offline, about two seconds, no keys. Everything runs on loopback:

1. An `mcp-serve` server (`createMcpServeMount` + `MemoryStore`) with one tool, `whoami`, and an upstream identity provider stub whose "authorize page" redirects straight back.
2. `RemoteMcpClient` with a temp `authStorePath` and an `onAuthorizationUrl` that plays the browser: it follows the redirects with `fetch` and lands on the client's own `127.0.0.1:<oauthPort>/callback`. Discovery, client registration, PKCE and the code exchange are the real ones.
3. The lab rewrites the issued access token's row in the store with an expiry in the past, then calls `whoami` again on the same client.

The server counts authorization requests and token grants by `grant_type`, so the checks come from what the server saw, not from what the client says.

## Break it

Make `mcp-serve`'s token endpoint refuse refresh grants: in `packages/protocols/src/mcp-serve/oauth/token.ts`, change `if (grantType === 'refresh_token')` to `if (false)`. The smoke exits 1:

```text
FAIL refreshed-silently: whoami after expiry → "threw: Unsupported grant_type: refresh_token"; 1 401 from /mcp, 1 refresh_token grant, 1 authorization request in total, stored access token unchanged
```

## Moved out

- **`ui://` views from an MCP tool** are already covered by Lab 13 (summary to the model, view to the user) and the `preserve-mcp-ui-embedded-resources` client tests.
- **Discovery labelling a 401 as `oauth-required`** is covered by `packages/protocols/src/discovery/discover.test.ts` since D-30.

## Known going in

- `mcp-serve`'s access-token lifetime is a constant (`ACCESS_TOKEN_TTL = 3600` in `oauth/token.ts`), so the lab expires the token through the store, not by waiting.
- The client stores tokens in a file (`authStorePath`, default `~/.umwelten/mcp-auth/`); the lab must point it at a temp dir.
