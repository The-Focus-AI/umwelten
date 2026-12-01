# Prompt

```text
Build `examples/15-mcp-oauth-refresh/run.ts`: a self-contained, offline lab that checks RemoteMcpClient signs in to an OAuth 2.1 MCP server once and then survives access-token expiry by refreshing, without a second sign-in.

Read first: `packages/protocols/src/mcp/client/remote.ts` (RemoteMcpClient options `authStorePath`, `oauthPort`, `onAuthorizationUrl`, `interactiveAuth`), `packages/protocols/src/mcp-serve/mount.ts`, `server.ts`, `memory-store.ts` and `oauth/token.ts`, and `packages/protocols/src/mcp-serve/mount.test.ts` for how its tests stub the upstream identity provider.

1. On loopback ephemeral ports, start an mcp-serve server (createMcpServeMount + MemoryStore) with one tool, `whoami`, that returns the signed-in user id, and a stub upstream identity provider that approves immediately.
2. Connect RemoteMcpClient with a temp `authStorePath` and an `onAuthorizationUrl` that follows the authorization URL with fetch (redirect: "manual") through the upstream stub back to the client's loopback callback, so no browser opens. Count authorization requests and token-endpoint grants by type.
3. Expire the issued access token through the MemoryStore (ACCESS_TOKEN_TTL is a constant), then call `whoami` again on the same client.
4. Print one PASS/FAIL line per check and exit 1 on any failure: signed-in-once (one authorization request; `whoami` returns the user); refreshed-silently (the call after expiry succeeds, the server saw one refresh_token grant, still one authorization request); old-access-refused (the expired access token alone gets 401).
5. Strict TypeScript, no `any`; clean up servers and the temp dir in `finally`. Add README frontmatter (status built), and a FINDINGS.md with what building it taught us.
```
