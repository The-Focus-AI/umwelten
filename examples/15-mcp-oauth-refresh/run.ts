/**
 * Lab 15 — MCP OAuth: sign in once, refresh after.
 *
 * Offline. Starts an mcp-serve OAuth 2.1 server (createMcpServeMount +
 * MemoryStore) on a loopback port with one tool, `whoami`, and an upstream
 * identity provider stub that approves at once. RemoteMcpClient signs in
 * through the real OAuth flow (discovery, DCR, PKCE, loopback callback), with
 * the "browser" replaced by fetch following redirects. The lab then expires
 * the issued access token in the store and calls `whoami` again on the same
 * client.
 *
 *   pnpm exec tsx examples/15-mcp-oauth-refresh/run.ts
 *
 * Prints one PASS/FAIL line per check and exits 1 on any failure.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createMcpServeMount, hashToken, MemoryStore } from "@umwelten/protocols/mcp-serve/index.js";
import { RemoteMcpClient } from "@umwelten/protocols/mcp/client/remote.js";

const USER_ID = "ada@example.test";

interface Counts {
  authorizeRequests: number;
  upstreamApprovals: number;
  grants: Record<string, number>;
  mcp401: number;
}

interface StoredAuth {
  clientInformation?: { client_id: string };
  tokens?: { access_token: string; refresh_token?: string };
}

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** A free loopback port for the client's OAuth callback listener. */
async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await listen(probe);
  await close(probe);
  return port;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Stands in for the person's browser: follows the authorization URL through
 * the server and the upstream stub, then delivers the final redirect to the
 * client's loopback callback. The client opens that listener only after
 * connect() sees the 401, so the last hop retries until it is up.
 */
async function followAsBrowser(start: URL, callbackPrefix: string): Promise<void> {
  let url = start.toString();
  for (let hop = 0; hop < 10 && !url.startsWith(callbackPrefix); hop++) {
    const res = await fetch(url, { redirect: "manual" });
    const location = res.headers.get("location");
    if (!location) throw new Error(`authorization stopped at ${url} with ${res.status}: ${await res.text()}`);
    url = new URL(location, url).toString();
  }
  if (!url.startsWith(callbackPrefix)) throw new Error(`never reached the client callback; last URL ${url}`);
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(url);
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await sleep(50);
    }
  }
}

