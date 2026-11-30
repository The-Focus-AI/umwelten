# Prompt

```text
Build a self-contained lab under `examples/05-zero-key-agents/`: a per-agent HTTPS man-in-the-middle forward proxy that lets agents call real API URLs (https://api.exa.ai, https://api.firecrawl.dev, https://api.parallel.ai, any MCP server) while holding no API keys.

Read first: `packages/protocols/src/mcp/client/remote.ts`, `packages/habitat/src/durable/durable-habitat.ts`, `packages/pi/src/models.ts` (note `loadEnv()`), and the "zero-secret-habitat-runtime" rule in `docs/specs/orchestration/durable-habitats.md`.

Requirements:
1. `proxy.ts` exports `startMitmProxy(config, options)`. Config is keyed by agent id: `{ token, apis: { [host]: { key: {value}|{env}, auth: {style:"bearer"}|{style:"header", header, prefix?} } } }`. Keys are read from the proxy's environment, never the agent's. Bind 127.0.0.1.
2. Authenticate `agentId:token` from Proxy-Authorization (constant-time compare) else 407. That is the only refusal: the proxy blocks nothing. For `CONNECT host:443` to a host with a key in that agent's config, terminate TLS with a per-host certificate from the proxy's own CA (`createProxyCa`). Every other host, port and plain-HTTP request passes through untouched with the agent's own headers.
3. Inside a keyed tunnel, any method and path is forwarded.
4. Strip authorization, x-api-key, cookie and hop-by-hop headers; pass every other header including all `mcp-*`; force `accept-encoding: identity`; inject that agent's own key.
5. Stream responses back (SSE and MCP Streamable HTTP must not buffer) through a streaming redactor that masks every loaded key, including rotated-out keys, in raw, base64, base64url and percent-encoded forms, even split across chunks. Drop set-cookie and www-authenticate.
6. One JSON audit line per request: timestamp, agentId, method, upstream host, path, status, latencyMs, redactions, decision, reason, keyFingerprint (sha256 prefix), traceId, habitatId.
7. `services.ts` with `webApis({ exa?, firecrawl?, parallel? })` giving each service's host and auth style; `tools.ts` with `createWebTools()` returning `web_search` and `web_fetch` as @umwelten/pi ExecutableTools that call the real URLs and know nothing about the proxy; `agentProxyEnv()` returning HTTPS_PROXY, HTTP_PROXY, NO_PROXY, NODE_USE_ENV_PROXY=1 and NODE_EXTRA_CA_CERTS.
8. `run.ts --smoke` starts the proxy with offline mocks behind the real hostnames (`upstreamOrigins`), runs each check in a separate agent process whose env is only `agentProxyEnv()` plus PATH/HOME, started in a temp dir with no `.env` above it, and checks: zero keys in the agent env, 407, passthrough for hosts without a key (CONNECT and plain HTTP), any method and path with the agent's key, header-echo redaction, SSE split-secret redaction, MCP listTools + callTool on the current protocol version, web tools via all three services, per-agent key fingerprints, a `DurableHabitat` (faux model) calling web_search with no key, key rotation without restarts, and a final scan of all output for key strings. Print a PASS table and exit 0 only if all pass. `--live` uses real services where keys are set and reports SKIP otherwise; `--port 7453` runs interactively and rotates a key on SIGHUP.
Strict TypeScript, no `any`, everything closed in `finally`.
```
