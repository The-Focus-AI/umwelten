/**
 * Lab 03 — Centralized Bearer-Token Vault as an HTTPS MITM forward proxy.
 *
 * Agents run unmodified HTTP clients (SDKs, `fetch`, `curl`) against the real
 * API hosts, e.g. `https://api.exa.ai/search`, with no API key. Their process
 * environment only points at this proxy:
 *
 *   HTTPS_PROXY=http://<agentId>:<proxyToken>@127.0.0.1:7453
 *   NODE_EXTRA_CA_CERTS=<proxy CA>   NODE_USE_ENV_PROXY=1
 *
 * The proxy authenticates the agent from `Proxy-Authorization`; that token is
 * the only thing it checks. For `CONNECT host:443` to a host with a key in the
 * agent's config, it terminates TLS with a per-host leaf certificate signed by
 * its own CA, strips any credentials the agent sent, injects that agent's own
 * upstream key in the header style the API expects, and streams the response
 * back through a redactor that masks every vault secret (raw, base64,
 * base64url, percent-encoded), even when split across chunk boundaries.
 * Everything else (other hosts, other ports, plain HTTP) passes through
 * untouched. Nothing is blocked.
 */

import { createHash, createPublicKey, generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import { appendFileSync } from "node:fs";
import net from "node:net";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import forge from "node-forge";

export const REDACTION_MARKER = "[REDACTED_VAULT_SECRET]";

// ── Per-agent config ─────────────────────────────────────────────────────

/** An upstream key: an in-memory value or an env var of the PROXY process, read at (re)load. */
export type SecretSource = { value: string } | { env: string };

/** How the proxy presents the key upstream. */
export type UpstreamAuth =
  | { style: "bearer" }
  | { style: "header"; header: string; prefix?: string };

/** One API host whose key the proxy injects for THIS agent. */
export interface AgentApi {
  key: SecretSource;
  auth: UpstreamAuth;
}

export interface AgentConfig {
  /** Proxy token; the agent sends it as the password in `Proxy-Authorization: Basic`. */
  token: string;
  /** Host (e.g. `api.exa.ai`) -> key to inject. Any other host is passed through untouched. */
  apis: Record<string, AgentApi>;
}

export interface MitmProxyConfig {
  /** Agent id (the Basic-auth username) -> config. */
  agents: Record<string, AgentConfig>;
}

// ── Audit ────────────────────────────────────────────────────────────────

export interface AuditRecord {
  timestamp: string;
  agentId: string;
  method: string;
  /** Upstream host, or `-` when unknown. */
  upstream: string;
  path: string;
  status: number;
  latencyMs: number;
  redactions: number;
  /** `injected`: the proxy added this agent's key. `passthrough`: forwarded untouched (no key for that host). */
  decision: "injected" | "passthrough" | "denied";
  reason?: string;
  /** Where the injected key came from, e.g. `env:EXA_API_KEY` or `inline`. */
  keySource?: string;
  /** First 12 hex chars of sha256(key): identifies the key version without revealing it. */
  keyFingerprint?: string;
  traceId?: string;
  habitatId?: string;
}

// ── CA ───────────────────────────────────────────────────────────────────

/** The proxy's signing CA. Persist both PEMs to keep agents' trust across restarts. */
export interface ProxyCa {
  certPem: string;
  keyPem: string;
}

function rsaKeyPem(): string {
  return generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

function newCert(publicKeyPem: string, days: number): forge.pki.Certificate {
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  cert.serialNumber = `01${randomBytes(15).toString("hex")}`; // leading 01 keeps it positive
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + days * 86_400_000);
  return cert;
}

const publicPem = (keyPem: string) =>
  createPublicKey(keyPem).export({ type: "spki", format: "pem" }).toString();

/** Create a fresh CA. Agents trust `certPem` (e.g. via `NODE_EXTRA_CA_CERTS` or `curl --cacert`). */
export function createProxyCa(commonName = "Umwelten Lab03 Vault Proxy CA"): ProxyCa {
  const keyPem = rsaKeyPem();
  const cert = newCert(publicPem(keyPem), 30);
  const name = [{ name: "commonName", value: commonName }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([
    { name: "basicConstraints", cA: true, pathLenConstraint: 0, critical: true },
    { name: "keyUsage", keyCertSign: true, cRLSign: true, critical: true },
    { name: "subjectKeyIdentifier" },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(keyPem), forge.md.sha256.create());
  return { certPem: forge.pki.certificateToPem(cert), keyPem };
}

/** Leaf for `host`, signed by the CA. All leaves share one key; only the certificate varies. */
function issueLeaf(ca: ProxyCa, leafKeyPem: string, host: string): tls.SecureContext {
  const caCert = forge.pki.certificateFromPem(ca.certPem);
  const cert = newCert(publicPem(leafKeyPem), 7);
  cert.setSubject([{ name: "commonName", value: host }]);
  cert.setIssuer(caCert.subject.attributes);
  const isIp = /^[\d.]+$|:/.test(host);
  cert.setExtensions([
    { name: "basicConstraints", cA: false, critical: true },
    { name: "keyUsage", digitalSignature: true, keyEncipherment: true, critical: true },
    { name: "extKeyUsage", serverAuth: true },
    { name: "subjectAltName", altNames: [isIp ? { type: 7, ip: host } : { type: 2, value: host }] },
    { name: "authorityKeyIdentifier", keyIdentifier: caCert.generateSubjectKeyIdentifier().getBytes() },
  ]);
  cert.sign(forge.pki.privateKeyFromPem(ca.keyPem), forge.md.sha256.create());
  return tls.createSecureContext({ cert: forge.pki.certificateToPem(cert), key: leafKeyPem });
}

// ── Streaming redactor ───────────────────────────────────────────────────

export interface StreamRedactor {
  /** Redact a chunk; may hold back a tail that could start a secret. */
  push: (chunk: Uint8Array) => Buffer;
  /** Emit everything held back. */
  flush: () => Buffer;
  redactions: () => number;
}

/** Byte patterns that would reveal `secret`: raw, base64, base64url, percent-encoded. */
export function secretPatterns(secret: string): string[] {
  const raw = Buffer.from(secret, "utf8");
  const forms = new Set([
    secret,
    raw.toString("base64"),
    raw.toString("base64").replace(/=+$/, ""),
    raw.toString("base64url"),
    encodeURIComponent(secret),
  ]);
  return [...forms].filter((f) => f.length >= 4);
}

/**
 * Streaming redactor. It holds back only the shortest tail that is still a
 * proper prefix of some pattern, so SSE frames ending in `\n\n` are never
 * delayed, while a secret split across any chunk boundary is still caught.
 */
export function createStreamRedactor(secrets: Iterable<string>): StreamRedactor {
  const patterns = [...new Set([...secrets].flatMap(secretPatterns))]
    .map((p) => Buffer.from(p, "utf8"))
    .sort((a, b) => b.length - a.length);
  const marker = Buffer.from(REDACTION_MARKER, "utf8");
  const maxLen = patterns[0]?.length ?? 0;
  let pending = Buffer.alloc(0);
  let count = 0;

  const matchAt = (buf: Buffer, k: number): number => {
    for (const p of patterns) {
      if (k + p.length <= buf.length && buf.compare(p, 0, p.length, k, k + p.length) === 0) return p.length;
    }
    return 0;
  };

  const partialFrom = (buf: Buffer, from: number): number => {
    // Only a suffix shorter than the longest pattern can be a proper prefix.
    for (let k = Math.max(from, buf.length - maxLen + 1); k < buf.length; k++) {
      const rest = buf.length - k;
      for (const p of patterns) {
        if (rest < p.length && buf.compare(p, 0, rest, k, buf.length) === 0) return k;
      }
    }
    return buf.length;
  };

  const run = (buf: Buffer, final: boolean): Buffer => {
    const out: Buffer[] = [];
    let i = 0;
    let emitted = 0;
    let hold = final ? buf.length : partialFrom(buf, 0);
    while (i < hold) {
      const len = matchAt(buf, i);
      if (len > 0) {
        out.push(buf.subarray(emitted, i), marker);
        count += 1;
        i += len;
        emitted = i;
        if (!final && i > hold) hold = partialFrom(buf, i);
      } else {
        i += 1;
      }
    }
    out.push(buf.subarray(emitted, hold));
    pending = Buffer.from(buf.subarray(Math.max(hold, emitted)));
    return Buffer.concat(out);
  };

  return {
    push: (chunk) => run(Buffer.concat([pending, chunk]), false),
    flush: () => run(pending, true),
    redactions: () => count,
  };
}

/** One-shot redaction of a string (headers, error messages). */
export function redactString(text: string, secrets: Iterable<string>): { text: string; redactions: number } {
  const r = createStreamRedactor(secrets);
  const out = Buffer.concat([r.push(Buffer.from(text, "utf8")), r.flush()]).toString("utf8");
  return { text: out, redactions: r.redactions() };
}

// ── Policy helpers ───────────────────────────────────────────────────────

const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
const fingerprint = (v: string) => digest(v).toString("hex").slice(0, 12);

/** `Proxy-Authorization: Basic base64(agentId:token)` -> agent id, compared in constant time. */
function authenticate(header: string | undefined, agents: Record<string, AgentConfig>): string | undefined {
  const m = header?.match(/^Basic\s+(\S+)\s*$/i);
  if (!m) return undefined;
  const decoded = Buffer.from(m[1], "base64").toString("utf8");
  const sep = decoded.indexOf(":");
  if (sep < 0) return undefined;
  const id = decodeURIComponent(decoded.slice(0, sep));
  const token = decodeURIComponent(decoded.slice(sep + 1));
  const agent = Object.hasOwn(agents, id) ? agents[id] : undefined;
  // Always do one comparison so unknown ids and wrong tokens take the same time.
  const ok = timingSafeEqual(digest(token), digest(agent?.token ?? "\0no-agent"));
  return ok && agent ? id : undefined;
}

function resolveKey(src: SecretSource): { value?: string; source: string } {
  return "value" in src ? { value: src.value, source: "inline" } : { value: process.env[src.env], source: `env:${src.env}` };
}

/** Agent request headers never forwarded: hop-by-hop, credentials, and ones fetch sets itself. */
const DROP_REQUEST_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "accept-encoding",
  "authorization",
  "x-api-key",
  "cookie",
]);

const DROP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
  "content-encoding",
  "set-cookie",
  "www-authenticate",
]);

