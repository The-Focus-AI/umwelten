/**
 * Agent-side web tools. They call the REAL Exa / Firecrawl / Parallel URLs
 * with no API key; the agent process is launched with `agentProxyEnv()`, so
 * Node's `fetch` tunnels through the MITM proxy, which injects this agent's
 * key. Nothing here knows about the proxy.
 *
 * `createWebTools()` returns Umwelten `ExecutableTool`s (`@umwelten/pi`
 * `tool()`), which plug into `DurableHabitat.open({ tools })` or a
 * pi-durable extension via `bridgeUmweltenToolsToExtension`.
 */

import { tool, type ExecutableTool } from "@umwelten/pi";
import { z } from "zod";
import { WEB_SERVICES, type WebService } from "./services.js";

export interface WebToolsOptions {
  /** Provider for `web_search` (default `exa`). */
  searchProvider?: WebService;
  /** Provider for `web_fetch` (default `firecrawl`). */
  fetchProvider?: WebService;
  /** Sent as `x-habitat-id` for audit correlation. */
  habitatId?: string;
  /** Returns the current `x-trace-id`, if any. */
  traceId?: () => string | undefined;
}

export interface WebSearchInput {
  query: string;
  numResults?: number;
}

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  provider: WebService;
  query: string;
  results: WebSearchHit[];
}

export interface WebFetchInput {
  url: string;
  objective?: string;
}

export interface WebFetchResult {
  provider: WebService;
  url: string;
  title: string;
  content: string;
}

export interface WebTools {
  web_search: ExecutableTool<WebSearchInput, WebSearchResult>;
  web_fetch: ExecutableTool<WebFetchInput, WebFetchResult>;
}

const webSearchInput = z.object({
  query: z.string().min(1).describe("What to search the web for"),
  numResults: z.number().int().min(1).max(20).optional().describe("Max results (default 5)"),
});

const webFetchInput = z.object({
  url: z.string().url().describe("Page to fetch and convert to markdown/text"),
  objective: z.string().optional().describe("Optional focus for extraction (Parallel)"),
});

// ── Upstream response shapes (only the fields the tools read) ─────────────

const exaResults = z.object({
  results: z.array(
    z.object({
      title: z.string().nullish(),
      url: z.string(),
      highlights: z.array(z.string()).nullish(),
      text: z.string().nullish(),
    }),
  ),
});

const firecrawlSearch = z.object({
  data: z.object({
    web: z.array(z.object({ title: z.string().nullish(), url: z.string(), description: z.string().nullish() })).nullish(),
  }),
});

const firecrawlScrape = z.object({
  data: z.object({
    markdown: z.string().nullish(),
    metadata: z.object({ title: z.string().nullish() }).nullish(),
  }),
});

const parallelResults = z.object({
  results: z.array(
    z.object({
      title: z.string().nullish(),
      url: z.string(),
      excerpts: z.array(z.string()).nullish(),
      full_content: z.string().nullish(),
    }),
  ),
});

async function callApi(
  opts: WebToolsOptions,
  service: WebService,
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (opts.habitatId) headers["x-habitat-id"] = opts.habitatId;
  const traceId = opts.traceId?.();
  if (traceId) headers["x-trace-id"] = traceId;

  const res = await fetch(`https://${WEB_SERVICES[service].host}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${service} returned HTTP ${res.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as unknown;
}

export async function webSearch(opts: WebToolsOptions, input: WebSearchInput, signal?: AbortSignal): Promise<WebSearchResult> {
  const provider = opts.searchProvider ?? "exa";
  const n = input.numResults ?? 5;
  let results: WebSearchHit[];
  if (provider === "exa") {
    const r = exaResults.parse(
      await callApi(opts, "exa", "/search", { query: input.query, numResults: n, type: "auto", contents: { highlights: true } }, signal),
    );
    results = r.results.map((x) => ({
      title: x.title ?? "",
      url: x.url,
      snippet: (x.highlights ?? []).join(" … ") || (x.text ?? "").slice(0, 300),
    }));
  } else if (provider === "firecrawl") {
    const r = firecrawlSearch.parse(await callApi(opts, "firecrawl", "/v2/search", { query: input.query, limit: n }, signal));
    results = (r.data.web ?? []).map((x) => ({ title: x.title ?? "", url: x.url, snippet: x.description ?? "" }));
  } else {
    const r = parallelResults.parse(
      await callApi(
        opts,
        "parallel",
        "/v1/search",
        { objective: input.query, search_queries: [input.query], advanced_settings: { max_results: n } },
        signal,
      ),
    );
    results = r.results.map((x) => ({ title: x.title ?? "", url: x.url, snippet: (x.excerpts ?? []).join(" … ") }));
  }
  return { provider, query: input.query, results: results.slice(0, n) };
}

export async function webFetch(opts: WebToolsOptions, input: WebFetchInput, signal?: AbortSignal): Promise<WebFetchResult> {
  const provider = opts.fetchProvider ?? "firecrawl";
  if (provider === "firecrawl") {
    const r = firecrawlScrape.parse(
      await callApi(opts, "firecrawl", "/v2/scrape", { url: input.url, formats: ["markdown"], onlyMainContent: true }, signal),
    );
    return { provider, url: input.url, title: r.data.metadata?.title ?? "", content: r.data.markdown ?? "" };
  }
  if (provider === "exa") {
    const r = exaResults.parse(await callApi(opts, "exa", "/contents", { urls: [input.url], text: true }, signal));
    const page = r.results[0];
    return { provider, url: input.url, title: page?.title ?? "", content: page?.text ?? "" };
  }
  const r = parallelResults.parse(
    await callApi(
      opts,
      "parallel",
      "/v1/extract",
      { urls: [input.url], ...(input.objective ? { objective: input.objective } : {}), advanced_settings: { full_content: true } },
      signal,
    ),
  );
  const page = r.results[0];
  return {
    provider,
    url: input.url,
    title: page?.title ?? "",
    content: page?.full_content ?? (page?.excerpts ?? []).join("\n\n"),
  };
}

export function createWebTools(opts: WebToolsOptions = {}): WebTools {
  return {
    web_search: tool<WebSearchInput, WebSearchResult>({
      description: `Search the web (${opts.searchProvider ?? "exa"}). Returns titles, URLs and snippets.`,
      inputSchema: webSearchInput,
      execute: (args, ctx) => webSearch(opts, args, ctx.abortSignal),
    }),
    web_fetch: tool<WebFetchInput, WebFetchResult>({
      description: `Fetch one web page as markdown/text (${opts.fetchProvider ?? "firecrawl"}).`,
      inputSchema: webFetchInput,
      execute: (args, ctx) => webFetch(opts, args, ctx.abortSignal),
    }),
  };
}
