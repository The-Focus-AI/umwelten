/**
 * MCP request handler — authenticates via Bearer token, then serves the
 * request through the official SDK 2.x `createMcpHandler` (protocol revision
 * 2026-07-28 with the stateless 2025-era fallback). A fresh `McpServer` is
 * built per request by the factory, with tools registered for the
 * authenticated user and, when configured, the Skills extension attached.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  createMcpHandler,
  McpServer,
  type AuthInfo,
  type McpRequestContext,
} from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import type { McpServeStore, UpstreamOAuthProvider, McpToolRegistrar, McpServeRequestEvent } from './types.js';
import type { SkillsExtension } from '@modelcontextprotocol/server/ext/skills';
import { hashToken } from './oauth/token.js';

export interface McpHandlerConfig {
  serverName: string;
  serverVersion: string;
  upstream: UpstreamOAuthProvider;
  store: McpServeStore;
  registerTools: McpToolRegistrar;
  skills?: SkillsExtension;
  onRequest?: (event: McpServeRequestEvent) => void | Promise<void>;
}

/** The authenticated principal, carried to the server factory through `AuthInfo.extra`. */
interface McpServePrincipal {
  userId: string;
}

/** The bearer's user and OAuth client, for an unexpired access token only (never a refresh token). */
async function authenticateRequest(
  req: IncomingMessage,
  store: McpServeStore,
): Promise<{ userId: string; clientId: string } | null> {
  const auth = req.headers.authorization;
  if (!auth?.startsWith('Bearer ')) return null;

  const row = await store.getTokenByHash(hashToken(auth.slice(7)));
  if (!row || row.token_type !== 'access' || new Date(row.expires_at) <= new Date()) return null;
  return { userId: row.user_id, clientId: row.client_id };
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

const CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';

/** The JSON-RPC requests (not notifications) in a body, as `onRequest` events. */
function requestEvents(body: unknown, userId: string, oauthClientId: string): McpServeRequestEvent[] {
  const messages = Array.isArray(body) ? body : [body];
  const events: McpServeRequestEvent[] = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const msg = m as { id?: unknown; method?: unknown; params?: Record<string, unknown> };
    if (typeof msg.method !== 'string' || msg.id === undefined) continue;
    const meta = msg.params?._meta as Record<string, unknown> | undefined;
    const info = (meta?.[CLIENT_INFO_META_KEY] ??
      (msg.method === 'initialize' ? msg.params?.clientInfo : undefined)) as { name?: unknown; version?: unknown } | undefined;
    events.push({
      userId,
      oauthClientId,
      method: msg.method,
      params: msg.params,
      ...(typeof info?.name === 'string'
        ? { clientInfo: { name: info.name, ...(typeof info.version === 'string' ? { version: info.version } : {}) } }
        : {}),
    });
  }
  return events;
}

function sendUnauthorized(res: ServerResponse, publicBaseUrl: string, opts?: { head?: boolean }): void {
  const body = JSON.stringify({ error: 'unauthorized' });
  const headers: Record<string, string | number> = {
    'WWW-Authenticate': `Bearer resource_metadata="${publicBaseUrl}/.well-known/oauth-protected-resource"`,
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
  };
  if (opts?.head) {
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  res.writeHead(401, headers);
  res.end(opts?.head ? undefined : body);
}

/**
 * Get a valid upstream access token for a user, refreshing if needed.
 */
async function getValidUpstreamToken(
  userId: string,
  store: McpServeStore,
  upstream: UpstreamOAuthProvider,
): Promise<string> {
  const tokens = await store.getUpstreamTokens(userId);
  if (!tokens) throw new Error('No upstream tokens found for user');

  // Refresh if expired (with 5-minute buffer)
  if (tokens.expires_at && tokens.expires_at < new Date(Date.now() + 5 * 60 * 1000)) {
    const refreshed = await upstream.refreshToken(tokens.refresh_token);
    await store.upsertUpstreamTokens(userId, refreshed);
    return refreshed.access_token;
  }

  return tokens.access_token;
}

/**
 * Build the Node request handler for one mcp-serve config. The SDK handler is
 * created once; the factory runs per request with the principal the bearer
 * check established.
 */
export function createMcpRequestHandler(config: McpHandlerConfig): (
  req: IncomingMessage,
  res: ServerResponse,
  publicBaseUrl: string,
) => Promise<void> {
  const { store, upstream } = config;

  const sdkHandler = createMcpHandler(
    async (ctx: McpRequestContext) => {
      const principal = ctx.authInfo?.extra as McpServePrincipal | undefined;
      if (!principal?.userId) throw new Error('mcp-serve: request reached the server factory unauthenticated');
      const mcpServer = new McpServer({ name: config.serverName, version: config.serverVersion });
      config.skills?.attach(mcpServer);
      await config.registerTools(mcpServer, principal.userId, () =>
        getValidUpstreamToken(principal.userId, store, upstream),
      );
      return mcpServer;
    },
    { onerror: (error) => console.error('MCP request error:', error) },
  );
  const nodeHandler = toNodeHandler(sdkHandler, {
    onerror: (error) => console.error('MCP adapter error:', error),
  });

  return async (req, res, publicBaseUrl) => {
    // Handle DELETE for session termination (stateless: nothing to drop).
    if (req.method === 'DELETE') {
      res.writeHead(200);
      res.end('Session terminated');
      return;
    }

    // Handle HEAD probes (e.g., from Claude Code OAuth)
    if (req.method === 'HEAD') {
      const principal = await authenticateRequest(req, store);
      if (!principal) {
        sendUnauthorized(res, publicBaseUrl, { head: true });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      });
      res.end();
      return;
    }

    if (req.method !== 'POST' && req.method !== 'GET') {
      res.writeHead(405, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        Allow: 'GET, HEAD, POST, DELETE',
      });
      res.end(JSON.stringify({
        error: 'method_not_allowed',
        error_description: 'Use GET, HEAD, POST, or DELETE',
      }));
      return;
    }

    const principal = await authenticateRequest(req, store);
    if (!principal) {
      sendUnauthorized(res, publicBaseUrl);
      return;
    }
    const { userId } = principal;

    const token = req.headers.authorization!.slice(7);
    const authInfo: AuthInfo = {
      token,
      clientId: principal.clientId,
      scopes: [],
      extra: { userId } satisfies McpServePrincipal,
    };
    (req as IncomingMessage & { auth?: AuthInfo }).auth = authInfo;

    if (!config.onRequest || req.method !== 'POST') {
      await nodeHandler(req as IncomingMessage & { auth?: AuthInfo }, res);
      return;
    }

    // Read the body here so the requests can be reported; the SDK adapter
    // takes it pre-parsed instead of reading the (now consumed) stream.
    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }
    // Recorded before serving: serverless hosts may freeze the function once
    // the response ends, so work after it is not guaranteed to finish.
    const onRequest = config.onRequest;
    await Promise.all(
      requestEvents(body, userId, principal.clientId).map(async (event) => onRequest(event)),
    ).catch((error) => console.error('mcp-serve onRequest failed:', error));
    await nodeHandler(req as IncomingMessage & { auth?: AuthInfo }, res, body);
  };
}
