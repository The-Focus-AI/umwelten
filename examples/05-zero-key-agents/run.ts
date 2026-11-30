#!/usr/bin/env node
/**
 * Lab 03 runner: HTTPS MITM vault proxy demo and `--smoke` verifier.
 *
 *   pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke          # offline, all mocks
 *   pnpm exec tsx examples/05-zero-key-agents/run.ts --port 7453      # interactive audit mode
 *   pnpm exec tsx examples/05-zero-key-agents/run.ts --smoke --live   # + real Exa/Firecrawl/Parallel
 *
 * Every agent check runs in a separate child process (`agent.ts`) whose
 * environment is only `agentProxyEnv()` + PATH/HOME — no upstream key at all.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import type { AgentOp, AgentResult } from "./agent.js";
import { startMockMcpServer, startMockRestApi, startMockWebApis } from "./mocks.js";
import {
  agentProxyEnv,
  createProxyCa,
  createStreamRedactor,
  REDACTION_MARKER,
  startMitmProxy,
  type AuditRecord,
  type MitmProxyConfig,
} from "./proxy.js";
import { servicesWithEnvKeys, webApis, WEB_SERVICES, WEB_SERVICE_NAMES, type WebService } from "./services.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REST_HOST = "api.mock-rest.test";
const MCP_HOST = "docs-mcp.test";
const exec = promisify(execFile);
const secret = (label: string) => `${label}-${randomBytes(12).toString("hex")}`;

interface Check {
  name: string;
  ok: boolean;
  skipped?: boolean;
  detail: string;
}

function formatAudit(r: AuditRecord): string {
  const t = r.timestamp.slice(11, 19);
  const head = `  ${t}  ${r.agentId.padEnd(10)} ${r.method.padEnd(7)} ${r.upstream.padEnd(20)} ${r.path} -> ${r.status} (${r.latencyMs}ms)`;
  const meta =
    r.decision === "denied"
      ? `            DENIED: ${r.reason ?? ""}`
      : r.decision === "passthrough"
        ? `            passthrough (no key for this host)`
        : `            injected: ${r.keySource} (sha256:${r.keyFingerprint}) | redactions: ${r.redactions}${r.redactions > 0 ? " | ALERT" : ""}`;
  return `${head}\n${meta}`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2).filter((a) => a !== "--"),
    options: {
      smoke: { type: "boolean", default: false },
      live: { type: "boolean", default: false },
      port: { type: "string" },
      "audit-file": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log(`Usage: tsx examples/05-zero-key-agents/run.ts [--smoke] [--port 7453] [--live] [--audit-file path]

  --smoke        Run all checks, print PASS table, exit 0/1
  --port <n>     Interactive mode: keep the proxy on 127.0.0.1:<n>, print agent env, stream the audit log
  --live         Send exa/firecrawl/parallel traffic to the real APIs, using EXA_API_KEY,
                 FIRECRAWL_API_KEY, PARALLEL_API_KEY from the PROXY's env`);
    return;
  }
  const interactive = values.port !== undefined && !values.smoke;
  const output: string[] = [];
  const log = (line: string) => {
    output.push(line);
    console.log(line);
  };

  // ── Vault keys: live only in this (proxy) process ─────────────────────
  const restSecret = secret("upstream-api-secret");
  const mcpSecret = secret("upstream-mcp-secret");
  // Per-agent web keys: the reader and the scout use DIFFERENT Exa accounts.
  const readerKeys = { exa: secret("exa-reader"), firecrawl: secret("fc-reader"), parallel: secret("par-reader") };
  const scoutExaKey = secret("exa-scout");
  const tokens = {
    reader: `ag_reader_${randomBytes(8).toString("hex")}`,
    writer: `ag_writer_${randomBytes(8).toString("hex")}`,
    scout: `ag_scout_${randomBytes(8).toString("hex")}`,
  };

  const rest = await startMockRestApi(restSecret);
  const mcp = await startMockMcpServer(mcpSecret);
  const web = await startMockWebApis({
    exa: [readerKeys.exa, scoutExaKey],
    firecrawl: [readerKeys.firecrawl],
    parallel: [readerKeys.parallel],
  });

  const live = values.live;
  const liveServices = live ? servicesWithEnvKeys() : [];
  const readerWeb = live
    ? webApis(Object.fromEntries(liveServices.map((s) => [s, { env: WEB_SERVICES[s].envVar }])))
    : webApis({ exa: { value: readerKeys.exa }, firecrawl: { value: readerKeys.firecrawl }, parallel: { value: readerKeys.parallel } });

  const buildConfig = (restKey: string): MitmProxyConfig => ({
    agents: {
      reader: {
        token: tokens.reader,
        apis: {
          [REST_HOST]: { key: { value: restKey }, auth: { style: "bearer" } },
          [MCP_HOST]: { key: { value: mcpSecret }, auth: { style: "bearer" } },
          ...readerWeb,
        },
      },
      writer: {
        token: tokens.writer,
        apis: { [REST_HOST]: { key: { value: restKey }, auth: { style: "bearer" } } },
      },
      scout: { token: tokens.scout, apis: webApis({ exa: { value: scoutExaKey } }) },
    },
  });

  const workDir = await mkdtemp(join(tmpdir(), "lab03-"));
  const auditFile = values["audit-file"] ?? join(workDir, "audit.jsonl");
  const caPath = join(workDir, "proxy-ca.pem");
  const ca = createProxyCa();
  await writeFile(caPath, ca.certPem);
  const upstreamOrigins: Record<string, string> = { [REST_HOST]: rest.url, [MCP_HOST]: mcp.url };
  if (!live) {
    for (const s of WEB_SERVICE_NAMES) upstreamOrigins[WEB_SERVICES[s].host] = web[s].url;
  }
  const proxy = await startMitmProxy(buildConfig(restSecret), {
    port: interactive ? Number(values.port) : 0,
    ca,
    auditFile,
    upstreamOrigins,
    onAudit: interactive ? (r) => log(formatAudit(r)) : undefined,
  });

  const bar = "═".repeat(78);
  log(bar);
  log(` VAULT MITM PROXY · ${proxy.url} (HTTPS_PROXY; upstream keys NEVER leave vault)`);
  log(bar);
  log(" Agents (each with its own keys; any other host passes through untouched):");
  log(`   reader -> keys for ${REST_HOST}, ${MCP_HOST}, exa/firecrawl/parallel (reader's own)`);
  log(`   writer -> key for ${REST_HOST}`);
  log(`   scout  -> key for api.exa.ai (scout's own Exa key)`);
  log(` Web APIs: ${live ? `LIVE (keys in proxy env: ${liveServices.join(", ") || "none"})` : "offline mocks"}`);
  log(` CA cert:  ${caPath}`);
  log(` Audit:    ${auditFile}`);

  const closeAll = async () => {
    await proxy.close();
    await rest.close();
    await mcp.close();
    await web.close();
    if (!values["audit-file"]) await rm(workDir, { recursive: true, force: true });
  };

  const envFor = (agentId: keyof typeof tokens): Record<string, string> => ({
    PATH: process.env.PATH ?? "",
    HOME: workDir,
    ...agentProxyEnv({ proxyUrl: proxy.url, agentId, token: tokens[agentId], caCertPath: caPath }),
  });

  if (interactive) {
    log("");
    log(" Run an agent with only this environment (no API keys):");
    for (const [k, v] of Object.entries(envFor("reader"))) if (k !== "PATH" && k !== "HOME") log(`   export ${k}='${v}'`);
    log("");
    log(" Then call the real URLs, e.g.:");
    log(`   curl -s --proxy-user reader:${tokens.reader} --proxy ${proxy.url} --cacert ${caPath} https://${REST_HOST}/items`);
    log(`   curl -s -X DELETE --proxy-user reader:${tokens.reader} --proxy ${proxy.url} --cacert ${caPath} https://${REST_HOST}/items/1`);
    log(`   curl -s --proxy-user reader:${tokens.reader} --proxy ${proxy.url} --cacert ${caPath} https://${REST_HOST}/echo-auth`);
    log(`   curl -s -X POST -H 'content-type: application/json' -d '{"query":"umwelten"}' \\`);
    log(`        --proxy-user reader:${tokens.reader} --proxy ${proxy.url} --cacert ${caPath} https://api.exa.ai/search`);
    log(" Send SIGHUP to rotate the REST key in-process; Ctrl-C to stop.");
    log("");
    log(" Live audit stream:");
    process.on("SIGHUP", () => {
      const next = secret("upstream-api-secret");
      rest.setSecret(next);
      proxy.reload(buildConfig(next));
      log(" [rotated upstream-api-secret; agent tokens unchanged]");
    });
    await new Promise<void>((resolve) => process.once("SIGINT", () => resolve()));
    await closeAll();
    return;
  }

  // ── Smoke ─────────────────────────────────────────────────────────────
  const checks: Check[] = [];
  const agentSeen: string[] = []; // every byte an agent process emitted
  const vaultSecrets = [restSecret, mcpSecret, scoutExaKey, ...Object.values(readerKeys)];

  const check = async (name: string, fn: () => Promise<string>) => {
    try {
      checks.push({ name, ok: true, detail: await fn() });
    } catch (err) {
      checks.push({ name, ok: false, detail: (err instanceof Error ? err.message : String(err)).split("\n")[0] });
    }
  };

  /** Run ops in a fresh agent process that holds only its proxy credentials. */
  // cwd matters: `@umwelten/pi` loads the nearest `.env` walking up from cwd on
  // import, which would hand the agent whatever keys sit in e.g. ~/.env.
  const tsxLoader = import.meta.resolve("tsx");
  const agent = async (agentId: keyof typeof tokens, ops: AgentOp[]): Promise<AgentResult[]> => {
    const r = await exec(process.execPath, ["--import", tsxLoader, join(HERE, "agent.ts"), JSON.stringify(ops)], {
      cwd: workDir,
      env: envFor(agentId),
      encoding: "utf8",
      maxBuffer: 10_000_000,
    });
    agentSeen.push(r.stdout, r.stderr);
    return JSON.parse(r.stdout) as AgentResult[];
  };
  const one = async <K extends AgentResult["kind"]>(agentId: keyof typeof tokens, op: AgentOp, kind: K) => {
    const [res] = await agent(agentId, [op]);
    if (res.kind === "error") throw new Error(res.error);
    assert.equal(res.kind, kind);
    return res as Extract<AgentResult, { kind: K }>;
  };
  const http = async (agentId: keyof typeof tokens, url: string, init: Omit<Extract<AgentOp, { kind: "http" }>, "kind" | "url"> = {}) =>
    one(agentId, { kind: "http", url, ...init }, "http");

  /** curl through the proxy; returns `<connect code> <http code>`. */
  const curl = async (args: string[], user?: string): Promise<string> => {
    const r = await exec(
      "curl",
      ["-s", "-o", "/dev/null", "-w", "%{http_connect} %{http_code}", "--proxy", proxy.url, "--cacert", caPath, ...(user ? ["--proxy-user", user] : []), ...args],
      { encoding: "utf8" },
    ).catch((e: { stdout?: string }) => ({ stdout: e.stdout ?? "" }));
    agentSeen.push(r.stdout);
    return r.stdout.trim();
  };
  const restCount = () => rest.requests.length;

  await check("Agent env holds zero upstream keys", async () => {
    const env = await one("reader", { kind: "env" }, "env");
    const keyish = env.names.filter((n) => /KEY|SECRET|TOKEN/i.test(n));
    assert.deepEqual(keyish, []);
    const envText = JSON.stringify(envFor("reader"));
    assert.ok(vaultSecrets.every((s) => !envText.includes(s)));
    return `child env: ${env.names.filter((n) => !["PATH", "HOME"].includes(n)).join(", ")}`;
  });

  await check("407 at CONNECT without / with wrong proxy credentials", async () => {
    const before = restCount();
    const none = await curl([`https://${REST_HOST}/items`]);
    const wrong = await curl([`https://${REST_HOST}/items`], `reader:${tokens.reader}x`);
    const swapped = await curl([`https://${REST_HOST}/items`], `writer:${tokens.reader}`);
    assert.deepEqual([none, wrong, swapped].map((s) => s.split(" ")[0]), ["407", "407", "407"]);
    assert.equal(restCount(), before, "upstream must not be touched");
    return "no creds, wrong token, other agent's token -> 407; upstream untouched";
  });

  await check("Hosts with no key pass through untouched (CONNECT and plain HTTP)", async () => {
    const restAddr = new URL(rest.url).host; // 127.0.0.1:<port>, not in any agent's config
    const own = "Bearer agent-own-credential";
    const tunneled = await curl(["--proxytunnel", "-H", `authorization: ${own}`, `http://${restAddr}/items`], `writer:${tokens.writer}`);
    const tunneledSaw = rest.requests.at(-1)?.headers.authorization;
    const plain = await curl(["-H", `authorization: ${own}`, `http://${restAddr}/items`], `writer:${tokens.writer}`);
    const plainSaw = rest.requests.at(-1)?.headers.authorization;
    // The upstream gets the agent's own header and answers it (401: it isn't the vault key).
    assert.deepEqual([tunneled, plain], ["200 401", "000 401"]);
    assert.deepEqual([tunneledSaw, plainSaw], [own, own]);
    assert.ok(proxy.audit().filter((r) => r.decision === "passthrough").length >= 2);
    // A plain-HTTP proxy request for an https:// URL used to throw and kill the proxy.
    const wrongScheme = await curl(["--proxy-header", "x: y", "-x", proxy.url, "--request-target", `https://${restAddr}/items`, `http://${restAddr}/items`], `writer:${tokens.writer}`);
    assert.equal(wrongScheme, "000 400", `https:// over plain HTTP -> ${wrongScheme}`);
    const after = await curl(["--proxytunnel", `http://${restAddr}/items`], `writer:${tokens.writer}`);
    assert.equal(after.split(" ")[0], "200", "proxy still serves after the bad request");
    return `CONNECT ${restAddr} -> tunnel, plain http -> forwarded with the agent's own header; https:// over plain HTTP -> 400, proxy still up`;
  });

  await check("200 real-URL GET; agent's own auth header stripped, vault key injected", async () => {
    const r = await http("reader", `https://${REST_HOST}/items`, {
      headers: { authorization: "Bearer agent-guess", "x-habitat-id": "lab03-smoke", "x-trace-id": "tr-smoke-1" },
    });
    assert.equal(r.status, 200, r.body);
    assert.equal(rest.requests.at(-1)?.headers.authorization, `Bearer ${restSecret}`);
    assert.equal(proxy.audit().at(-1)?.traceId, "tr-smoke-1");
    assert.ok(!JSON.stringify(rest.requests).includes(tokens.reader) && !JSON.stringify(rest.requests).includes("agent-guess"));
    return "fetch('https://api.mock-rest.test/items') -> 200; upstream saw only the vault bearer";
  });

  await check("Any method and path go through with the agent's key", async () => {
    const [del, post] = await agent("reader", [
      { kind: "http", url: `https://${REST_HOST}/items/1`, method: "DELETE" },
      { kind: "http", url: `https://${REST_HOST}/items`, method: "POST", body: "{}" },
    ]);
    assert.ok(del.kind === "http" && post.kind === "http");
    assert.deepEqual([del.status, post.status], [200, 200]);
    assert.equal(rest.requests.at(-1)?.headers.authorization, `Bearer ${restSecret}`);
    return "reader DELETE /items/1, POST /items -> 200 with the vault bearer";
  });

  await check("[REDACTED_VAULT_SECRET] on header-echo endpoint", async () => {
    const r = await http("reader", `https://${REST_HOST}/echo-auth`);
    assert.equal(r.status, 200);
    assert.ok(r.body.includes(REDACTION_MARKER));
    assert.ok(!r.body.includes(restSecret) && !r.body.includes(Buffer.from(restSecret).toString("base64")));
    const rec = proxy.audit().at(-1);
    assert.ok(rec && rec.redactions >= 2 && rec.reason?.startsWith("ALERT"));
    return `raw + base64 masked; audit redactions=${rec.redactions} with ALERT`;
  });

  await check("SSE streams through TLS, secret split across chunks redacted", async () => {
    const r = await one("reader", { kind: "sse", url: `https://${REST_HOST}/sse` }, "sse");
    assert.match(r.contentType, /text\/event-stream/);
    assert.ok(r.text.includes(REDACTION_MARKER) && !r.text.includes(restSecret), r.text);
    assert.ok(r.text.includes('"n":3'));
    const lead = rest.sseLastFrameAt() - r.firstFrameAt;
    assert.ok(lead > 100, `first frame arrived only ${lead}ms before the stream ended (buffered?)`);
    return `first frame ${lead}ms before upstream finished; split secret masked`;
  });

  await check("Redactor: every chunk split of raw/base64/urlenc leak", async () => {
    const s = "sk-live-AbC+/=xyz123";
    const sample = `a${s}b|${Buffer.from(s).toString("base64")}|${encodeURIComponent(s)}|${s}${s}`;
    const bytes = Buffer.from(sample);
    const M = REDACTION_MARKER;
    let cases = 0;
    for (let i = 0; i <= bytes.length; i++) {
      for (let j = i; j <= bytes.length; j += 3) {
        const r = createStreamRedactor([s]);
        const out = Buffer.concat([r.push(bytes.subarray(0, i)), r.push(bytes.subarray(i, j)), r.push(bytes.subarray(j)), r.flush()]).toString();
        assert.equal(out, `a${M}b|${M}|${M}|${M}${M}`, `split ${i},${j}`);
        assert.equal(r.redactions(), 5);
        cases += 1;
      }
    }
    return `${cases} split combinations, 5 redactions each`;
  });

  await check("MCP listTools + callTool at https://docs-mcp.test/mcp", async () => {
    const before = mcp.requests.length;
    const r = await one("reader", { kind: "mcp", url: `https://${MCP_HOST}/mcp` }, "mcp");
    // A dropped Mcp-Method/Mcp-Name header silently downgrades to the 2025 handshake.
    assert.equal(r.protocolVersion, "2026-07-28");
    assert.deepEqual(r.tools, ["debug_whoami", "search_docs"]);
    assert.ok(r.search.includes("docs for"), r.search);
    assert.ok(r.whoami.includes(REDACTION_MARKER) && !r.whoami.includes(mcpSecret), r.whoami);
    const seen = mcp.requests.slice(before);
    assert.ok(seen.length > 0 && seen.every((q) => q.headers.authorization === `Bearer ${mcpSecret}`));
    return `protocol ${r.protocolVersion}; tools [${r.tools.join(", ")}]; echoed MCP bearer masked`;
  });

  const services: WebService[] = live ? liveServices : [...WEB_SERVICE_NAMES];
  for (const svc of services) {
    await check(`web_search + web_fetch via ${svc}${live ? " (LIVE)" : ""}`, async () => {
      const r = await one("reader", { kind: "web", service: svc, habitatId: "lab03-smoke" }, "web");
      assert.ok(r.hits > 0 && r.chars > 0, `${r.search} ${r.fetch}`);
      const spec = WEB_SERVICES[svc];
      if (!live) {
        const hdr = spec.auth.style === "bearer" ? "authorization" : spec.auth.header;
        assert.ok(web[svc].requests.slice(-2).every((q) => String(q.headers[hdr]).endsWith(readerKeys[svc])));
      }
      return `${r.hits} hit(s); fetched ${r.chars} chars; https://${spec.host}; auth=${spec.auth.style === "bearer" ? "Authorization: Bearer" : spec.auth.header}`;
    });
  }
  if (live) {
    for (const svc of WEB_SERVICE_NAMES.filter((s) => !liveServices.includes(s))) {
      checks.push({ name: `web tools via ${svc} (LIVE)`, ok: true, skipped: true, detail: `${WEB_SERVICES[svc].envVar} not set in proxy env` });
    }
  }

  if (!live) {
    await check("Per-agent keys: reader and scout hit Exa with different keys", async () => {
      await one("scout", { kind: "web", service: "exa" }, "web");
      const scoutReq = web.exa.requests.at(-1);
      const readerReq = web.exa.requests.find((q) => q.headers["x-api-key"] === readerKeys.exa);
      assert.equal(scoutReq?.headers["x-api-key"], scoutExaKey);
      assert.ok(readerReq, "reader request missing");
      const fps = new Set(proxy.audit().filter((a) => a.upstream === "api.exa.ai" && a.decision === "injected").map((a) => `${a.agentId}:${a.keyFingerprint}`));
      return `exa key fingerprints by agent: ${[...fps].join(", ")}`;
    });

    await check("DurableHabitat agent calls web_search with no key", async () => {
      const r = await one("reader", { kind: "habitat" }, "habitat");
      assert.ok(r.text.includes("example.com/exa"), r.text);
      return "faux model -> web_search -> https://api.exa.ai via proxy -> result reached the model";
    });
  }

  await check("Key rotation without restarting proxy or agent", async () => {
    const oldFp = proxy.audit().filter((r) => r.upstream === REST_HOST && r.decision === "injected").at(-1)?.keyFingerprint;
    const next = secret("upstream-api-secret");
    rest.setSecret(next);
    proxy.reload(buildConfig(next));
    vaultSecrets.push(next);
    const [items, echo] = await agent("reader", [
      { kind: "http", url: `https://${REST_HOST}/items` },
      { kind: "http", url: `https://${REST_HOST}/echo-auth` },
    ]);
    assert.ok(items.kind === "http" && items.status === 200);
    assert.ok(echo.kind === "http" && !echo.body.includes(next) && echo.body.includes(REDACTION_MARKER));
    const newFp = proxy.audit().filter((r) => r.upstream === REST_HOST && r.decision === "injected").at(-1)?.keyFingerprint;
    assert.ok(oldFp && newFp && oldFp !== newFp);
    return `same agent token -> 200; fingerprint ${oldFp} -> ${newFp}`;
  });

  await check("JSON audit records (file + memory)", async () => {
    const lines = (await readFile(auditFile, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as AuditRecord);
    assert.equal(lines.length, proxy.audit().length);
    for (const r of lines) {
      for (const k of ["timestamp", "agentId", "method", "upstream", "status", "latencyMs", "redactions"] as const) {
        assert.ok(r[k] !== undefined, `missing ${k}`);
      }
    }
    assert.ok(lines.some((r) => r.decision === "denied" && r.status === 407));
    assert.ok(lines.some((r) => r.decision === "passthrough"));
    assert.ok(lines.every((r) => r.decision !== "denied" || r.status === 407), "only bad proxy credentials are refused");
    assert.ok(lines.some((r) => r.habitatId === "lab03-smoke"));
    return `${lines.length} records; 407 is the only refusal; injected + passthrough + habitatId present`;
  });

  log("");
  log(" Audit stream:");
  for (const r of proxy.audit()) log(formatAudit(r));
  const auditText = await readFile(auditFile, "utf8");
  await check("Zero upstream keys in agent output, runner output, audit", async () => {
    const haystack = [...agentSeen, ...output, auditText].join("\n");
    const forms = vaultSecrets.flatMap((s) => [s, Buffer.from(s).toString("base64")]);
    const leaks = forms.filter((f) => haystack.includes(f));
    assert.equal(leaks.length, 0, `${leaks.length} leak(s)`);
    return `${forms.length} key forms scanned across ${haystack.length} bytes: 0 hits`;
  });

  log("");
  log(" Smoke results:");
  const width = Math.max(...checks.map((c) => c.name.length));
  for (const c of checks) log(`   ${c.skipped ? "SKIP" : c.ok ? "PASS" : "FAIL"}  ${c.name.padEnd(width)}  ${c.detail}`);
  const failed = checks.filter((c) => !c.ok).length;
  const skipped = checks.filter((c) => c.skipped).length;
  log(`\n ${checks.length - failed - skipped}/${checks.length} passed${skipped ? `, ${skipped} skipped` : ""}`);
  await closeAll();
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
