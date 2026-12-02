/**
 * RemoteMcpClient OAuth against a real mcp-serve mount on loopback.
 *
 * The "browser" is fetch following the authorization URL through the server
 * and an upstream stub that approves at once, to the client's own callback.
 */

import { describe, it, expect } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { RemoteMcpClient } from './remote.js';
import { createMcpServeMount } from '../../mcp-serve/mount.js';
import { MemoryStore } from '../../mcp-serve/memory-store.js';
import { hashToken } from '../../mcp-serve/oauth/token.js';

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return (server.address() as AddressInfo).port;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
}

/** Follow redirects to the client's callback; its listener may not be up yet, so retry the last hop. */
async function followAsBrowser(start: URL, callbackPrefix: string): Promise<void> {
  let url = start.toString();
  for (let hop = 0; hop < 10 && !url.startsWith(callbackPrefix); hop++) {
    const res = await fetch(url, { redirect: 'manual' });
    const location = res.headers.get('location');
    if (!location) throw new Error(`authorization stopped at ${url} with ${res.status}`);
    url = new URL(location, url).toString();
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(url);
      return;
    } catch (error) {
      if (attempt >= 50) throw error;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}

describe('RemoteMcpClient OAuth', () => {
  it('signs in again mid-session when the refresh token is refused, and the call succeeds', async () => {
    const store = new MemoryStore();
    let authorizeRequests = 0;
    let base = '';
    const mount = createMcpServeMount({
      name: 'whoami',
      store,
      upstream: {
        name: 'stub',
        buildAuthorizeUrl: (callbackUrl, state) => `${callbackUrl}?code=c&state=${encodeURIComponent(state)}`,
        exchangeCode: async () => ({ userId: 'user-1', tokens: { access_token: 'a', refresh_token: 'r', expires_at: null } }),
        refreshToken: async () => ({ access_token: 'a2', refresh_token: 'r2', expires_at: null }),
      },
      registerTools: async (server, userId) => {
        server.registerTool('whoami', { description: 'Signed-in user', inputSchema: z.object({}) }, async () => ({
          content: [{ type: 'text', text: userId }],
        }));
      },
    });
    const http = createServer((req, res) => {
      const sub = new URL(req.url ?? '/', 'http://x').pathname.replace(/^\//, '');
      if (sub === 'oauth/authorize') authorizeRequests++;
      void mount.handle(req, res, sub, base);
    });
    const probe = createServer();
    const oauthPort = await listen(probe);
    await close(probe);
    const tmp = await mkdtemp(join(tmpdir(), 'remote-mcp-oauth-'));
    const authStorePath = join(tmp, 'auth.json');
    base = `http://127.0.0.1:${await listen(http)}`;
    const client = new RemoteMcpClient({
      serverUrl: `${base}/mcp`,
      label: 'whoami',
      authStorePath,
      oauthPort,
      oauthTimeoutMs: 10_000,
      onAuthorizationUrl: (url) => void followAsBrowser(url, `http://127.0.0.1:${oauthPort}/callback`),
    });
    const whoami = async () => (await client.getTools().whoami!.execute({})) as { success: boolean; data?: unknown };
    try {
      await client.connect();
      expect(await whoami()).toMatchObject({ success: true, data: 'user-1' });
      expect(authorizeRequests).toBe(1);

      // Revoke the refresh token and expire the access token, as an expired session would.
      const { tokens, clientInformation } = JSON.parse(await readFile(authStorePath, 'utf8')) as {
        tokens: { access_token: string; refresh_token: string };
        clientInformation: { client_id: string };
      };
      await store.deleteToken(hashToken(tokens.refresh_token));
      await store.createToken(hashToken(tokens.access_token), 'user-1', clientInformation.client_id, 'access', new Date(Date.now() - 1_000));

      expect(await whoami()).toMatchObject({ success: true, data: 'user-1' });
      expect(authorizeRequests).toBe(2);
    } finally {
      await client.disconnect();
      await close(http);
      await rm(tmp, { recursive: true, force: true });
    }
  }, 20_000);
});
