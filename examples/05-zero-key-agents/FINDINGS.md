# What we learned

## Why MITM instead of a reverse proxy

The first build was a reverse proxy (`/egress/<service>/*`, 16/16 checks). It had two problems:
- **Agents had to know about it.** Only tools written against the proxy's own URL went through it. An unmodified SDK, or `curl https://api.exa.ai` from `bash`, went around it.
- **Keys were per route, not per agent.** Every agent that could use Exa shared one key, so there was no per-agent billing or rate limiting.

With MITM, agents call the real URLs with ordinary clients. Their environment holds only `HTTPS_PROXY=http://<agentId>:<token>@…`, `NODE_EXTRA_CA_CERTS` and `NODE_USE_ENV_PROXY=1`. The proxy config is keyed by agent, so each agent gets its own keys.

## Answers

- **Secret isolation:** Each check runs a separate agent process. A scan of 14 key forms (7 keys, each raw and base64) across 18,546 bytes of agent output, runner output and audit log found 0 hits. An upstream that echoes the auth header it received gets `[REDACTED_VAULT_SECRET]` in place of raw and base64, and the audit record carries `redactions: 2` and an ALERT.
- **No blocking (changed 2026-11-30):** The first build also enforced per-agent host, method and path rules (403) and rejected path-traversal variants (400). Those came from the lab's own prompt, not a requirement, and were removed. Now the only refusal is bad proxy credentials (407, before any upstream contact). Hosts with no key for the agent pass through untouched, over CONNECT or plain HTTP. Two agents still reach Exa with different keys.
- **SSE and MCP:** SSE streams through TLS: the first frame arrived about 234 ms before the upstream finished. The redactor caught a key split at every point, across 2,460 split combinations. MCP `listTools` and `callTool` ran through the proxy on protocol `2026-07-28`, and an echoed MCP bearer was masked.
- **Rotation:** `reload(config)` (or `SIGHUP` in `--port` mode) swapped the REST key while the agent kept its token. Rotated-out keys stay in the redactor.

## Gotchas

- **A plain-HTTP proxy request for an `https://` URL crashed the proxy.** `http.request` throws synchronously on a non-`http:` URL, which killed the process for every agent. It now answers 400 with an audit record, and failed or aborted plain-HTTP forwards are audited too. The smoke checks the proxy still serves afterwards.

- **`@umwelten/pi` loads `.env` on import.** The first MITM smoke failed "agent env holds zero upstream keys" even with a clean child environment: importing `@umwelten/pi` runs `loadEnv()`, which loaded `~/.env` and gave the agent `MYCEL_API_KEY`. The lab now starts agents in a temp directory. `loadEnv()` in `packages/pi` is unchanged, so any agent started under a directory with a `.env` above it still picks up keys.
- **Forward every `mcp-*` header.** Forwarding a fixed header list dropped `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*`. MCP still worked, but silently downgraded to protocol `2025-11-25`. The smoke now fails on a downgrade.
- **Force `accept-encoding: identity`.** The redactor can only match plaintext, so the proxy asks upstreams for uncompressed responses.
- **Don't block the proxy's event loop.** A test that ran `curl` with `spawnSync` in the proxy's own process hung, because the proxy couldn't answer. Use async `execFile`.
- **Certificates:** `@peculiar/x509` needed a `reflect-metadata` polyfill and churned the lockfile; `node-forge` worked with no extra setup.

## Not tested

- **Real Exa, Firecrawl and Parallel.** No keys were set, so `--smoke --live` skips those 3 checks. Request and response shapes follow the services' current docs.
- **A real model.** The `DurableHabitat` check uses a faux model that calls `web_search`. [Lab 02](../02-mycel-model-selection/) covers the Mycel model path.
- **Known limits:** an agent that ignores `HTTPS_PROXY` goes direct, so the network must block direct egress. The proxy speaks HTTP/1.1 only, and clients that pin certificates fail closed.
