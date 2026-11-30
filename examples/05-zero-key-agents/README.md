---
title: Agents hold no API keys
track: run-models
status: learned
tests: Agents call real API URLs with no keys while a per-agent HTTPS proxy injects each agent's own key and redacts any key that comes back.
needs: [tool-calling]
run: pnpm exec tsx examples/05-zero-key-agents/run.ts --port 7453
smoke: pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/XJNcgvJ0dEo
---

# Agents hold no API keys

[`presentation.html`](./presentation.html) ([published copy](https://artifacts.thefocus.ai/a/XJNcgvJ0dEo)) is a 7-slide deck in the style of [Lab 01's deck](../06-durable-crash-resume/presentation.html), covering the per-agent config, enforcement order, streaming redaction and how the web tools plug into a `DurableHabitat`. Open it in a browser and use the arrow keys, `N` for speaker notes, `G` for the slide grid.

Agents call the **real** API URLs (`https://api.exa.ai/search`, `https://api.firecrawl.dev/v2/scrape`, …) with ordinary clients: SDKs, `fetch`, `curl`, or MCP clients. They hold no API key. The only thing in their environment is a proxy address with their own agent id and token, plus the proxy's CA:

```sh
HTTPS_PROXY=http://researcher:<proxy-token>@127.0.0.1:7453
NODE_EXTRA_CA_CERTS=/path/to/proxy-ca.pem   # curl: --cacert; Python: SSL_CERT_FILE / REQUESTS_CA_BUNDLE
NODE_USE_ENV_PROXY=1                        # Node >= 24: make built-in fetch honor HTTPS_PROXY
```

For each `CONNECT host:443`, the proxy:
1. Authenticates the agent from `Proxy-Authorization`.
2. Refuses hosts that aren't in that agent's config.
3. Terminates TLS with a per-host certificate signed by its own CA.

For each request inside the tunnel, it:
1. Applies the agent's method and path rules.
2. Strips any credentials the agent sent.
3. Injects **that agent's own key** for that API, in the header style the API expects.
4. Streams the response back through a redactor that masks every vault key: raw, base64, base64url, or percent-encoded, even when split across chunks.

## Run

```zsh
pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke          # offline mocks, PASS table, exit 0/1
pnpm exec tsx examples/05-zero-key-agents/run.ts --port 7453      # interactive; prints agent env + curl lines, live audit
pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke --live   # web APIs hit the real services (keys from proxy env)
```

Each smoke check runs a separate agent process (`agent.ts`) whose environment is only `agentProxyEnv()` plus `PATH`/`HOME`. In offline mode, `upstreamOrigins` points the real hostnames at loopback mocks. The agent still sees `https://api.exa.ai` and a valid certificate. In `--port` mode, `SIGHUP` rotates the REST key in-process.

## Per-agent config

```ts
const proxy = await startMitmProxy({
  agents: {
    researcher: {
      token: "ag_researcher_9f",                       // proxy password for this agent
      apis: {
        ...webApis({                                   // Exa/Firecrawl/Parallel with the right auth style
          exa: { env: "EXA_API_KEY_RESEARCHER" },      // this agent's own Exa key
          firecrawl: { env: "FIRECRAWL_API_KEY" },
        }),
        "api.github.com": {
          key: { env: "GITHUB_RO_TOKEN" },
          auth: { style: "bearer" },
        },
      },
    },
    scout: { token: "ag_scout_2c", apis: webApis({ exa: { env: "EXA_API_KEY_SCOUT" } }) },
  },
}, { port: 7453, ca, auditFile: "audit.jsonl" });
```

## API

```ts
// proxy.ts
startMitmProxy(config: MitmProxyConfig, options?: MitmProxyOptions): Promise<MitmProxyHandle>
//   options: { host?="127.0.0.1", port?=0, ca?, auditFile?, onAudit?(r), upstreamOrigins?, maxRequestBytes?=5MB }
//   handle:  { url, port, caCertPem, audit(), reload(config), close() }
agentProxyEnv({ proxyUrl, agentId, token, caCertPath }) // -> HTTPS_PROXY, HTTP_PROXY, NO_PROXY, NODE_USE_ENV_PROXY, NODE_EXTRA_CA_CERTS
createProxyCa(commonName?) -> { certPem, keyPem }        // persist and pass as options.ca to keep agents' trust
createStreamRedactor(secrets) / redactString(text, secrets)

interface MitmProxyConfig { agents: Record<string /*agentId*/, AgentConfig> }
interface AgentConfig     { token: string; apis: Record<string /*host*/, AgentApi> }
interface AgentApi {
  key: { value: string } | { env: string };      // env is read from the PROXY's environment
  auth: { style: "bearer" } | { style: "header"; header: string; prefix?: string };
}

// services.ts
WEB_SERVICES                          // exa | firecrawl | parallel -> host, auth, envVar
webApis({ exa?, firecrawl?, parallel? }: SecretSource per service) -> Record<host, AgentApi>
servicesWithEnvKeys(env?)

// tools.ts — the agent side; knows nothing about the proxy
createWebTools({ searchProvider?="exa", fetchProvider?="firecrawl", habitatId?, traceId? })
  // -> { web_search, web_fetch } as @umwelten/pi ExecutableTools, for DurableHabitat.open({ tools })
webSearch(opts, { query, numResults? }) -> { provider, query, results: { title, url, snippet }[] }
webFetch(opts, { url, objective? })     -> { provider, url, title, content }
```

| Service | Host | Auth injected | Conventional env |
|---|---|---|---|
| exa | `api.exa.ai` | `x-api-key` | `EXA_API_KEY` |
| firecrawl | `api.firecrawl.dev` | `Authorization: Bearer` | `FIRECRAWL_API_KEY` |
| parallel | `api.parallel.ai` | `x-api-key` | `PARALLEL_API_KEY` |

Each audit record is one JSON line with these fields: `timestamp, agentId, method, upstream (host), path, status, latencyMs, redactions, decision, reason?, keySource?, keyFingerprint? (sha256 prefix), traceId?, habitatId?`.

## What the proxy does

The proxy blocks nothing. The only thing it checks is who the agent is, so it knows whose keys to inject.

1. **Authentication:** missing or wrong `agentId:token` → **407**. That is the only refusal.
2. **Host with a key for this agent** (`CONNECT host:443`): the proxy terminates TLS, then for every request, whatever the method or path:
   - Removes `authorization`, `x-api-key`, `cookie` and hop-by-hop headers, and passes everything else, including all `mcp-*` headers.
   - Forces `accept-encoding: identity`, so the redactor sees plaintext.
   - Injects the agent's key.
   - Streams the response back with `set-cookie` and `www-authenticate` dropped and the rest redacted. The body goes through the streaming redactor, which masks every key loaded for any agent, including keys rotated out since.
3. **Anything else** (other hosts, other ports, plain HTTP): passed through untouched as a plain tunnel or forward, with the agent's own headers. The audit records it as `passthrough`.

## Caveats

- **Bypass:** an agent that ignores `HTTPS_PROXY`, or uses a client that doesn't honor it, goes direct. The agent network must therefore block direct egress. This is already required by the `zero-secret-habitat-runtime` rule in `docs/specs/orchestration/durable-habitats.md`.
- **Implicit `.env` loading:** importing `@umwelten/pi` loads the nearest `.env` above the process cwd (`packages/pi/src/models.ts`, `loadEnv()`). Start agents in a directory with no `.env` above it, or they'll pick up keys regardless of their environment. `run.ts` starts them in a temp dir for this reason.
- **TLS:** the proxy handles HTTP/1.1 only and doesn't do certificate pinning. Clients that pin certificates fail closed.
