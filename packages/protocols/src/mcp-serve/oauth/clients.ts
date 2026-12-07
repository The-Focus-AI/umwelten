/**
 * OAuth 2.1 client validation, Client ID Metadata Documents (CIMD),
 * RFC 8252 §7.3 loopback redirect matching, and RFC 8707 resource indicators.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { OAuthClient } from '../types.js';

const MAX_CIMD_BYTES = 64 * 1024;
const CIMD_TIMEOUT_MS = 5_000;
const DISALLOWED_REDIRECT_PROTOCOLS = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:']);

export type CimdLookup = (hostname: string) => Promise<Array<{ address: string }>>;

export class OAuthClientValidationError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = 'OAuthClientValidationError';
    this.code = code;
    this.status = status;
  }
}

/** Canonical protected-resource URL for MCP clients configured with `${base}/mcp`. */
export function mcpResourceUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/$/, '')}/mcp`;
}

/** A Client ID Metadata Document is identified by an `https://` URL with a non-root path. */
export function isClientIdMetadataDocumentUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://')) return false;
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.pathname !== '/' &&
    !url.username &&
    !url.password &&
    !url.hash
  );
}

function isDisallowedIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

const IPV4_MAPPED_IPV6_RE = /^(?:::(?:0:)*|0(?::0){4}:)ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i;

/** Reject loopback, private, and link-local hosts when fetching external CIMD URLs. */
export function isDisallowedCimdHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    return isDisallowedIpv4(host);
  }
  if (ipVersion === 6) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe8') ||
      host.startsWith('fe9') ||
      host.startsWith('fea') ||
      host.startsWith('feb') ||
      host.startsWith('ff')
    ) {
      return true;
    }
    const mapped = IPV4_MAPPED_IPV6_RE.exec(host);
    if (mapped) {
      if (mapped[1]) return isDisallowedIpv4(mapped[1]);
      const hi = Number.parseInt(mapped[2]!, 16);
      const lo = Number.parseInt(mapped[3]!, 16);
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isDisallowedIpv4(ipv4);
    }
    if (host.startsWith('::ffff:')) {
      return true;
    }
  }
  return false;
}

function parseLoopbackHttpUri(uri: string): URL | null {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' || url.username || url.password || url.hash) return null;
  const host = url.hostname.toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
    ? url
    : null;
}

/** Validate a redirect URI for DCR or CIMD (HTTPS, loopback HTTP, or native custom scheme). */
export function assertUsableRedirectUri(redirectUri: string): void {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new OAuthClientValidationError('invalid_redirect_uri', `Invalid redirect_uri: ${redirectUri}`);
  }
  if (url.hash) {
    throw new OAuthClientValidationError('invalid_redirect_uri', 'redirect_uri must not contain a fragment');
  }
  if (url.protocol === 'https:') return;
  if (parseLoopbackHttpUri(redirectUri)) return;
  if (url.protocol !== 'http:' && !DISALLOWED_REDIRECT_PROTOCOLS.has(url.protocol.toLowerCase())) return;
  throw new OAuthClientValidationError(
    'invalid_redirect_uri',
    `redirect_uri must use https, loopback http, or a native app scheme: ${redirectUri}`,
  );
}

/**
 * Exact redirect_uri match, plus the OAuth 2.1 / RFC 8252 §7.3 carve-out allowing
 * loopback HTTP redirect URIs (`127.0.0.1`, `localhost`, `[::1]`) to match any ephemeral port.
 */
export function redirectUriIsRegistered(registeredUris: readonly string[], requestedUri: string): boolean {
  if (registeredUris.includes(requestedUri)) return true;
  const requested = parseLoopbackHttpUri(requestedUri);
  if (!requested) return false;
  return registeredUris.some((candidateStr) => {
    const candidate = parseLoopbackHttpUri(candidateStr);
    return (
      candidate !== null &&
      candidate.hostname.toLowerCase() === requested.hostname.toLowerCase() &&
      candidate.pathname === requested.pathname &&
      candidate.search === requested.search
    );
  });
}

