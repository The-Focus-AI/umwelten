/**
 * createMcpServeMount — prefix-relative dispatch of the mcp-serve surface.
 *
 * Proves that a mount served under a base URL like http://host/agents/x
 * emits every OAuth/MCP URL under that prefix, and that non-mount paths
 * fall through (return false) so the host can serve static files.
 */

import { describe, it, expect, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { memorySkillFiles, SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { z } from 'zod';
import { RemoteMcpClient } from '../mcp/client/remote.js';
import { McpSkillHost } from '../mcp/skills/host.js';
import { hashToken } from './oauth/token.js';
import { createMcpServeMount, isMcpServeMountPath } from './mount.js';
import { MemoryStore } from './memory-store.js';
import type { McpServeRequestEvent, UpstreamOAuthProvider } from './types.js';

const BASE = 'http://localhost:7430/agents/demo';

function fakeReq(method: string, url: string, headers: Record<string, string> = {}, body?: string): IncomingMessage {
  const stream = Readable.from(body !== undefined ? [Buffer.from(body, 'utf8')] : []);
  return Object.assign(stream, {
    method,
    url,
    headers: { host: 'localhost:7430', ...headers },
  }) as unknown as IncomingMessage;
}

function fakeRes() {
  let statusCode = 0;
  const headers: Record<string, string> = {};
  let body = '';
  let headersSent = false;
  const res = {
    get headersSent() {
      return headersSent;
    },
    writeHead(code: number, h?: Record<string, string | number>) {
      statusCode = code;
      if (h) for (const [k, v] of Object.entries(h)) headers[k] = String(v);
      headersSent = true;
      return res;
    },
    setHeader(k: string, v: string) {
      headers[k] = v;
    },
    end(chunk?: string | Buffer) {
      if (chunk) body += chunk.toString();
    },
  };
  return {
    res: res as unknown as ServerResponse,
    status: () => statusCode,
    header: (k: string) => headers[k],
    json: () => JSON.parse(body),
  };
}

function stubUpstream(): UpstreamOAuthProvider {
  return {
    name: 'stub',
    buildAuthorizeUrl: vi.fn(
      (callbackUrl: string, state: string) =>
        `https://upstream.example/authorize?cb=${encodeURIComponent(callbackUrl)}&state=${state}`,
    ),
    exchangeCode: vi.fn(async () => ({
      tokens: { access_token: 'a', refresh_token: 'r', expires_at: null },
      userId: 'user-1',
    })),
    refreshToken: vi.fn(async () => ({
      access_token: 'a2',
      refresh_token: 'r2',
      expires_at: null,
    })),
  };
}

function makeMount(store = new MemoryStore(), fetchImpl?: typeof globalThis.fetch) {
  return createMcpServeMount({
    name: 'demo-agent',
    upstream: stubUpstream(),
    registerTools: async () => {},
    store,
    fetch: fetchImpl,
  });
}

describe('isMcpServeMountPath', () => {
  it('reserves mcp, oauth/*, and the oauth well-known endpoints (including /mcp path-inserted forms)', () => {
    expect(isMcpServeMountPath('mcp')).toBe(true);
    expect(isMcpServeMountPath('oauth/token')).toBe(true);
    expect(isMcpServeMountPath('oauth/authorize')).toBe(true);
    expect(isMcpServeMountPath('.well-known/oauth-protected-resource')).toBe(true);
    expect(isMcpServeMountPath('.well-known/oauth-protected-resource/mcp')).toBe(true);
    expect(isMcpServeMountPath('.well-known/oauth-authorization-server')).toBe(true);
    expect(isMcpServeMountPath('.well-known/oauth-authorization-server/mcp')).toBe(true);
  });

  it('does not reserve static-ui style paths', () => {
    expect(isMcpServeMountPath('')).toBe(false);
    expect(isMcpServeMountPath('index.html')).toBe(false);
    expect(isMcpServeMountPath('manifest.json')).toBe(false);
    expect(isMcpServeMountPath('mcp/extra')).toBe(false);
  });
});

describe('createMcpServeMount', () => {
  it('serves authorization-server metadata with every endpoint under the prefix and CIMD enabled', async () => {
    const mount = makeMount();
    const { res, status, json } = fakeRes();

    const handled = await mount.handle(
      fakeReq('GET', '/agents/demo/.well-known/oauth-authorization-server'),
      res,
      '.well-known/oauth-authorization-server',
      BASE,
    );

    expect(handled).toBe(true);
    expect(status()).toBe(200);
    const meta = json();
    expect(meta.issuer).toBe(BASE);
    expect(meta.authorization_endpoint).toBe(`${BASE}/oauth/authorize`);
    expect(meta.token_endpoint).toBe(`${BASE}/oauth/token`);
    expect(meta.registration_endpoint).toBe(`${BASE}/oauth/register`);
    expect(meta.client_id_metadata_document_supported).toBe(true);
  });

  it('serves RFC 9728 protected-resource metadata matching the /mcp endpoint URL on both well-known forms', async () => {
    const mount = makeMount();
    for (const sub of ['.well-known/oauth-protected-resource', '.well-known/oauth-protected-resource/mcp']) {
      const { res, status, json } = fakeRes();
      const handled = await mount.handle(fakeReq('GET', `/agents/demo/${sub}`), res, sub, BASE);
      expect(handled).toBe(true);
      expect(status()).toBe(200);
      const meta = json();
      expect(meta.resource).toBe(`${BASE}/mcp`);
      expect(meta.authorization_servers).toEqual([BASE]);
    }
  });

  it('answers unauthenticated /mcp with 401 + prefixed resource_metadata hint and CORS expose header', async () => {
    const mount = makeMount();
    const { res, status, header } = fakeRes();

    const handled = await mount.handle(
      fakeReq('GET', '/agents/demo/mcp'),
      res,
      'mcp',
      BASE,
    );

    expect(handled).toBe(true);
    expect(status()).toBe(401);
    expect(header('WWW-Authenticate')).toContain(
      `${BASE}/.well-known/oauth-protected-resource`,
    );
    expect(header('Access-Control-Expose-Headers')).toContain('WWW-Authenticate');
  });

  it('redirects oauth/authorize upstream with the prefixed callback URL', async () => {
    const store = new MemoryStore();
    await store.createClient('client-1', 'Test Client', ['https://client.example/cb']);
    const upstream = stubUpstream();
    const mount = createMcpServeMount({
      name: 'demo-agent',
      upstream,
      registerTools: async () => {},
      store,
    });
    const { res, status, header } = fakeRes();

    const query =
      'client_id=client-1&redirect_uri=' +
      encodeURIComponent('https://client.example/cb') +
      '&response_type=code&code_challenge=abc&code_challenge_method=S256';
    const handled = await mount.handle(
      fakeReq('GET', `/agents/demo/oauth/authorize?${query}`),
      res,
      'oauth/authorize',
      BASE,
    );

    expect(handled).toBe(true);
    expect(status()).toBe(302);
    expect(upstream.buildAuthorizeUrl).toHaveBeenCalledWith(
      `${BASE}/oauth/upstream-callback`,
      expect.any(String),
    );
    expect(header('Location')).toContain('https://upstream.example/authorize');
  });

  it('completes a CIMD + RFC 8252 ephemeral-loopback-port PKCE flow without Dynamic Client Registration', async () => {
    const cimdClientId = 'https://clients.example/antigravity/oauth-client.json';
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      expect(String(input)).toBe(cimdClientId);
      return new Response(
        JSON.stringify({
          client_id: cimdClientId,
          client_name: 'Antigravity MCP Client',
          redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as unknown as typeof globalThis.fetch;

    const store = new MemoryStore();
    const upstream = stubUpstream();
    const mount = createMcpServeMount({
      name: 'demo-agent',
      upstream,
      registerTools: async () => {},
      store,
      fetch: fetchMock,
    });

    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const ephemeralRedirect = 'http://127.0.0.1:53682/callback';

    // 1. Authorize with HTTPS CIMD client_id + ephemeral loopback port + RFC 8707 /mcp resource.
    const authRes = fakeRes();
    const authQuery = new URLSearchParams({
      client_id: cimdClientId,
      redirect_uri: ephemeralRedirect,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'st-1',
      resource: `${BASE}/mcp`,
    }).toString();
    await mount.handle(fakeReq('GET', `/agents/demo/oauth/authorize?${authQuery}`), authRes.res, 'oauth/authorize', BASE);
    expect(authRes.status()).toBe(302);
    const upstreamRedirect = new URL(authRes.header('Location')!);
    const upstreamState = upstreamRedirect.searchParams.get('state')!;
    expect((await store.getClient(cimdClientId))?.redirect_uris).toEqual([
      'http://127.0.0.1/callback',
      'http://localhost/callback',
    ]);

    // 2. Complete upstream callback -> redirects back to ephemeral loopback port with MCP code.
    const cbRes = fakeRes();
    await mount.handle(
      fakeReq('GET', `/agents/demo/oauth/upstream-callback?code=up-code&state=${encodeURIComponent(upstreamState)}`),
      cbRes.res,
      'oauth/upstream-callback',
      BASE,
    );
    expect(cbRes.status()).toBe(302);
    const clientCallback = new URL(cbRes.header('Location')!);
    expect(`${clientCallback.origin}${clientCallback.pathname}`).toBe(ephemeralRedirect);
    expect(clientCallback.searchParams.get('state')).toBe('st-1');
    const mcpCode = clientCallback.searchParams.get('code')!;

    // 3a. Token endpoint rejects a mismatched RFC 8707 resource without consuming the code.
    {
      const badTokRes = fakeRes();
      const badTokBody = new URLSearchParams({
        grant_type: 'authorization_code',
        code: mcpCode,
        code_verifier: verifier,
        client_id: cimdClientId,
        redirect_uri: ephemeralRedirect,
        resource: 'https://wrong.example/mcp',
      }).toString();
      await mount.handle(
        fakeReq('POST', '/agents/demo/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, badTokBody),
        badTokRes.res,
        'oauth/token',
        BASE,
      );
      expect(badTokRes.status()).toBe(400);
      expect(badTokRes.json().error).toBe('invalid_target');
    }

    // 3b. Exchange authorization code + PKCE verifier + exact ephemeral redirect_uri + matching resource for tokens.
    const tokRes = fakeRes();
    const tokBody = new URLSearchParams({
      grant_type: 'authorization_code',
      code: mcpCode,
      code_verifier: verifier,
      client_id: cimdClientId,
      redirect_uri: ephemeralRedirect,
      resource: `${BASE}/mcp`,
    }).toString();
    await mount.handle(
      fakeReq('POST', '/agents/demo/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, tokBody),
      tokRes.res,
      'oauth/token',
      BASE,
    );
    expect(tokRes.status()).toBe(200);
    const tokens = tokRes.json() as { access_token: string; refresh_token: string };
    expect(await store.getUserByTokenHash(hashToken(tokens.access_token))).toBe('user-1');

    // 4. Refresh grant also rejects mismatched RFC 8707 resource without consuming refresh_token, then succeeds when matching.
    {
      const badRefreshRes = fakeRes();
      const badRefreshBody = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: cimdClientId,
        resource: 'https://wrong.example/mcp',
      }).toString();
      await mount.handle(
        fakeReq('POST', '/agents/demo/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, badRefreshBody),
        badRefreshRes.res,
        'oauth/token',
        BASE,
      );
      expect(badRefreshRes.status()).toBe(400);
      expect(badRefreshRes.json().error).toBe('invalid_target');

      const okRefreshRes = fakeRes();
      const okRefreshBody = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: tokens.refresh_token,
        client_id: cimdClientId,
        resource: `${BASE}/mcp`,
      }).toString();
      await mount.handle(
        fakeReq('POST', '/agents/demo/oauth/token', { 'content-type': 'application/x-www-form-urlencoded' }, okRefreshBody),
        okRefreshRes.res,
        'oauth/token',
        BASE,
      );
      expect(okRefreshRes.status()).toBe(200);
    }
  });

  it('rejects SSRF CIMD hosts, mismatched CIMD client_id, insecure DCR redirects, and mismatched RFC 8707 resources', async () => {
    const store = new MemoryStore();
    await store.createClient('dcr-1', 'DCR Client', ['http://127.0.0.1/callback']);

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          client_id: 'https://other.example/client.json',
          redirect_uris: ['http://127.0.0.1/callback'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof globalThis.fetch;

    const mount = makeMount(store, fetchMock);

    // 1. Private/loopback CIMD hosts must be blocked before calling fetch.
    for (const ssrfUrl of ['https://127.0.0.1/client.json', 'https://169.254.169.254/client.json', 'https://localhost/client.json']) {
      const r = fakeRes();
      const q = new URLSearchParams({
        client_id: ssrfUrl,
        redirect_uri: 'http://127.0.0.1:4444/callback',
        response_type: 'code',
        code_challenge: 'abc',
        code_challenge_method: 'S256',
      }).toString();
      await mount.handle(fakeReq('GET', `/agents/demo/oauth/authorize?${q}`), r.res, 'oauth/authorize', BASE);
      expect(r.status()).toBe(400);
      expect(r.json().error).toBe('invalid_client');
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. CIMD document whose client_id does not match the fetched URL is rejected.
    {
      const r = fakeRes();
      const q = new URLSearchParams({
        client_id: 'https://clients.example/spoof.json',
        redirect_uri: 'http://127.0.0.1:4444/callback',
        response_type: 'code',
        code_challenge: 'abc',
        code_challenge_method: 'S256',
      }).toString();
      await mount.handle(fakeReq('GET', `/agents/demo/oauth/authorize?${q}`), r.res, 'oauth/authorize', BASE);
      expect(r.status()).toBe(400);
      expect(r.json().error).toBe('invalid_client');
    }

    // 3. DCR rejects non-loopback plain http:// redirect_uris.
    {
      const r = fakeRes();
      await mount.handle(
        fakeReq(
          'POST',
          '/agents/demo/oauth/register',
          { 'content-type': 'application/json' },
          JSON.stringify({ client_name: 'Bad', redirect_uris: ['http://evil.example/callback'] }),
        ),
        r.res,
        'oauth/register',
        BASE,
      );
      expect(r.status()).toBe(400);
      expect(r.json().error).toBe('invalid_redirect_uri');
    }

    // 4. Verified client + redirect_uri with mismatched RFC 8707 resource redirects error=invalid_target.
    {
      const r = fakeRes();
      const q = new URLSearchParams({
        client_id: 'dcr-1',
        redirect_uri: 'http://127.0.0.1:51234/callback',
        response_type: 'code',
        code_challenge: 'abc',
        code_challenge_method: 'S256',
        state: 'st-9',
        resource: 'https://wrong.example/mcp',
      }).toString();
      await mount.handle(fakeReq('GET', `/agents/demo/oauth/authorize?${q}`), r.res, 'oauth/authorize', BASE);
      expect(r.status()).toBe(302);
      const loc = new URL(r.header('Location')!);
      expect(loc.origin).toBe('http://127.0.0.1:51234');
      expect(loc.searchParams.get('error')).toBe('invalid_target');
      expect(loc.searchParams.get('state')).toBe('st-9');
    }
  });

  it('returns false for paths it does not own', async () => {
    const mount = makeMount();
    const { res } = fakeRes();

    expect(await mount.handle(fakeReq('GET', '/agents/demo/logo.png'), res, 'logo.png', BASE)).toBe(false);
    expect(await mount.handle(fakeReq('GET', '/agents/demo/'), res, '', BASE)).toBe(false);
    // Wrong method on an owned path falls through too.
    expect(await mount.handle(fakeReq('GET', '/agents/demo/oauth/register'), res, 'oauth/register', BASE)).toBe(false);
  });
});

describe('createMcpServeMount — authenticated MCP over SDK 2.x', () => {
  it('serves per-user tools and skills, preserving ui:// resources and _meta for RemoteMcpClient', async () => {
    const store = new MemoryStore();
    await store.createToken(hashToken('tok-1'), 'user-1', 'client-1', 'access', new Date(Date.now() + 60_000));
    await store.createToken(hashToken('refresh-1'), 'user-1', 'client-1', 'refresh', new Date(Date.now() + 60_000));
    await store.upsertUpstreamTokens('user-1', { access_token: 'upstream-a', refresh_token: 'r', expires_at: null });
    const events: McpServeRequestEvent[] = [];
    const skills = await SkillsExtension.load(
      memorySkillFiles({ 'post/SKILL.md': '---\nname: post\ndescription: How to post\n---\nBe brief.\n' }),
    );
    const mount = createMcpServeMount({
      name: 'demo-agent',
      upstream: stubUpstream(),
      store,
      skills,
      onRequest: (event) => void events.push(event),
      registerTools: async (server, userId, getUpstreamToken) => {
        server.registerTool(
          'whoami',
          { description: 'Who is calling', inputSchema: z.object({}) },
          async () => ({
            content: [
              { type: 'text', text: `${userId} via ${await getUpstreamToken()}` },
              { type: 'resource', resource: { uri: 'ui://whoami/card', mimeType: 'text/html', text: '<b>hi</b>' } },
            ],
            _meta: { 'umwelten/trace': 't-1' },
          }),
        );
      },
    });
    const http = createServer((req, res) => {
      const sub = new URL(req.url ?? '/', 'http://x').pathname.replace(/^\/agents\/demo\/?/, '');
      void mount.handle(req, res, sub, `http://127.0.0.1/agents/demo`);
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const port = (http.address() as { port: number }).port;
    const client = new RemoteMcpClient({
      serverUrl: `http://127.0.0.1:${port}/agents/demo/mcp`,
      label: 'demo',
      headers: { authorization: 'Bearer tok-1' },
      interactiveAuth: false,
    });
    try {
      await client.connect();
      expect(client.protocolVersion).toBe('2026-07-28');
      expect(client.getToolNames()).toEqual(['whoami']);
      const result = (await client.getTools().whoami!.execute({})) as Record<string, unknown>;
      expect(result).toMatchObject({
        success: true,
        data: 'user-1 via upstream-a',
        _uiResources: [{ uri: 'ui://whoami/card', mimeType: 'text/html', text: '<b>hi</b>' }],
        _meta: { 'umwelten/trace': 't-1' },
      });
      const host = new McpSkillHost();
      await host.addServer(client);
      expect(host.list().map((r) => r.qualifiedName)).toEqual(['demo/post']);
      const post = host.resolve({ serverLabel: 'demo', uri: 'skill://post/SKILL.md' });
      await host.approve(post, post.manifestHash);
      await host.load(post);

      // Every request is reported with the bearer's user, OAuth client, and the
      // 2026-07-28 clientInfo the SDK client sends in _meta.
      const methods = events.map((e) => e.method);
      expect(methods).toEqual(expect.arrayContaining(['tools/list', 'tools/call', 'skills/list', 'resources/read']));
      const read = events.find((e) => e.method === 'resources/read')!;
      expect(read).toMatchObject({
        userId: 'user-1',
        oauthClientId: 'client-1',
        params: { uri: 'skill://post/SKILL.md' },
        clientInfo: { name: 'umwelten-mcp-client' },
      });

      // A refresh token is not a bearer credential.
      const refused = await fetch(`http://127.0.0.1:${port}/agents/demo/mcp`, {
        method: 'POST',
        headers: { authorization: 'Bearer refresh-1', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      expect(refused.status).toBe(401);
    } finally {
      await client.disconnect();
      http.closeAllConnections();
      await new Promise<void>((r) => http.close(() => r()));
    }
  });
});
