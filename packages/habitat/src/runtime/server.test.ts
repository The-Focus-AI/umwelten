import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import { tool } from "@umwelten/pi";
import { memorySkillFiles, SkillsExtension } from "@umwelten/protocols";
import { createTestMcpServer, type TestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import { buildHabitatUIResource, withUIResources } from "../ui-resources.js";
import { DurableHabitat } from "../durable/durable-habitat.js";
import {
  buildBwrapArgs,
  buildSandboxEnv,
  buildSandboxShellArgs,
  createSandboxedShellScript,
  loadHabitatManifest,
  serveHabitat,
  type RunningHabitatServer,
} from "./index.js";

const execFileAsync = promisify(execFile);

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

describe("Habitat runtime (manifest, sandbox, beats, serveHabitat)", () => {
  let rootDir: string;
  const serversToClose: RunningHabitatServer[] = [];
  const rawServers: Server[] = [];

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-runtime-"));
  });

  afterEach(async () => {
    while (serversToClose.length > 0) {
      await serversToClose.pop()!.close().catch(() => {});
    }
    while (rawServers.length > 0) {
      const s = rawServers.pop()!;
      await new Promise<void>((r) => s.close(() => r()));
    }
    await rm(rootDir, { recursive: true, force: true });
  });

  it("loads habitat.json, resolves .md instructions and relative paths, and blocks path traversal", async () => {
    const ws = join(rootDir, "ws");
    await mkdir(join(ws, "habitat", "skills"), { recursive: true });
    await mkdir(join(ws, "habitat", "components"), { recursive: true });
    await writeFile(join(ws, "habitat", "INSTRUCTIONS.md"), "You are the ontology habitat.");
    await writeFile(
      join(ws, "habitat.json"),
      JSON.stringify({
        id: "ontology",
        name: "Engineering Habitat",
        model: "mycel:default",
        instructions: "habitat/INSTRUCTIONS.md",
        skills: "habitat/skills",
        readOnly: ["docs", "habitat/skills"],
        keys: ["mycel"],
        shell: {
          components: ["chat", "beats", "workspace"],
          customDir: "habitat/components",
        },
        defaultProvider: "mycel",
      }),
    );

    const manifest = await loadHabitatManifest(ws);
    expect(manifest.id).toBe("ontology");
    expect(manifest.name).toBe("Engineering Habitat");
    expect(manifest.resolvedInstructions).toBe("You are the ontology habitat.");
    expect(manifest.readOnlyPaths).toEqual([join(ws, "docs"), join(ws, "habitat", "skills")]);
    expect(manifest.skillsDirs).toEqual([join(ws, "habitat", "skills")]);
    expect(manifest.shellCustomDir).toBe(join(ws, "habitat", "components"));
    expect(manifest.defaultProvider).toBe("mycel");

    // Path traversal in instructions is rejected
    const badWs = join(rootDir, "bad-ws");
    await mkdir(badWs, { recursive: true });
    await writeFile(join(rootDir, "secret.md"), "secret");
    await writeFile(
      join(badWs, "habitat.json"),
      JSON.stringify({ id: "bad", instructions: "../secret.md" }),
    );
    await expect(loadHabitatManifest(badWs)).rejects.toThrow(/escapes workspace root/);
  });

  it("builds bwrap args & sandboxed shell scripts with allow-listed env and secret isolation", async () => {
    const ws = join(rootDir, "home", "alice", "repo");
    const fakeHome = join(rootDir, "home", "alice");
    const dataDir = join(ws, "data");
    const storeDir = join(ws, "store");
    const roDir = join(ws, "docs");
    await mkdir(ws, { recursive: true });
    await mkdir(dataDir, { recursive: true });
    await mkdir(storeDir, { recursive: true });
    await mkdir(roDir, { recursive: true });
    const sqlitePath = join(storeDir, "habitat.sqlite");
    await writeFile(sqlitePath, "");

    const env = buildSandboxEnv({
      workspaceDir: ws,
      dataDir,
      databasePath: join(dataDir, "agent.sqlite"),
      inheritEnv: {
        PATH: "/usr/bin:/bin",
        HOME: fakeHome,
        HTTP_PROXY: "http://127.0.0.1:7453",
        HTTPS_PROXY: "http://127.0.0.1:7453",
        NODE_EXTRA_CA_CERTS: "/etc/ssl/proxy.pem",
        OPENAI_API_KEY: "sk-leaked-secret",
        ANTHROPIC_API_KEY: "sk-ant-leaked",
        GITHUB_TOKEN: "ghp_leaked",
      },
    });
    expect(env.HOME).toBe("/tmp/habitat-home");
    expect(env.HTTP_PROXY).toBe("http://127.0.0.1:7453");
    expect(env.NODE_EXTRA_CA_CERTS).toBe("/etc/ssl/proxy.pem");
    expect(env.DATABASE_PATH).toBe(join(dataDir, "agent.sqlite"));
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();

    const bwrapArgs = buildBwrapArgs({
      workspaceDir: ws,
      dataDir,
      readOnlyDirs: [roDir],
      storeDir,
      habitatSqlitePath: sqlitePath,
      homeDir: fakeHome,
    });
    expect(bwrapArgs).toContain("--clearenv");
    expect(bwrapArgs).toContain("--unshare-pid");
    expect(bwrapArgs).toContain("--die-with-parent");
    expect(bwrapArgs.join(" ")).toContain(`--ro-bind / /`);
    expect(bwrapArgs.join(" ")).toContain(`--tmpfs ${fakeHome}`);
    expect(bwrapArgs.join(" ")).toContain(`--bind ${ws} ${ws}`);
    expect(bwrapArgs.join(" ")).toContain(`--bind ${dataDir} ${dataDir}`);
    expect(bwrapArgs.join(" ")).toContain(`--ro-bind ${roDir} ${roDir}`);
    expect(bwrapArgs.join(" ")).toContain(`--tmpfs ${storeDir}`);
    expect(bwrapArgs.join(" ")).toContain(`--ro-bind /dev/null ${sqlitePath}`);
    // $HOME tmpfs MUST come before workspace bind so workspace under $HOME survives
    expect(bwrapArgs.indexOf(fakeHome)).toBeLessThan(bwrapArgs.indexOf(ws));

    const forced = buildSandboxShellArgs("echo ok", {
      workspaceDir: ws,
      forceBwrap: true,
    });
    expect(forced.sandboxed).toBe(true);
    expect(forced.command).toBe("bwrap");
    expect(forced.args).toContain("env");
    expect(forced.args).toContain("-i");

    // Verify generated script runs cleanly on this host via `script -c <cmd>`
    const scriptPath = join(rootDir, "sandbox-shell.sh");
    await writeFile(
      scriptPath,
      createSandboxedShellScript({
        workspaceDir: ws,
        inheritEnv: { PATH: process.env.PATH, OPENAI_API_KEY: "should-not-leak" },
      }),
      "utf8",
    );
    await chmod(scriptPath, 0o755);
    const { stdout } = await execFileAsync(scriptPath, [
      "-c",
      'printf "%s|%s|%s" "$(pwd -P)" "$HOME" "${OPENAI_API_KEY:-unset}"',
    ]);
    const [actualPwd, actualHome, actualKey] = stdout.split("|");
    expect(actualPwd).toMatch(/repo$/);
    expect(actualHome).toBe("/tmp/habitat-home");
    expect(actualKey).toBe("unset");
  });

  it("enforces Bearer SHA-256 auth on /ask and serves /health, /readyz, /a2a, /api/*, and /shell/*", async () => {
    const ws = join(rootDir, "habitat-ws");
    await mkdir(join(ws, "notes"), { recursive: true });
    await mkdir(join(ws, "custom-ui"), { recursive: true });
    await writeFile(join(ws, "notes", "findings.md"), "# Findings\n\nEverything works.");
    await writeFile(
      join(ws, "custom-ui", "hello.js"),
      'export default { name: "hello", apply() { return () => {}; } };',
    );
    await writeFile(
      join(ws, "habitat.json"),
      JSON.stringify({
        id: "test-hab",
        name: "Test Habitat",
        instructions: "You are a helpful test habitat.",
        shell: {
          components: ["chat", "beats", "connections", "workspace", "traces"],
          customDir: "custom-ui",
        },
      }),
    );

    // Initialize a real git repo in ws
    await execFileAsync("git", ["init", "-b", "main"], { cwd: ws });
    await execFileAsync("git", ["config", "user.email", "test@thefocus.ai"], { cwd: ws });
    await execFileAsync("git", ["config", "user.name", "TheFocus.AI Test"], { cwd: ws });
    await execFileAsync("git", ["add", "habitat.json"], { cwd: ws });
    await execFileAsync("git", ["commit", "-m", "initial habitat"], { cwd: ws });

    // Audit JSONL file
    const auditFile = join(rootDir, "audit.jsonl");
    await writeFile(
      auditFile,
      [
        JSON.stringify({ timestamp: "2026-12-03T00:00:00Z", method: "POST", host: "api.mycel.test", credential: "mycel", status: 200 }),
        JSON.stringify({ timestamp: "2026-12-03T00:01:00Z", method: "GET", host: "api.github.com", credential: "github", status: 200 }),
      ].join("\n") + "\n",
    );

    // Real mock Mycel server for /api/traces proxy
    const mycelSrv = createServer((req, res) => {
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      if (u.pathname === "/api/traces") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            traces: [
              {
                id: "tr-1",
                endUser: u.searchParams.get("endUser"),
                model: "default",
                supplier: "gpu-1",
                inputTokens: 120,
                outputTokens: 45,
                chargeMicrodollars: 350,
                latencyMs: 210,
                status: "ok",
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    rawServers.push(mycelSrv);
    await new Promise<void>((r) => mycelSrv.listen(0, "127.0.0.1", r));
    const mycelPort = (mycelSrv.address() as { port: number }).port;

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage("Ask reply one."),
      fauxAssistantMessage(
        [fauxToolCall("show_card", {}, { id: "card-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Chat reply with UI."),
      fauxAssistantMessage("Beat lens answer: user greeted."),
      fauxAssistantMessage("A2A reply two."),
    ]);

    const habitat = await DurableHabitat.open({
      id: "test-hab",
      name: "Test Habitat",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      tools: {
        show_card: tool({
          description: "Show a card",
          inputSchema: z.object({}),
          execute: () =>
            withUIResources({ ok: true }, [
              buildHabitatUIResource({ uri: "ui://test/card", html: "<p>Card UI</p>" }),
            ]),
        }),
      },
    });

    const srv = await serveHabitat({
      habitat,
      workspaceDir: ws,
      model: { provider: "faux", modelId: "faux-1" },
      bearerToken: "secret-bearer-123",
      auditFile,
      mycelUrl: `http://127.0.0.1:${mycelPort}`,
    });
    serversToClose.push(srv);

    // 1. /health and /readyz
    const health = await fetch(`${srv.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: "ok",
      id: "test-hab",
      name: "Test Habitat",
    });
    const readyz = await fetch(`${srv.url}/readyz`);
    expect(readyz.status).toBe(200);
    expect((await readyz.json() as { ready: boolean }).ready).toBe(true);

    // 2. / redirects to /shell/
    const rootRes = await fetch(`${srv.url}/`, { redirect: "manual" });
    expect(rootRes.status).toBe(302);
    expect(rootRes.headers.get("location")).toBe("/shell/");

    // 3. /ask enforces Bearer token
    const noAuth = await fetch(`${srv.url}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });
    expect(noAuth.status).toBe(401);

    const badAuth = await fetch(`${srv.url}/ask`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({ prompt: "hello" }),
    });
    expect(badAuth.status).toBe(401);

    const goodAuth = await fetch(`${srv.url}/ask`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer secret-bearer-123",
      },
      body: JSON.stringify({ prompt: "hello" }),
    });
    expect(goodAuth.status).toBe(200);
    const askJson = (await goodAuth.json()) as { text: string; answerEntryId: number };
    expect(askJson.text).toBe("Ask reply one.");
    expect(askJson.answerEntryId).toBeDefined();

    // 4. /api/chat + /api/state + /api/beats + /api/beats/ask
    const chatRes = await fetch(`${srv.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "show me the card" }),
    });
    expect(chatRes.status).toBe(202);

    let stateJson: {
      busy: boolean;
      messages: Array<{ role: string; text?: string; ui?: unknown[] }>;
      beats: Array<{ index: number; answerEntryId?: string; lens?: { qa: Array<{ answer?: string }> } }>;
    } | undefined;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${srv.url}/api/state`);
      const body = (await r.json()) as typeof stateJson;
      if (!body!.busy && body!.messages.some((m) => m.text === "Chat reply with UI.")) {
        stateJson = body;
        break;
      }
      await new Promise((r2) => setTimeout(r2, 25));
    }
    expect(stateJson).toBeDefined();
    expect(stateJson!.messages.some((m) => m.role === "tool" && Array.isArray(m.ui) && m.ui.length === 1)).toBe(true);
    expect(stateJson!.beats).toHaveLength(2);

    const beat2 = stateJson!.beats[1]!;
    expect(beat2.answerEntryId).toBeTruthy();

    const beatsGet = await fetch(`${srv.url}/api/beats`);
    expect(beatsGet.status).toBe(200);

    const beatAsk = await fetch(`${srv.url}/api/beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerEntryId: beat2.answerEntryId, lens: "intent" }),
    });
    expect(beatAsk.status).toBe(202);
    const { forkId } = (await beatAsk.json()) as { forkId: number };
    expect(typeof forkId).toBe("number");

    let lensAnswer: string | undefined;
    for (let i = 0; i < 40; i++) {
      const bRes = await (await fetch(`${srv.url}/api/beats`)).json() as {
        beats: Array<{ answerEntryId?: string; lens?: { qa: Array<{ answer?: string }> } }>;
      };
      const found = bRes.beats.find((b) => b.answerEntryId === beat2.answerEntryId);
      lensAnswer = found?.lens?.qa?.[0]?.answer;
      if (lensAnswer) break;
      await new Promise((r2) => setTimeout(r2, 25));
    }
    expect(lensAnswer).toBe("Beat lens answer: user greeted.");

    // 5. /api/chat/new creates a fresh conversation
    const newChat = await fetch(`${srv.url}/api/chat/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(newChat.status).toBe(200);
    const { conversationId: newConvId } = (await newChat.json()) as { conversationId: number };
    expect(typeof newConvId).toBe("number");

    // 6. /api/workspace
    const wsRes = await fetch(`${srv.url}/api/workspace`);
    expect(wsRes.status).toBe(200);
    const wsJson = (await wsRes.json()) as {
      configured: boolean;
      branch: string;
      dirty: boolean;
      commits: Array<{ subject: string }>;
      findings: string;
    };
    expect(wsJson.configured).toBe(true);
    expect(wsJson.branch).toBe("main");
    expect(wsJson.dirty).toBe(true); // notes/findings.md + custom-ui/hello.js are untracked
    expect(wsJson.commits[0]?.subject).toBe("initial habitat");
    expect(wsJson.findings).toContain("Everything works.");

    // 7. /api/audit & /api/traces
    const auditRes = await fetch(`${srv.url}/api/audit`);
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { entries: Array<{ host: string }> };
    expect(auditJson.entries).toHaveLength(2);
    expect(auditJson.entries[0]?.host).toBe("api.github.com"); // newest first

    const tracesRes = await fetch(`${srv.url}/api/traces`);
    expect(tracesRes.status).toBe(200);
    const tracesJson = (await tracesRes.json()) as {
      available: boolean;
      traces: Array<{ id: string; endUser: string }>;
    };
    expect(tracesJson.available).toBe(true);
    expect(tracesJson.traces[0]?.id).toBe("tr-1");
    expect(tracesJson.traces[0]?.endUser).toBe("test-hab");

    // 8. /.well-known/agent-card.json & /a2a (protected by bearerToken)
    const cardDenied = await fetch(`${srv.url}/.well-known/agent-card.json`);
    expect(cardDenied.status).toBe(401);

    const cardRes = await fetch(`${srv.url}/.well-known/agent-card.json`, {
      headers: { authorization: "Bearer secret-bearer-123" },
    });
    expect(cardRes.status).toBe(200);
    const card = (await cardRes.json()) as { name: string };
    expect(card.name).toBe("Test Habitat");

    const a2aDenied = await fetch(`${srv.url}/a2a`, {
      method: "POST",
      headers: { "content-type": "application/json", "a2a-version": "1.0" },
      body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "SendMessage", params: {} }),
    });
    expect(a2aDenied.status).toBe(401);

    const a2aOk = await fetch(`${srv.url}/a2a`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "a2a-version": "1.0",
        authorization: "Bearer secret-bearer-123",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "1",
        method: "SendMessage",
        params: {
          message: {
            messageId: "m-a2a",
            role: "ROLE_USER",
            parts: [{ text: "Hello via A2A" }],
          },
        },
      }),
    });
    expect(a2aOk.status).toBe(200);

    // 9. /shell/* serving contract
    const manifestRes = await fetch(`${srv.url}/shell/manifest.json`);
    expect(manifestRes.status).toBe(200);
    const shellManifest = (await manifestRes.json()) as {
      entries: Array<{ id: string; url: string }>;
    };
    expect(shellManifest.entries.map((e) => e.id)).toEqual([
      "chat",
      "beats",
      "connections",
      "workspace",
      "traces",
      "custom:hello",
    ]);

    const chatJs = await fetch(`${srv.url}/shell/components/chat.js`);
    expect(chatJs.status).toBe(200);
    expect(await chatJs.text()).toContain('name: "chat"');

    const soloChat = await fetch(`${srv.url}/shell/solo/chat/`);
    expect(soloChat.status).toBe(200);
    expect(await soloChat.text()).toContain('"chat"');

    const substrateJs = await fetch(`${srv.url}/shell/substrate/index.js`);
    expect(substrateJs.status).toBe(200);
    expect(await substrateJs.text()).toContain("createContext");

    const customJs = await fetch(`${srv.url}/shell/custom/hello.js`);
    expect(customJs.status).toBe(200);
    expect(await customJs.text()).toContain('name: "hello"');
  });

  it("reverse-proxies / to a managed app subprocess ($PORT) when app is configured", async () => {
    const ws = join(rootDir, "app-ws");
    await mkdir(ws, { recursive: true });
    await writeFile(
      join(ws, "app.mjs"),
      [
        'import { createServer } from "node:http";',
        'const srv = createServer((req, res) => {',
        '  res.writeHead(200, { "content-type": "application/json" });',
        '  res.end(JSON.stringify({ appPort: Number(process.env.PORT), path: req.url }));',
        "});",
        'srv.listen(Number(process.env.PORT), "127.0.0.1");',
      ].join("\n"),
    );

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([fauxAssistantMessage("hi")]);

    const srv = await serveHabitat({
      id: "with-app",
      workspaceDir: ws,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      app: "app.mjs",
    });
    serversToClose.push(srv);

    // Wait briefly for the child HTTP server to start listening
    let appRes: { appPort: number; path: string } | undefined;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${srv.url}/?foo=bar`);
      if (r.status === 200) {
        appRes = (await r.json()) as { appPort: number; path: string };
        break;
      }
      await new Promise((r2) => setTimeout(r2, 50));
    }
    expect(appRes).toBeDefined();
    expect(appRes!.appPort).toBeGreaterThan(0);
    expect(appRes!.path).toBe("/?foo=bar");

    // Shell still works at /shell/
    const shellRes = await fetch(`${srv.url}/shell/manifest.json`);
    expect(shellRes.status).toBe(200);
  });

  it("returns { traces: [] } cleanly when MYCEL_URL is unset or unreachable, and connects MCP servers + approves skills", async () => {
    const catalog = await SkillsExtension.load(
      memorySkillFiles({
        "release-notes/SKILL.md":
          "---\nname: release-notes\ndescription: Draft concise release notes\n---\nSummarize user-facing changes.\n",
      }),
    );
    const mcpSrv: TestMcpServer = createTestMcpServer({
      name: "docs-mcp",
      skills: catalog,
      register(s) {
        s.registerTool(
          "ping_tool",
          { description: "Ping tool", inputSchema: {} },
          async () => ({ content: [{ type: "text", text: "pong" }] }),
        );
      },
    });
    const mcpUrl = await mcpSrv.listen(0);

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("skill_load", { skill: "docs/release-notes" }, { id: "sk-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Release notes skill loaded."),
    ]);

    const srv = await serveHabitat({
      id: "no-mycel",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      mycelUrl: "http://127.0.0.1:1",
    });
    serversToClose.push(srv);

    try {
      const tracesRes = await fetch(`${srv.url}/api/traces`);
      expect(tracesRes.status).toBe(200);
      const tracesJson = (await tracesRes.json()) as { traces: unknown[]; available: boolean };
      expect(tracesJson.traces).toEqual([]);
      expect(tracesJson.available).toBe(false);

      // Connect real loopback MCP server via POST /api/servers
      const addRes = await fetch(`${srv.url}/api/servers`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: mcpUrl, label: "docs" }),
      });
      expect(addRes.status).toBe(200);
      expect(await addRes.json()).toMatchObject({ label: "docs", kind: "mcp" });

      const serversRes = await fetch(`${srv.url}/api/servers`);
      expect(serversRes.status).toBe(200);
      const serversJson = (await serversRes.json()) as {
        servers: Array<{
          label: string;
          skills: Array<{ name: string; uri: string; approved: boolean }>;
          tools: Array<{ name: string }>;
        }>;
      };
      expect(serversJson.servers).toHaveLength(1);
      expect(serversJson.servers[0]?.skills[0]?.name).toBe("release-notes");
      expect(serversJson.servers[0]?.skills[0]?.approved).toBe(false);

      // Trigger skill_load via /api/chat -> parks on pending approval -> approve via /api/skills/approve
      await fetch(`${srv.url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "load release-notes skill" }),
      });

      let pendingKey: string | undefined;
      for (let i = 0; i < 40; i++) {
        const s = (await (await fetch(`${srv.url}/api/servers`)).json()) as {
          pending: Array<{ key: string; kind: string }>;
        };
        pendingKey = s.pending[0]?.key;
        if (pendingKey) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(pendingKey).toBeTruthy();

      const approveRes = await fetch(`${srv.url}/api/skills/approve`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ key: pendingKey, allow: true }),
      });
      expect(approveRes.status).toBe(200);

      let finalText = "";
      for (let i = 0; i < 40; i++) {
        const st = (await (await fetch(`${srv.url}/api/state`)).json()) as {
          busy: boolean;
          messages: Array<{ role: string; text?: string }>;
        };
        if (!st.busy && st.messages.some((m) => m.text === "Release notes skill loaded.")) {
          finalText = "Release notes skill loaded.";
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(finalText).toBe("Release notes skill loaded.");
    } finally {
      await mcpSrv.close();
    }
  });
});