// ── Server ───────────────────────────────────────────────────────────────

export interface MitmProxyOptions {
  host?: string;
  port?: number;
  /** Reuse a CA (so agents keep trusting it across restarts). Default: a fresh one. */
  ca?: ProxyCa;
  /** Append one JSON line per request. */
  auditFile?: string;
  onAudit?: (record: AuditRecord) => void;
  /**
   * Send traffic for a host somewhere other than `https://<host>` — used to
   * point real hostnames at offline mocks. The agent still sees `https://<host>`.
   */
  upstreamOrigins?: Record<string, string>;
  /** Max buffered request body (default 5 MB). */
  maxRequestBytes?: number;
}

export interface MitmProxyHandle {
  /** `http://127.0.0.1:<port>` — use as `HTTPS_PROXY` with `agentId:token@` userinfo. */
  url: string;
  port: number;
  /** PEM the agent must trust. */
  caCertPem: string;
  audit: () => AuditRecord[];
  /** Swap the config (rotate keys) without restarting proxy or agents. */
  reload: (config: MitmProxyConfig) => void;
  close: () => Promise<void>;
}

/** Environment for an agent process: everything it needs, and no upstream key. */
export function agentProxyEnv(opts: { proxyUrl: string; agentId: string; token: string; caCertPath: string }): Record<string, string> {
  const u = new URL(opts.proxyUrl);
  u.username = encodeURIComponent(opts.agentId);
  u.password = encodeURIComponent(opts.token);
  const proxy = u.toString().replace(/\/$/, "");
  return {
    HTTPS_PROXY: proxy,
    HTTP_PROXY: proxy,
    NO_PROXY: "",
    NODE_USE_ENV_PROXY: "1",
    NODE_EXTRA_CA_CERTS: opts.caCertPath,
  };
}

