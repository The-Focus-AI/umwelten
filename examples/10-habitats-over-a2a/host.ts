#!/usr/bin/env node
/**
 * One `HabitatHost` serves many SQLite-backed `DurableHabitat`s as A2A 1.0
 * agents on a single Node HTTP server, opening each `habitat.sqlite` only when
 * a request for it arrives.
 *
 * Run: pnpm exec tsx examples/10-habitats-over-a2a/host.ts [--smoke]
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 */

import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { HabitatHost } from "@umwelten/habitat";

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
}

const root = await mkdtemp(join(tmpdir(), "umwelten-lab10-"));
const dataDir = join(root, "habitats");
const faux = fauxProvider({ provider: "faux", models: [{ id: "habitat-v1" }] });
faux.setResponses(
  Array.from({ length: 8 }, (_, i) => fauxAssistantMessage(`Answer ${i + 1} from a SQLite-backed habitat.`)),
);

let opens = 0;
const host = new HabitatHost({
  dataDir,
  defaultModel: { provider: "faux", modelId: "habitat-v1" },
  modelsFactory: () => {
    opens++;
    const m = createModels();
    m.setProvider(faux.provider);
    return m;
  },
});

// No publicOrigin: the card advertises the address the request came in on.
const handler = host.createHttpHandler((id) => ({ name: `Habitat ${id}` }));
const server = createServer((req, res) => void handler(req, res));
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

interface Health { openHabitats: string[] }
interface Card { name: string; supportedInterfaces: Array<{ url: string }> }
interface RpcBody { result?: { task?: { status?: { state?: string; message?: { parts?: Array<{ text?: string }> } } } } }

const send = (url: string, messageId: string, text: string) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "a2a-version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: messageId,
      method: "SendMessage",
      params: { message: { messageId, role: "ROLE_USER", parts: [{ text }] } },
    }),
  });
const answerOf = (b: RpcBody) => b.result?.task?.status?.message?.parts?.[0]?.text ?? "";

try {
  const before = (await (await fetch(`${base}/health`)).json()) as Health;
  check("lazy-open", before.openHabitats.length === 0 && !existsSync(dataDir),
    `before any request: ${before.openHabitats.length} open, data dir exists=${existsSync(dataDir)}`);

  // 1. Discover a habitat; the card names an endpoint a client can actually reach.
  const card = (await (await fetch(`${base}/habitats/research/.well-known/agent-card.json`)).json()) as Card;
  const endpoint = card.supportedInterfaces[0]?.url ?? "";
  console.log(`Agent card: ${card.name} → ${endpoint}`);
  check("card-reachable", endpoint === `${base}/habitats/research/a2a`, `card endpoint ${endpoint}`);

  // 2. Talk to it through the endpoint the card advertised.
  const reply = await send(endpoint, "msg-1", "Ping research").catch((err: unknown) => {
    check("card-endpoint-answers", false, `${endpoint}: ${String(err)}`);
    return send(`${base}/habitats/research/a2a`, "msg-1", "Ping research");
  });
  const first = (await reply.json()) as RpcBody;
  console.log(`research: ${first.result?.task?.status?.state} "${answerOf(first)}"`);
  check("a2a-answer", first.result?.task?.status?.state === "TASK_STATE_COMPLETED" && answerOf(first).startsWith("Answer"),
    `${first.result?.task?.status?.state} "${answerOf(first)}"`);
  check("own-sqlite", existsSync(join(dataDir, "research", "habitat.sqlite")),
    `habitats/research/habitat.sqlite exists=${existsSync(join(dataDir, "research", "habitat.sqlite"))}`);

  // 3. Two first requests to a new habitat at once open its file once.
  opens = 0;
  const [a, b] = await Promise.all([
    send(`${base}/habitats/support/a2a`, "msg-2", "one"),
    send(`${base}/habitats/support/a2a`, "msg-3", "two"),
  ]);
  check("open-once", a.status === 200 && b.status === 200 && opens === 1,
    `statuses ${a.status}, ${b.status}; habitat opened ${opens} time(s)`);

  // 4. Habitat ids can't name a path outside the data directory.
  const escape = await fetch(`${base}/habitats/..%2F..%2Fescaped/.well-known/agent-card.json`);
  const after = (await (await fetch(`${base}/health`)).json()) as Health;
  check("id-traversal-refused", escape.status === 400 && !existsSync(join(root, "escaped")) && !existsSync(join(tmpdir(), "escaped")),
    `HTTP ${escape.status}; open: [${after.openHabitats.join(", ")}]; data dir: [${(await readdir(dataDir)).join(", ")}]`);
} finally {
  server.close();
  await host.closeAll();
  if (!process.argv.includes("--keep")) await rm(root, { recursive: true, force: true });
}

console.log("");
for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
const passed = results.filter((c) => c.ok).length;
console.log(`\n  ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