/** RFC 8707 `resource` indicator check: accepts `${base}/mcp` (or `${base}` for older clients). */
export function resourceMatchesServer(resourceParam: string | null | undefined, baseUrl: string): boolean {
  if (!resourceParam) return true;
  let requested: URL;
  let base: URL;
  try {
    requested = new URL(resourceParam);
    base = new URL(baseUrl);
  } catch {
    return false;
  }
  if (requested.hash || requested.origin !== base.origin) return false;
  const path = requested.pathname.replace(/\/$/, '');
  const basePath = base.pathname.replace(/\/$/, '');
  return path === `${basePath}/mcp` || path === basePath;
}

async function readResponseTextWithLimit(res: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = res.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await res.body?.cancel();
      throw new OAuthClientValidationError('invalid_client', 'Client ID Metadata Document exceeds 64 KB');
    }
  }

  if (!res.body) {
    const raw = await res.text();
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      throw new OAuthClientValidationError('invalid_client', 'Client ID Metadata Document exceeds 64 KB');
    }
    return raw;
  }

  const reader = res.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new OAuthClientValidationError('invalid_client', 'Client ID Metadata Document exceeds 64 KB');
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Fetch and validate a Client ID Metadata Document per the MCP Authorization spec. */
export async function fetchClientIdMetadataDocument(
  clientId: string,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
  lookupImpl?: CimdLookup,
): Promise<Omit<OAuthClient, 'created_at'>> {
  const parsed = new URL(clientId);
  if (isDisallowedCimdHost(parsed.hostname)) {
    throw new OAuthClientValidationError(
      'invalid_client',
      'Client ID Metadata Document host must be a public HTTPS domain',
    );
  }

  const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isIP(bareHost) === 0) {
    const resolver = lookupImpl ?? (fetchImpl === globalThis.fetch ? (h: string) => lookup(h, { all: true }) : undefined);
    if (resolver) {
      let records: Array<{ address: string }>;
      try {
        records = await resolver(bareHost);
      } catch {
        throw new OAuthClientValidationError('invalid_client', 'Could not resolve Client ID Metadata Document host');
      }
      if (records.length === 0 || records.some((r) => isDisallowedCimdHost(r.address))) {
        throw new OAuthClientValidationError(
          'invalid_client',
          'Client ID Metadata Document host must resolve to a public IP address',
        );
      }
    }
  }

  let res: Response;
  try {
    res = await fetchImpl(clientId, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
    });
  } catch (err) {
    throw new OAuthClientValidationError(
      'invalid_client',
      `Could not fetch Client ID Metadata Document: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (!res.ok) {
    throw new OAuthClientValidationError(
      'invalid_client',
      `Client ID Metadata Document returned HTTP ${res.status}`,
    );
  }

  const raw = await readResponseTextWithLimit(res, MAX_CIMD_BYTES);

  let doc: Record<string, unknown>;
  try {
    const parsedJson: unknown = JSON.parse(raw);
    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      throw new Error('not an object');
    }
    doc = parsedJson as Record<string, unknown>;
  } catch {
    throw new OAuthClientValidationError('invalid_client', 'Client ID Metadata Document is not valid JSON');
  }

  if (doc.client_id !== clientId) {
    throw new OAuthClientValidationError(
      'invalid_client',
      'Client ID Metadata Document client_id must exactly match the document URL',
    );
  }

  if (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none') {
    throw new OAuthClientValidationError(
      'invalid_client',
      "Client ID Metadata Document token_endpoint_auth_method must be 'none'",
    );
  }

  const redirectUris = Array.isArray(doc.redirect_uris)
    ? doc.redirect_uris.filter((u): u is string => typeof u === 'string')
    : [];
  if (redirectUris.length === 0) {
    throw new OAuthClientValidationError(
      'invalid_client',
      'Client ID Metadata Document must include at least one redirect_uris entry',
    );
  }
  for (const uri of redirectUris) assertUsableRedirectUri(uri);

  return {
    client_id: clientId,
    client_name: typeof doc.client_name === 'string' ? doc.client_name : null,
    redirect_uris: redirectUris,
  };
}
