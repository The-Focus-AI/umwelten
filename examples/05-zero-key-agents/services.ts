/**
 * Exa, Firecrawl and Parallel as per-agent API entries for the MITM proxy.
 * Each pins the real host, the auth header style the provider documents, the
 * env var conventionally holding its key. Any path on the host works.
 *
 *   exa        api.exa.ai         x-api-key: <key>
 *   firecrawl  api.firecrawl.dev  Authorization: Bearer <key>
 *   parallel   api.parallel.ai    x-api-key: <key>
 */

import type { AgentApi, SecretSource, UpstreamAuth } from "./proxy.js";

export type WebService = "exa" | "firecrawl" | "parallel";

export const WEB_SERVICE_NAMES: readonly WebService[] = ["exa", "firecrawl", "parallel"];

export interface WebServiceSpec {
  host: string;
  envVar: string;
  auth: UpstreamAuth;
}

export const WEB_SERVICES: Record<WebService, WebServiceSpec> = {
  exa: {
    host: "api.exa.ai",
    envVar: "EXA_API_KEY",
    auth: { style: "header", header: "x-api-key" },
  },
  firecrawl: {
    host: "api.firecrawl.dev",
    envVar: "FIRECRAWL_API_KEY",
    auth: { style: "bearer" },
  },
  parallel: {
    host: "api.parallel.ai",
    envVar: "PARALLEL_API_KEY",
    auth: { style: "header", header: "x-api-key" },
  },
};

/**
 * API entries for one agent, keyed by host. Pass the key each service should
 * use FOR THIS AGENT, e.g. `webApis({ exa: { env: "EXA_API_KEY_RESEARCHER" } })`.
 */
export function webApis(keys: Partial<Record<WebService, SecretSource>>): Record<string, AgentApi> {
  const out: Record<string, AgentApi> = {};
  for (const name of WEB_SERVICE_NAMES) {
    const key = keys[name];
    if (!key) continue;
    const spec = WEB_SERVICES[name];
    out[spec.host] = { key, auth: spec.auth };
  }
  return out;
}

/** Services whose conventional key env var is set in this (proxy) process. */
export function servicesWithEnvKeys(env: NodeJS.ProcessEnv = process.env): WebService[] {
  return WEB_SERVICE_NAMES.filter((s) => Boolean(env[WEB_SERVICES[s].envVar]));
}