async function main(): Promise<void> {
  const tmp = await mkdtemp(join(tmpdir(), "lab15-"));
  const authStorePath = join(tmp, "mcp-auth.json");
  const counts: Counts = { authorizeRequests: 0, upstreamApprovals: 0, grants: {}, mcp401: 0 };
  const store = new MemoryStore();
  let base = "";

  const mount = createMcpServeMount({
    name: "lab15-whoami",
    store,
    upstream: {
      name: "stub-idp",
      // The stub identity provider approves immediately: its "authorize page"
      // is a straight redirect back to mcp-serve's upstream callback.
      buildAuthorizeUrl: (callbackUrl, state) =>
        `${callbackUrl}?code=stub-upstream-code&state=${encodeURIComponent(state)}`,
      exchangeCode: async () => {
        counts.upstreamApprovals++;
        return { userId: USER_ID, tokens: { access_token: "up-a", refresh_token: "up-r", expires_at: null } };
      },
      refreshToken: async () => ({ access_token: "up-a2", refresh_token: "up-r2", expires_at: null }),
    },
    registerTools: async (server, userId) => {
      server.registerTool(
        "whoami",
        { description: "Returns the signed-in user id", inputSchema: z.object({}) },
        async () => ({ content: [{ type: "text", text: userId }] }),
      );
    },
  });

  const http = createServer((req, res) => {
    const sub = new URL(req.url ?? "/", "http://x").pathname.replace(/^\//, "");
    if (sub === "oauth/authorize") counts.authorizeRequests++;
    if (sub === "oauth/token") {
      // A second listener sees the same body handleToken reads.
      let body = "";
      req.on("data", (chunk: Buffer) => { body += chunk.toString(); });
      req.on("end", () => {
        const grant = new URLSearchParams(body).get("grant_type") ?? "none";
        counts.grants[grant] = (counts.grants[grant] ?? 0) + 1;
      });
    }
    if (sub === "mcp") res.on("finish", () => { if (res.statusCode === 401) counts.mcp401++; });
    void mount.handle(req, res, sub, base).then((handled) => {
      if (!handled) { res.writeHead(404); res.end(); }
    });
  });

  const oauthPort = await freePort();
  const callbackPrefix = `http://127.0.0.1:${oauthPort}/callback`;
  let client: RemoteMcpClient | undefined;
  let browserError: unknown;

  try {
    base = `http://127.0.0.1:${await listen(http)}`;
    const mcpUrl = `${base}/mcp`;
    client = new RemoteMcpClient({
      serverUrl: mcpUrl,
      label: "lab15",
      authStorePath,
      oauthPort,
      oauthTimeoutMs: 10_000,
      onAuthorizationUrl: (url) => {
        followAsBrowser(url, callbackPrefix).catch((error: unknown) => { browserError = error; });
      },
    });
    const readAuth = async (): Promise<StoredAuth> =>
      JSON.parse(await readFile(authStorePath, "utf-8")) as StoredAuth;
    const whoami = async (): Promise<unknown> => {
      const tool = client?.getTools().whoami;
      if (!tool) throw new Error("server listed no whoami tool");
      const result = (await tool.execute({})) as { success: boolean; data?: unknown; error?: unknown };
      return result.success ? result.data : `error: ${String(result.error)}`;
    };

    // 1. Sign in once.
    await client.connect();
    if (browserError) throw browserError;
    const first = await whoami();
    const signedIn = await readAuth();
    const firstAccess = signedIn.tokens?.access_token;
    const clientId = signedIn.clientInformation?.client_id;
    check(
      "signed-in-once",
      counts.authorizeRequests === 1 && counts.upstreamApprovals === 1 && first === USER_ID && !!firstAccess,
      `${counts.authorizeRequests} authorization request, ${counts.grants.authorization_code ?? 0} authorization_code grant, whoami → ${JSON.stringify(first)}`,
    );
    if (!firstAccess || !clientId) throw new Error("client stored no access token or client id");

    // 2. Expire the access token. ACCESS_TOKEN_TTL is a constant, so rewrite
    // its row through the store's own API with an expiry in the past.
    await store.createToken(hashToken(firstAccess), USER_ID, clientId, "access", new Date(Date.now() - 1_000));
    const before401 = counts.mcp401;
    let after: unknown;
    try {
      after = await whoami();
    } catch (error) {
      after = `threw: ${error instanceof Error ? error.message : String(error)}`;
    }
    const refreshedAccess = (await readAuth()).tokens?.access_token;
    const refreshGrants = counts.grants.refresh_token ?? 0;
    const stored = !refreshedAccess ? "removed" : refreshedAccess === firstAccess ? "unchanged" : "replaced";
    check(
      "refreshed-silently",
      after === USER_ID && refreshGrants === 1 && counts.authorizeRequests === 1 && stored === "replaced",
      `whoami after expiry → ${JSON.stringify(after)}; ${counts.mcp401 - before401} 401 from /mcp, ${refreshGrants} refresh_token grant, ${counts.authorizeRequests} authorization request in total, stored access token ${stored}`,
    );

    // 3. Control: the expired access token on its own is refused.
    const raw = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${firstAccess}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    await raw.body?.cancel();
    check("old-access-refused", raw.status === 401, `expired access token alone → HTTP ${raw.status}`);
  } catch (error) {
    check("lab-ran", false, error instanceof Error ? error.message : String(error));
  } finally {
    await client?.disconnect();
    await close(http);
    await rm(tmp, { recursive: true, force: true });
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(failed === 0 ? `\nAll ${results.length} checks passed.` : `\n${failed} of ${results.length} checks failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

void main();
