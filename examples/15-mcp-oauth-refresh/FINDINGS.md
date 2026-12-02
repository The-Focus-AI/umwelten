# What we learned

## The answer

Yes. `RemoteMcpClient` signs in once and then survives access-token expiry by itself. After the lab expired the access token in the store, the next `whoami` call got one 401, the client made one `refresh_token` grant, stored the new tokens and retried, and the call returned the user. There was no second authorization request. No code had to change.

## Findings

- **The refresh happens in the SDK transport, not in `RemoteMcpClient`.** `StreamableHTTPClientTransport` answers a 401 by running the SDK's `auth()` with the stored refresh token and retrying the request. `RemoteMcpClient` only supplies the token file (`FileOAuthClientProvider`), so any host that passes an `authStorePath` gets refresh for free.
- **A refused refresh used to fail the call instead of signing in again (fixed, D-54).** When the token endpoint answers `invalid_grant`, the SDK deletes the stored tokens and starts a new authorization, but `RemoteMcpClient` only waited for a sign-in inside `connect()`, so the tool call threw `Unauthorized`. Tool calls now finish that sign-in, reconnect and retry once. Fixing it also found that the client's callback page left keep-alive sockets open, so a second sign-in's redirect went to the old, finished listener; it now answers `Connection: close`. Covered by `packages/protocols/src/mcp/client/remote.test.ts`.
- **The access token's lifetime can't be configured.** `ACCESS_TOKEN_TTL` is a constant (one hour), so a test can't make a token expire by waiting a few seconds. The lab expires it with the store's own `createToken`, writing the same hash with an expiry in the past.
- **mcp-serve rotates refresh tokens.** A refresh grant deletes the old refresh token and issues a new pair, so the client has to save the new refresh token each time. It does.
- **An OAuth sign-in can be tested without a browser.** `onAuthorizationUrl` lets the lab follow the authorization URL with `fetch` (`redirect: "manual"`) to the client's loopback callback. The callback listener starts only after `connect()` sees the 401, so the last hop retries until it's up.

## Not tested

- **Two clients sharing one token file.** Rotation means two processes refreshing at once could each invalidate the other's refresh token.
- **`NeonStore`.** The lab uses `MemoryStore`; the Postgres store has the same interface but wasn't run.
- **A real identity provider.** The upstream stub approves at once and is never asked to refresh, because mcp-serve refreshes its own tokens without calling upstream.

## Smoke run

```text
PASS signed-in-once: 1 authorization request, 1 authorization_code grant, whoami → "ada@example.test"
PASS refreshed-silently: whoami after expiry → "ada@example.test"; 1 401 from /mcp, 1 refresh_token grant, 1 authorization request in total, stored access token replaced
PASS old-access-refused: expired access token alone → HTTP 401
```