interface Tunnel {
  agentId: string;
  host: string;
}

export async function startMitmProxy(config: MitmProxyConfig, options: MitmProxyOptions = {}): Promise<MitmProxyHandle> {
  const bindHost = options.host ?? "127.0.0.1";
  const maxBody = options.maxRequestBytes ?? 5_000_000;
  const ca = options.ca ?? createProxyCa();
  const leafKeyPem = rsaKeyPem();
  const leafs = new Map<string, tls.SecureContext>();
  const tunnels = new WeakMap<object, Tunnel>();
  const records: AuditRecord[] = [];
  /** Every key ever loaded for any agent, so neither rotated-out nor other agents' keys can leak. */
  const everSeen = new Set<string>();
  let current = config;
  const load = (c: MitmProxyConfig) => {
    for (const a of Object.values(c.agents)) {
      for (const api of Object.values(a.apis)) {
        const v = resolveKey(api.key).value;
        if (v) everSeen.add(v);
      }
    }
    current = c;
  };
  load(config);

  const emit = (r: AuditRecord): void => {
    records.push(r);
    if (options.auditFile) appendFileSync(options.auditFile, `${JSON.stringify(r)}\n`, "utf8");
    options.onAudit?.(r);
  };
  const denied = (
    startedAt: number,
    agentId: string,
    method: string,
    upstream: string,
    path: string,
    status: number,
    reason: string,
    extra: Partial<AuditRecord> = {},
  ) =>
    emit({
      timestamp: new Date().toISOString(),
      agentId,
      method,
      upstream,
      path,
      status,
      latencyMs: Date.now() - startedAt,
      redactions: 0,
      decision: "denied",
      reason,
      ...extra,
    });

  // Inner HTTP server: sees decrypted requests from inside agent tunnels.
  const inner = http.createServer((req, res) => {
    void handleTunneled(req, res).catch((err: unknown) => {
      const msg = redactString(err instanceof Error ? err.message : String(err), everSeen).text;
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: `Upstream failure: ${msg}` }));
      } else {
        res.destroy();
      }
    });
  });

  async function handleTunneled(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = Date.now();
    const tunnel = tunnels.get(req.socket);
    const method = (req.method ?? "GET").toUpperCase();
    const rawUrl = req.url ?? "/";
    const qIdx = rawUrl.indexOf("?");
    const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
    const corr: Partial<AuditRecord> = {};
    const traceId = headerString(req, "x-trace-id");
    const habitatId = headerString(req, "x-habitat-id");
    if (traceId) corr.traceId = traceId;
    if (habitatId) corr.habitatId = habitatId;

    const reject = (status: number, agentId: string, upstream: string, reason: string): void => {
      denied(startedAt, agentId, method, upstream, rawPath, status, reason, corr);
      req.resume();
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: reason }));
    };

    if (!tunnel) {
      reject(400, "anonymous", "-", "Request outside an authenticated tunnel");
      return;
    }
    const { agentId, host } = tunnel;
    // Re-read config per request so reload() applies to open tunnels too.
    // A host whose key was removed by reload() is still forwarded, just without a key.
    const api = current.agents[agentId]?.apis[host];
    const key = api ? resolveKey(api.key) : undefined;
    if (key && !key.value) {
      reject(503, agentId, host, `No key loaded for ${agentId} -> ${host} (${key.source})`);
      return;
    }

    const origin = options.upstreamOrigins?.[host] ?? `https://${host}`;
    const target = new URL(rawUrl, origin);

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (DROP_REQUEST_HEADERS.has(name) || value === undefined) continue;
      headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    headers.set("accept-encoding", "identity"); // plaintext for the redactor
    if (api && key?.value) {
      if (api.auth.style === "bearer") headers.set("authorization", `Bearer ${key.value}`);
      else headers.set(api.auth.header, `${api.auth.prefix ?? ""}${key.value}`);
    } else {
      // No key for this host: keep the agent's own credentials.
      for (const name of ["authorization", "x-api-key", "cookie"]) {
        const v = headerString(req, name);
        if (v) headers.set(name, v);
      }
    }

    const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req, maxBody);
    const controller = new AbortController();
    res.on("close", () => controller.abort());
    const upstreamRes = await fetch(target, {
      method,
      headers,
      body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      redirect: "manual",
      signal: controller.signal,
    });

    const redactor = createStreamRedactor(everSeen);
    const outHeaders: Record<string, string> = {};
    let headerRedactions = 0;
    upstreamRes.headers.forEach((value, name) => {
      if (DROP_RESPONSE_HEADERS.has(name)) return;
      const r = redactString(value, everSeen);
      headerRedactions += r.redactions;
      outHeaders[name] = r.text;
    });
    res.writeHead(upstreamRes.status, outHeaders);
    res.flushHeaders();

    let streamError: string | undefined;
    if (upstreamRes.body) {
      try {
        for await (const chunk of upstreamRes.body) {
          const out = redactor.push(chunk);
          if (out.length > 0) res.write(out);
        }
      } catch (err) {
        streamError = err instanceof Error ? err.name : "stream error";
      }
    }
    const tail = redactor.flush();
    if (tail.length > 0 && !res.destroyed) res.write(tail);
    res.end();

    const redactions = redactor.redactions() + headerRedactions;
    emit({
      timestamp: new Date().toISOString(),
      agentId,
      method,
      upstream: host,
      path: rawPath,
      status: upstreamRes.status,
      latencyMs: Date.now() - startedAt,
      redactions,
      decision: key?.value ? "injected" : "passthrough",
      ...(key?.value ? { keySource: key.source, keyFingerprint: fingerprint(key.value) } : {}),
      ...(redactions > 0 ? { reason: `ALERT: upstream echoed credential bytes (${redactions} redaction(s))` } : {}),
      ...(streamError ? { reason: `stream ended: ${streamError}` } : {}),
      ...corr,
    });
  }

  // Outer server: CONNECT tunnels, plain-HTTP proxying (forwarded untouched), and /health.
  const outer = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, agents: Object.keys(current.agents) }));
      return;
    }
    const startedAt = Date.now();
    const agentId = authenticate(headerString(req, "proxy-authorization"), current.agents);
    if (!agentId) {
      denied(startedAt, "anonymous", req.method ?? "GET", "-", req.url ?? "/", 407, "Missing or invalid proxy credentials");
      req.resume();
      res.writeHead(407, { "proxy-authenticate": 'Basic realm="vault"' });
      res.end();
      return;
    }
    let recorded = false;
    const record = (upstream: string, path: string, status: number, reason?: string) => {
      if (recorded) return;
      recorded = true;
      emit({
        timestamp: new Date().toISOString(),
        agentId,
        method: req.method ?? "GET",
        upstream,
        path,
        status,
        latencyMs: Date.now() - startedAt,
        redactions: 0,
        decision: "passthrough",
        ...(reason ? { reason } : {}),
      });
    };
    const fail = (status: number, upstream: string, path: string, error: string) => {
      record(upstream, path, status, error);
      req.resume();
      if (!res.headersSent) res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error }));
    };
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      fail(400, "-", req.url ?? "/", "Plain-HTTP proxy requests need an absolute URL");
      return;
    }
    // https:// goes through CONNECT; http.request would throw on it and take the proxy down.
    if (target.protocol !== "http:") {
      fail(400, target.host, target.pathname, `Plain-HTTP proxying needs an http:// URL, got ${target.protocol}; use CONNECT for https`);
      return;
    }
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    delete headers["proxy-connection"];
    const upstream = http.request(target, { method: req.method, headers }, (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
      upRes.on("end", () => record(target.host, target.pathname, upRes.statusCode ?? 502));
    });
    upstream.on("error", (err) => fail(502, target.host, target.pathname, `Upstream failure: ${err.message}`));
    res.on("close", () => {
      if (!res.writableFinished) {
        upstream.destroy();
        record(target.host, target.pathname, 499, "client closed before the response finished");
      }
    });
    req.pipe(upstream);
  });

  const refuseConnect = (socket: Duplex, status: number, text: string, extra = "") => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`);
  };

  outer.on("connect", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const startedAt = Date.now();
    const authority = req.url ?? "";
    const agentId = authenticate(headerString(req, "proxy-authorization"), current.agents);
    if (!agentId) {
      denied(startedAt, "anonymous", "CONNECT", authority, "-", 407, "Missing or invalid proxy credentials");
      refuseConnect(socket, 407, "Proxy Authentication Required", 'Proxy-Authenticate: Basic realm="vault"\r\n');
      return;
    }
    const m = authority.match(/^\[?([^\]]+?)\]?:(\d+)$/);
    const host = m?.[1]?.toLowerCase();
    const port = Number(m?.[2]);
    if (!host || !port) {
      denied(startedAt, agentId, "CONNECT", authority, "-", 400, "CONNECT needs <host>:<port>");
      refuseConnect(socket, 400, "Bad Request");
      return;
    }
    if (port !== 443 || !current.agents[agentId].apis[host]) {
      // No key to inject: a plain TCP tunnel. The proxy never sees inside it.
      let connected = false;
      const upstream = net.connect(port, host, () => {
        connected = true;
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(socket);
        socket.pipe(upstream);
      });
      const done = (status: number) =>
        emit({
          timestamp: new Date().toISOString(),
          agentId,
          method: "CONNECT",
          upstream: authority,
          path: "-",
          status,
          latencyMs: Date.now() - startedAt,
          redactions: 0,
          decision: "passthrough",
        });
      upstream.once("connect", () => done(200));
      upstream.on("error", () => {
        if (!connected) {
          done(502);
          refuseConnect(socket, 502, "Bad Gateway");
        } else socket.destroy();
      });
      socket.on("error", () => upstream.destroy());
      return;
    }

    let secureContext = leafs.get(host);
    if (!secureContext) {
      secureContext = issueLeaf(ca, leafKeyPem, host);
      leafs.set(host, secureContext);
    }
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) socket.unshift(head);
    const tlsSocket = new tls.TLSSocket(socket, { isServer: true, secureContext });
    tlsSocket.on("error", () => socket.destroy());
    tunnels.set(tlsSocket, { agentId, host });
    inner.emit("connection", tlsSocket);
  });

  await new Promise<void>((resolve, reject) => {
    outer.once("error", reject);
    outer.listen(options.port ?? 0, bindHost, () => {
      outer.removeListener("error", reject);
      resolve();
    });
  });
  const addr = outer.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    url: `http://${bindHost}:${port}`,
    port,
    caCertPem: ca.certPem,
    audit: () => [...records],
    reload: load,
    async close() {
      outer.closeAllConnections();
      inner.closeAllConnections();
      await new Promise<void>((resolve) => outer.close(() => resolve()));
      inner.close();
    },
  };
}

function headerString(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v.join(", ") : v;
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.length;
    if (total > limit) throw new Error(`Request body exceeds ${limit} bytes`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}
