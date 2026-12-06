/**
 * End to end: `serveAgent()` against the Focus skills server
 * (apps/focus-skills), with a fake GitHub OAuth upstream and the memory store.
 *
 * Signs in (DCR + PKCE → GitHub), lists the 15 standards skills, loads one
 * after approval, and checks the users and usage rows the server wrote.
 *
 *   pnpm run demo:focus-skills      (fetches the pinned skills first)
 */

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { serveAgent } from "@umwelten/agent";
import { createFocusSkillsHandler } from "../../apps/focus-skills/src/app.js";
import { MemoryUsageStore } from "../../apps/focus-skills/src/usage.js";
import { fetchSkills } from "../../apps/focus-skills/scripts/fetch-skills.js";
import { installDemoModel } from "./demo-model.js";

const listen = (s: Server) =>
  new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const step = (msg: string) => console.log(`✓ ${msg}`);

// ── Fake GitHub: authorize redirects straight back; /user has no email. ──
const issued = new Set<string>();
const github = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  const auth = req.headers.authorization ?? "";
  if (url.pathname === "/login/oauth/authorize") {
    assert.equal(url.searchParams.get("scope"), "user:email");
    const back = new URL(url.searchParams.get("redirect_uri")!);
    back.searchParams.set("code", "gh-code-1");
    back.searchParams.set("state", url.searchParams.get("state")!);
    res.writeHead(302, { location: back.toString() }).end();
  } else if (url.pathname === "/login/oauth/access_token" && req.method === "POST") {
    let body = "";
    for await (const c of req) body += c;
    const p = new URLSearchParams(body);
    assert.equal(p.get("code"), "gh-code-1");
    assert.equal(p.get("client_secret"), "test-secret");
    issued.add("gho_test");
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ access_token: "gho_test", token_type: "bearer", scope: "user:email" }));
  } else if (url.pathname === "/user" && issued.has(auth.slice(7))) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ id: 4242, login: "octo-focus", email: null }));
  } else if (url.pathname === "/user/emails" && issued.has(auth.slice(7))) {
    res.writeHead(200, { "content-type": "application/json" });
    // The primary verified address is not the first one listed.
    res.end(JSON.stringify([
      { email: "old@example.com", primary: false, verified: true },
      { email: "octo@example.com", primary: true, verified: true },
    ]));
  } else {
    res.writeHead(401).end();
  }
});

const ghPort = await listen(github);
const skillsDir = await fetchSkills();
const store = new MemoryUsageStore();
const handler = await createFocusSkillsHandler({
  skillsDir,
  store,
  github: {
    clientId: "test-client",
    clientSecret: "test-secret",
    webBase: `http://127.0.0.1:${ghPort}`,
    apiBase: `http://127.0.0.1:${ghPort}`,
  },
});
const focus = createServer((req, res) => void handler(req, res));
const focusPort = await listen(focus);
const authDir = await mkdtemp(join(tmpdir(), "focus-skills-auth-"));
const models = createModels();
const demo = installDemoModel(models);
const srv = await serveAgent({
  id: "skills-agent",
  name: "skills-agent",
  storage: new MemoryStorage(),
  models,
  model: { provider: demo.provider, modelId: demo.modelId },
  oauthPort: 3400 + Math.floor(Math.random() * 1000),
  authDir,
  sandbox: false,
  mcpServer: false,
});

type State = {
  busy: boolean;
  servers: Array<{ label: string; auth?: { status: string; url?: string }; error?: string; skills: Array<{ qualifiedName: string; approved: boolean }> }>;
  pending: Array<{ key: string; kind: string; skill?: { qualifiedName: string } }>;
  messages: Array<{ role: string; text: string; toolName?: string; isError?: boolean }>;
};
const api = async <T>(path: string, body?: unknown): Promise<T> => {
  if (body !== undefined) demo.topUp();
  const r = await fetch(srv.url + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const j = (await r.json()) as T & { error?: string };
  if (!r.ok) throw new Error(j.error);
  return j;
};
const state = () => api<State>("/api/state");
async function until(pred: (s: State) => boolean, what: string, ms = 15_000): Promise<State> {
  const start = Date.now();
  for (;;) {
    const s = await state();
    if (pred(s)) return s;
    if (Date.now() - start > ms) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(s.servers)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

try {
  await api("/api/servers", { url: `http://127.0.0.1:${focusPort}/mcp`, label: "focus" });
  let s = await until((x) => Boolean(x.servers[0]?.auth?.url), "sign-in URL");
  step("connecting answered 401; the agent registered by DCR and offered a sign-in URL");

  // The operator's browser: our /oauth/authorize → GitHub → /oauth/upstream-callback → agent loopback.
  let next = s.servers[0]!.auth!.url!;
  for (let hop = 0; hop < 4; hop++) {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 20 && !res; attempt++) {
      res = await fetch(next, { redirect: "manual" }).catch(async () => {
        await new Promise((r) => setTimeout(r, 100));
        return undefined;
      });
    }
    if (!res || res.status !== 302) break;
    next = res.headers.get("location")!;
  }
  s = await until((x) => x.servers[0]?.auth?.status === "signed-in", "signed in");
  const focusServer = s.servers[0]!;
  assert.equal(focusServer.skills.length, 15, JSON.stringify(focusServer.skills.map((k) => k.qualifiedName)));
  assert.ok(focusServer.skills.some((k) => k.qualifiedName === "focus/tech-research"));
  step("signed in with GitHub; 15 standards skills listed");

  await api("/api/chat", { text: "Run tech research on two vector databases" });
  s = await until((x) => x.pending.some((p) => p.kind === "skill-load"), "approval");
  // The offline demo model picks a skill by word overlap; any listed one will do.
  const picked = s.pending[0]!.skill!.qualifiedName;
  assert.ok(focusServer.skills.some((k) => k.qualifiedName === picked));
  await api(`/api/approvals/${encodeURIComponent(s.pending[0]!.key)}`, { allow: true });
  s = await until((x) => !x.busy && x.messages.at(-1)?.role === "assistant", "answer");
  assert.ok(s.messages.some((m) => m.toolName === "skill_load" && !m.isError));
  step(`approved and loaded ${picked} (verified read)`);

  const users = await store.users();
  assert.equal(users.length, 1);
  assert.deepEqual({ ...users[0], first_seen: undefined, last_seen: undefined }, {
    github_id: "4242", login: "octo-focus", email: "octo@example.com", first_seen: undefined, last_seen: undefined,
  });
  assert.ok(users[0]!.last_seen >= users[0]!.first_seen);
  const usage = await store.usage();
  const methods = new Set(usage.map((u) => u.method));
  for (const m of ["skills/list", "resources/read"]) assert.ok(methods.has(m), `usage has ${m}: ${[...methods]}`);
  assert.ok(usage.every((u) => u.github_id === "4242" && u.client_name === "umwelten-mcp-client"));
  const loads = usage.filter((u) => u.skill_load);
  assert.deepEqual(loads.map((u) => u.uri), [`skill://${picked.split("/")[1]}/SKILL.md`]);
  step(`store: 1 user (4242 octo-focus octo@example.com), ${usage.length} usage rows, 1 skill load`);
  console.table(usage.map((u) => ({ method: u.method, uri: u.uri, load: u.skill_load, client: `${u.client_name}@${u.client_version}` })));
  console.log("\nfocus-skills e2e: all checks passed");
} finally {
  await srv.close();
  focus.closeAllConnections();
  focus.close();
  github.closeAllConnections();
  github.close();
  await rm(authDir, { recursive: true, force: true });
}
