import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createServer, request as httpRequest, type Server } from "node:http";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { z } from "zod";
import { tool } from "@umwelten/pi";
import {
  discoverAgentEndpoint,
  memorySkillFiles,
  RemoteMcpClient,
  SkillsExtension,
} from "@umwelten/protocols";
import { createTestMcpServer, type TestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import { WebSocket } from "ws";
import { buildAgentUIResource, withUIResources } from "../ui-resources.js";
import { DurableAgent } from "../durable/durable-agent.js";
import {
  DEFAULT_SHELL_COMPONENTS,
  attachTerminalWebSocket,
  buildBwrapArgs,
  buildSandboxEnv,
  buildSandboxShellArgs,
  createSandboxedShellScript,
  loadAgentManifest,
  serveAgent,
  type RunningAgentServer,
} from "./index.js";

const execFileAsync = promisify(execFile);

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

describe("Agent runtime (manifest, sandbox, beats, serveAgent)", () => {
  let rootDir: string;
  const serversToClose: RunningAgentServer[] = [];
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

  it("loads agent.json by default, supports custom manifestFile, resolves .md instructions, and blocks path traversal", async () => {
    const ws = join(rootDir, "ws");
    await mkdir(join(ws, "agent", "skills"), { recursive: true });
    await mkdir(join(ws, "agent", "components"), { recursive: true });
    await writeFile(join(ws, "agent", "INSTRUCTIONS.md"), "You are the research agent.");
    await writeFile(
      join(ws, "agent.json"),
      JSON.stringify({
        id: "research",
        name: "Engineering Agent",
        model: "anthropic:claude-sonnet-4-5",
        instructions: "agent/INSTRUCTIONS.md",
        skills: "agent/skills",
        readOnly: ["docs", "agent/skills"],
        shell: {
          components: ["chat", "beats", "workspace"],
          customDir: "agent/components",
        },
        defaultProvider: "anthropic",
      }),
    );

    const manifest = await loadAgentManifest(ws);
    expect(manifest.id).toBe("research");
    expect(manifest.name).toBe("Engineering Agent");
    expect(manifest.resolvedInstructions).toBe("You are the research agent.");
    expect(manifest.readOnlyPaths).toEqual([join(ws, "docs"), join(ws, "agent", "skills")]);
    expect(manifest.skillsDirs).toEqual([join(ws, "agent", "skills")]);
    expect(manifest.shellCustomDir).toBe(join(ws, "agent", "components"));
    expect(manifest.defaultProvider).toBe("anthropic");

    // Custom manifestFile option (e.g. habitat.json)
    await writeFile(
      join(ws, "habitat.json"),
      JSON.stringify({ id: "custom-hab", name: "Custom Habitat" }),
    );
    const customManifest = await loadAgentManifest(ws, { manifestFile: "habitat.json" });
    expect(customManifest.id).toBe("custom-hab");
    expect(customManifest.name).toBe("Custom Habitat");

    // Path traversal in instructions is rejected
    const badWs = join(rootDir, "bad-ws");
    await mkdir(badWs, { recursive: true });
    await writeFile(join(rootDir, "secret.md"), "secret");
    await writeFile(
      join(badWs, "agent.json"),
      JSON.stringify({ id: "bad", instructions: "../secret.md" }),
    );
    await expect(loadAgentManifest(badWs)).rejects.toThrow(/escapes workspace root/);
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
    const sqlitePath = join(storeDir, "agent.sqlite");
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
    expect(env.HOME).toBe("/tmp/agent-home");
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
      agentSqlitePath: sqlitePath,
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
    expect(actualHome).toBe("/tmp/agent-home");
    expect(actualKey).toBe("unset");
  });

  it("enforces Bearer SHA-256 auth on /ask and serves /health, /readyz, /a2a, /api/*, and /shell/*", async () => {
    const ws = join(rootDir, "agent-ws");
    await mkdir(join(ws, "notes"), { recursive: true });
    await mkdir(join(ws, "custom-ui"), { recursive: true });
    await writeFile(join(ws, "notes", "findings.md"), "# Findings\n\nEverything works.");
    await writeFile(
      join(ws, "custom-ui", "hello.js"),
      'export default { name: "hello", apply() { return () => {}; } };',
    );
    await writeFile(
      join(ws, "agent.json"),
      JSON.stringify({
        id: "test-agent",
        name: "Test Agent",
        instructions: "You are a helpful test agent.",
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
    await execFileAsync("git", ["add", "agent.json"], { cwd: ws });
    await execFileAsync("git", ["commit", "-m", "initial agent"], { cwd: ws });

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage("Ask reply one."),
      fauxAssistantMessage(
        [
          fauxToolCall("show_card", {}, { id: "card-1" }),
          fauxToolCall(
            "publish_ui_resource",
            { uri: "ui://test/published", html: "<p>Published UI</p>" },
            { id: "pub-1" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Chat reply with UI."),
      fauxAssistantMessage("Finished: turn completed cleanly."),
      fauxAssistantMessage('{"id":"D-1","status":"decided"}'),
      fauxAssistantMessage("A2A reply two."),
    ]);

    const agent = await DurableAgent.open({
      id: "test-agent",
      name: "Test Agent",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      tools: {
        show_card: tool({
          description: "Show a card",
          inputSchema: z.object({}),
          execute: () =>
            withUIResources({ ok: true }, [
              buildAgentUIResource({ uri: "ui://test/card", html: "<p>Card UI</p>" }),
            ]),
        }),
      },
    });

    const srv = await serveAgent({
      agent,
      workspaceDir: ws,
      model: { provider: "faux", modelId: "faux-1" },
      bearerToken: "secret-bearer-123",
    });
    serversToClose.push(srv);

    // 1. /health and /readyz
    const health = await fetch(`${srv.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: "ok",
      id: "test-agent",
      name: "Test Agent",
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
    expect(
      stateJson!.messages.some(
        (m) =>
          m.role === "tool" &&
          Array.isArray(m.ui) &&
          m.ui.some((u) => (u as { uri?: string }).uri === "ui://test/card"),
      ),
    ).toBe(true);
    expect(
      stateJson!.messages.some(
        (m) =>
          m.role === "tool" &&
          Array.isArray(m.ui) &&
          m.ui.some((u) => (u as { uri?: string }).uri === "ui://test/published"),
      ),
    ).toBe(true);
    expect(stateJson!.beats).toHaveLength(2);

    const beat2 = stateJson!.beats[1]!;
    expect(beat2.answerEntryId).toBeTruthy();

    const beatsGet = await fetch(`${srv.url}/api/beats`);
    expect(beatsGet.status).toBe(200);
    const beatsInit = (await beatsGet.json()) as {
      lenses: Array<{ id: string }>;
      sessionLenses: Array<{ id: string }>;
      session: { finishedBeats: number; latestBeatIndex?: number; stale: boolean };
    };
    expect(beatsInit.lenses.map((l) => l.id)).toEqual(["over", "quality", "open"]);
    expect(beatsInit.sessionLenses.map((l) => l.id)).toEqual([
      "intent",
      "decisions",
      "rules",
      "ogis",
      "distill",
    ]);
    expect(beatsInit.session.finishedBeats).toBe(2);
    expect(beatsInit.session.latestBeatIndex).toBe(2);
    expect(beatsInit.session.stale).toBe(false);

    // 4a. Turn-level beat evaluation ("over")
    const beatAsk = await fetch(`${srv.url}/api/beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerEntryId: beat2.answerEntryId, lens: "over" }),
    });
    expect(beatAsk.status).toBe(202);
    const { forkId } = (await beatAsk.json()) as { forkId: number };
    expect(typeof forkId).toBe("number");

    let lensAnswer: string | undefined;
    for (let i = 0; i < 40; i++) {
      const bRes = (await (await fetch(`${srv.url}/api/beats`)).json()) as {
        beats: Array<{ answerEntryId?: string; lens?: { qa: Array<{ answer?: string }> } }>;
      };
      const found = bRes.beats.find((b) => b.answerEntryId === beat2.answerEntryId);
      lensAnswer = found?.lens?.qa?.[0]?.answer;
      if (lensAnswer) break;
      await new Promise((r2) => setTimeout(r2, 25));
    }
    expect(lensAnswer).toBe("Finished: turn completed cleanly.");

    // 4b. Whole-session spec-distill introspection ("decisions")
    const sessionAsk = await fetch(`${srv.url}/api/beats/session/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lens: "decisions" }),
    });
    expect(sessionAsk.status).toBe(202);
    const sessionAskJson = (await sessionAsk.json()) as {
      forkId: number;
      asOfEntryId: string;
      asOfBeatIndex: number;
    };
    expect(typeof sessionAskJson.forkId).toBe("number");
    expect(sessionAskJson.asOfBeatIndex).toBe(2);

    let sessionAnswer: string | undefined;
    for (let i = 0; i < 40; i++) {
      const bRes = (await (await fetch(`${srv.url}/api/beats`)).json()) as {
        session: { qa: Array<{ lens?: string; answer?: string }> };
      };
      sessionAnswer = bRes.session?.qa?.[0]?.answer;
      if (sessionAnswer) break;
      await new Promise((r2) => setTimeout(r2, 25));
    }
    expect(sessionAnswer).toBe('{"id":"D-1","status":"decided"}');

    // 4c. UI resources list, direct view route, and local artifact promotion + path traversal guard
    const uiListRes = await fetch(`${srv.url}/api/ui-resources`);
    expect(uiListRes.status).toBe(200);
    const uiListJson = (await uiListRes.json()) as {
      resources: Array<{ uri: string; viewUrl: string }>;
    };
    expect(uiListJson.resources.some((r) => r.uri === "ui://test/published")).toBe(true);

    const uiViewRes = await fetch(
      `${srv.url}/api/ui-resources/view?uri=${encodeURIComponent("ui://test/published")}`,
    );
    expect(uiViewRes.status).toBe(200);
    expect(uiViewRes.headers.get("content-type")).toContain("text/html");
    expect(await uiViewRes.text()).toContain("<p>Published UI</p>");

    const promoteRes = await fetch(`${srv.url}/api/ui-resources/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ uri: "ui://test/published", publish: false }),
    });
    expect(promoteRes.status).toBe(200);
    const promoteJson = (await promoteRes.json()) as {
      ok: boolean;
      filename: string;
      localUrl: string;
    };
    expect(promoteJson.ok).toBe(true);
    expect(promoteJson.filename).toMatch(/test-published\.html$/);

    const artifactRes = await fetch(`${srv.url}${promoteJson.localUrl}`);
    expect(artifactRes.status).toBe(200);
    expect(await artifactRes.text()).toContain("<p>Published UI</p>");

    const traversalArtifactRes = await fetch(`${srv.url}/api/artifacts/..%2Fsecret.html`);
    expect(traversalArtifactRes.status).toBe(403);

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
    expect(wsJson.commits[0]?.subject).toBe("initial agent");
    expect(wsJson.findings).toContain("Everything works.");

    // 7. /.well-known/agent-card.json & /a2a (protected by bearerToken)
    const cardDenied = await fetch(`${srv.url}/.well-known/agent-card.json`);
    expect(cardDenied.status).toBe(401);

    const cardRes = await fetch(`${srv.url}/.well-known/agent-card.json`, {
      headers: { authorization: "Bearer secret-bearer-123" },
    });
    expect(cardRes.status).toBe(200);
    const card = (await cardRes.json()) as { name: string };
    expect(card.name).toBe("Test Agent");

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

  it("serves jailed /api/workspace/files, /api/workspace/file, git diff/commit/push, readOnlyWorkspace, extraApiHandler, and onUpgrade", async () => {
    const ws = join(rootDir, "ws-edit");
    const bareRemote = join(rootDir, "remote.git");
    const outsideSecret = join(rootDir, "outside-secret.txt");
    await mkdir(join(ws, "src"), { recursive: true });
    await mkdir(join(ws, "node_modules", "pkg"), { recursive: true });
    await writeFile(outsideSecret, "TOP_SECRET");
    await writeFile(join(ws, "README.md"), "# Initial\n");
    await writeFile(join(ws, "src", "index.ts"), "export const x = 1;\n");
    await writeFile(join(ws, "node_modules", "pkg", "index.js"), "ignored");
    await writeFile(join(ws, "big.txt"), "a".repeat(512 * 1024 + 1));

    await execFileAsync("git", ["init", "--bare", bareRemote]);
    await execFileAsync("git", ["init", "-b", "main"], { cwd: ws });
    await execFileAsync("git", ["config", "user.email", "test@thefocus.ai"], { cwd: ws });
    await execFileAsync("git", ["config", "user.name", "TheFocus.AI Test"], { cwd: ws });
    await execFileAsync("git", ["remote", "add", "origin", bareRemote], { cwd: ws });
    await execFileAsync("git", ["add", "README.md", "src/index.ts"], { cwd: ws });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: ws });

    // Create symlink escaping workspace root
    await symlink(outsideSecret, join(ws, "escape-link.txt"));

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([fauxAssistantMessage("ok")]);

    let upgradeSeenPath = "";
    const srv = await serveAgent({
      id: "ws-edit-agent",
      workspaceDir: ws,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
      extraApiHandler: async (_req, res, pathname) => {
        if (pathname === "/api/custom/ping") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ pong: true }));
          return true;
        }
        return false;
      },
      onUpgrade: (req, socket) => {
        upgradeSeenPath = req.url ?? "";
        if (upgradeSeenPath === "/api/custom-ws") {
          socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: test\r\n\r\n");
          socket.end("hello-upgrade");
          return true;
        }
        return false;
      },
    });
    serversToClose.push(srv);
    expect(srv.server).toBe(srv.httpServer);

    // 1. GET /api/workspace/files skips .git and node_modules
    const filesRes = await fetch(`${srv.url}/api/workspace/files`);
    expect(filesRes.status).toBe(200);
    const filesJson = (await filesRes.json()) as {
      configured: boolean;
      files: Array<{ path: string; size: number }>;
    };
    expect(filesJson.configured).toBe(true);
    const paths = filesJson.files.map((f) => f.path);
    expect(paths).toContain("README.md");
    expect(paths).toContain("src/index.ts");
    expect(paths.some((p) => p.startsWith(".git") || p.startsWith("node_modules"))).toBe(false);

    // 2. GET /api/workspace/file reads UTF-8 text and rejects >512KB, missing, traversal, symlink escape
    const readOk = await fetch(`${srv.url}/api/workspace/file?path=src/index.ts`);
    expect(readOk.status).toBe(200);
    expect(await readOk.json()).toEqual({ path: "src/index.ts", content: "export const x = 1;\n" });

    expect((await fetch(`${srv.url}/api/workspace/file?path=big.txt`)).status).toBe(413);
    expect((await fetch(`${srv.url}/api/workspace/file?path=missing.txt`)).status).toBe(404);
    expect((await fetch(`${srv.url}/api/workspace/file?path=../outside-secret.txt`)).status).toBe(403);
    expect((await fetch(`${srv.url}/api/workspace/file?path=escape-link.txt`)).status).toBe(403);

    // 3. PUT /api/workspace/file writes file and rejects traversal, symlink escape, and .git/ writes
    const putOk = await fetch(`${srv.url}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "src/index.ts", content: "export const x = 2;\n" }),
    });
    expect(putOk.status).toBe(200);
    expect(await readFile(join(ws, "src", "index.ts"), "utf8")).toBe("export const x = 2;\n");

    const putTrav = await fetch(`${srv.url}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "../outside-secret.txt", content: "pwned" }),
    });
    expect(putTrav.status).toBe(403);
    expect(await readFile(outsideSecret, "utf8")).toBe("TOP_SECRET");

    const putSym = await fetch(`${srv.url}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: "escape-link.txt", content: "pwned" }),
    });
    expect(putSym.status).toBe(403);
    expect(await readFile(outsideSecret, "utf8")).toBe("TOP_SECRET");

    const putGit = await fetch(`${srv.url}/api/workspace/file`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: ".git/hooks/pre-commit", content: "#!/bin/sh\necho pwn\n" }),
    });
    expect(putGit.status).toBe(403);

    // 4. GET /api/workspace/git/diff + POST /api/workspace/git/commit + POST /api/workspace/git/push
    const diffRes = await fetch(`${srv.url}/api/workspace/git/diff`);
    expect(diffRes.status).toBe(200);
    const diffJson = (await diffRes.json()) as { diff: string };
    expect(diffJson.diff).toContain("-export const x = 1;");
    expect(diffJson.diff).toContain("+export const x = 2;");

    await rm(join(ws, "big.txt"));
    await rm(join(ws, "escape-link.txt"));
    const commitRes = await fetch(`${srv.url}/api/workspace/git/commit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "bump x to 2" }),
    });
    expect(commitRes.status).toBe(200);
    expect((await commitRes.json()) as { ok: boolean; message: string }).toMatchObject({
      ok: true,
      message: "bump x to 2",
    });

    const pushRes = await fetch(`${srv.url}/api/workspace/git/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(pushRes.status).toBe(200);
    expect((await pushRes.json()) as { ok: boolean; branch: string }).toMatchObject({
      ok: true,
      branch: "main",
    });

    // 4b. POST /api/workspace/git/promote refuses main (400 PROMOTE_BLOCKED), skips .env secrets, and pushes feature branch
    const blockedMain = await fetch(`${srv.url}/api/workspace/git/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ branch: "main" }),
    });
    expect(blockedMain.status).toBe(400);
    expect((await blockedMain.json()) as { code?: string }).toMatchObject({
      code: "PROMOTE_BLOCKED",
    });

    await writeFile(join(ws, ".env"), "SECRET_KEY=must-not-stage\n", "utf8");
    await writeFile(join(ws, "src/feature.ts"), "export const promoted = true;\n", "utf8");
    const promoteOk = await fetch(`${srv.url}/api/workspace/git/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ branch: "feat/promoted", message: "feat: promote feature" }),
    });
    expect(promoteOk.status).toBe(200);
    const promoteJson = (await promoteOk.json()) as {
      ok: boolean;
      branch: string;
      skippedFiles?: string[];
    };
    expect(promoteJson.ok).toBe(true);
    expect(promoteJson.branch).toBe("feat/promoted");
    expect(promoteJson.skippedFiles).toContain(".env");
    const remoteBranches = await execFileAsync("git", ["branch", "--list"], { cwd: bareRemote });
    expect(remoteBranches.stdout).toContain("feat/promoted");

    // 5. extraApiHandler
    const customRes = await fetch(`${srv.url}/api/custom/ping`);
    expect(customRes.status).toBe(200);
    expect(await customRes.json()).toEqual({ pong: true });

    // 6. onUpgrade
    const upgradeData = await new Promise<string>((resolveUpgrade, rejectUpgrade) => {
      const req = httpRequest(`${srv.url}/api/custom-ws`, {
        headers: {
          Connection: "Upgrade",
          Upgrade: "test",
        },
      });
      req.on("upgrade", (_res, socket, head) => {
        const chunks: Buffer[] = [head];
        socket.on("data", (d) => chunks.push(Buffer.from(d)));
        socket.on("end", () => resolveUpgrade(Buffer.concat(chunks).toString("utf8")));
      });
      req.on("error", rejectUpgrade);
      req.end();
    });
    expect(upgradeSeenPath).toBe("/api/custom-ws");
    expect(upgradeData).toBe("hello-upgrade");

    // 6b. Default shell manifest includes workbench-layout and terminal; custom:layout disables workbench-layout (ADR 0034)
    const defaultManifest = (await (await fetch(`${srv.url}/shell/manifest.json`)).json()) as {
      entries: Array<{ id: string; disabled?: boolean }>;
    };
    expect(defaultManifest.entries.map((e) => e.id)).toContain("workbench-layout");
    expect(defaultManifest.entries.map((e) => e.id)).toContain("terminal");

    const customLayoutDir = join(rootDir, "custom-layout");
    await mkdir(customLayoutDir, { recursive: true });
    await writeFile(join(customLayoutDir, "layout.js"), 'export default { name: "layout", apply() {} };');

    // 7. readOnlyWorkspace blocks PUT /api/workspace/file and git commit/push
    const roSrv = await serveAgent({
      id: "ro-agent",
      workspaceDir: ws,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
      readOnlyWorkspace: true,
      shell: { customDir: customLayoutDir },
    });
    serversToClose.push(roSrv);

    const roManifest = (await (await fetch(`${roSrv.url}/shell/manifest.json`)).json()) as {
      entries: Array<{ id: string; disabled?: boolean }>;
    };
    expect(roManifest.entries.find((e) => e.id === "workbench-layout")?.disabled).toBe(true);
    expect(roManifest.entries.find((e) => e.id === "custom:layout")).toBeDefined();

    expect(
      (
        await fetch(`${roSrv.url}/api/workspace/file`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: "README.md", content: "blocked" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${roSrv.url}/api/workspace/git/commit`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: "blocked" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${roSrv.url}/api/workspace/git/push`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(403);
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

    const srv = await serveAgent({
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

  it("connects MCP servers and gates skills behind pending approval", async () => {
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

    const srv = await serveAgent({
      id: "mcp-skills-agent",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
    });
    serversToClose.push(srv);

    try {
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

  it("defaults shell components to generic workbench (with terminal, without traces) and serves WS /api/terminal", async () => {
    expect(DEFAULT_SHELL_COMPONENTS).toContain("terminal");
    expect(DEFAULT_SHELL_COMPONENTS).not.toContain("traces");

    const ws = join(rootDir, "term-ws");
    await mkdir(ws, { recursive: true });

    const prevKey = process.env.UMWELTEN_TEST_API_KEY;
    process.env.UMWELTEN_TEST_API_KEY = "sk-must-not-leak";

    try {
      const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
      faux.setResponses([fauxAssistantMessage("ok")]);

      const srv = await serveAgent({
        id: "term-agent",
        workspaceDir: ws,
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux", modelId: "faux-1" },
        sandbox: false,
        terminal: {
          env: {
            HTTPS_PROXY: "http://127.0.0.1:7453",
            NODE_USE_ENV_PROXY: "1",
          },
        },
      });
      serversToClose.push(srv);

      const manifestRes = await fetch(`${srv.url}/shell/manifest.json`);
      expect(manifestRes.status).toBe(200);
      const manifestJson = (await manifestRes.json()) as { entries: Array<{ id: string }> };
      const ids = manifestJson.entries.map((e) => e.id);
      expect(ids).toContain("terminal");
      expect(ids).not.toContain("traces");

      const wsUrl = srv.url.replace(/^http/, "ws") + "/api/terminal";
      const client = new WebSocket(wsUrl);
      const outputChunks: string[] = [];
      let exitCode: number | null | undefined;

      await new Promise<void>((resolveOpen, rejectOpen) => {
        client.once("open", () => resolveOpen());
        client.once("error", rejectOpen);
      });

      client.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8")) as {
          type: string;
          data?: string;
          code?: number | null;
        };
        if (msg.type === "output" && typeof msg.data === "string") {
          outputChunks.push(msg.data);
        } else if (msg.type === "exit") {
          exitCode = msg.code;
        }
      });

      client.send(
        JSON.stringify({
          type: "input",
          data: 'pwd -P && echo "PROXY=$HTTPS_PROXY" && echo "KEY=${UMWELTEN_TEST_API_KEY:-UNSET}" && printf "AGENT_%s\\n" "TERM_OK"\n',
        }),
      );

      for (let i = 0; i < 100; i++) {
        if (outputChunks.join("").includes("AGENT_TERM_OK")) break;
        await new Promise((r) => setTimeout(r, 30));
      }

      const combined = outputChunks.join("");
      expect(combined).toContain("AGENT_TERM_OK");
      expect(combined).toContain(ws);
      expect(combined).toContain("PROXY=http://127.0.0.1:7453");
      expect(combined).toContain("KEY=UNSET");
      expect(combined).not.toContain("sk-must-not-leak");

      const closedPromise = new Promise<void>((resolveClose) => {
        client.once("close", () => resolveClose());
      });
      client.send(JSON.stringify({ type: "input", data: "exit 0\n" }));
      await closedPromise;
      expect(exitCode).toBe(0);

      // Standalone attachTerminalWebSocket handles nested .../api/terminal paths
      const standalone = attachTerminalWebSocket({ cwd: ws });
      const rawSrv = createServer((_req, res) => {
        res.writeHead(404).end();
      });
      rawServers.push(rawSrv);
      rawSrv.on("upgrade", (req, socket, head) => {
        if (!standalone.handleUpgrade(req, socket, head)) {
          socket.destroy();
        }
      });
      await new Promise<void>((r) => rawSrv.listen(0, "127.0.0.1", r));
      const rawPort = (rawSrv.address() as { port: number }).port;
      const nestedClient = new WebSocket(`ws://127.0.0.1:${rawPort}/agents/demo/api/terminal`);
      try {
        await new Promise<void>((resolveOpen, rejectOpen) => {
          nestedClient.once("open", () => resolveOpen());
          nestedClient.once("error", rejectOpen);
        });
        const nestedChunks: string[] = [];
        nestedClient.on("message", (raw) => {
          const frame = JSON.parse(raw.toString("utf8")) as { type: string; data?: string };
          if (frame.type === "output" && frame.data) nestedChunks.push(frame.data);
        });
        nestedClient.send("printf 'NESTED_%s\\n' 'AGENT_OK'\n");
        for (let i = 0; i < 80; i++) {
          if (nestedChunks.join("").includes("NESTED_AGENT_OK")) break;
          await new Promise((r) => setTimeout(r, 25));
        }
        expect(nestedChunks.join("")).toContain("NESTED_AGENT_OK");
        nestedClient.close();
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        standalone.close();
      }
    } finally {
      if (prevKey === undefined) {
        delete process.env.UMWELTEN_TEST_API_KEY;
      } else {
        process.env.UMWELTEN_TEST_API_KEY = prevKey;
      }
    }
  });

  it("exposes /mcp with ask + tools, Bearer auth, excludeTools, and mcpServer: false opt-out", async () => {
    const faux = fauxProvider();
    faux.setResponses([fauxAssistantMessage("mcp-agent-answer")]);

    const srv = await serveAgent({
      id: "mcp-agent",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: faux.provider.name, modelId: faux.models[0]!.id },
      bearerToken: "secret-agent-mcp",
      allowUnauthenticatedLoopback: false,
      mcpServer: {
        excludeTools: ["hidden_tool"],
      },
      tools: {
        ping_tool: tool({
          description: "Echo a value",
          inputSchema: z.object({ value: z.string() }),
          async execute({ value }) {
            return { echoed: value };
          },
        }),
        hidden_tool: tool({
          description: "Should be excluded from /mcp",
          inputSchema: z.object({}),
          async execute() {
            return { hidden: true };
          },
        }),
      },
    });
    serversToClose.push(srv);

    expect(srv.mcpUrl).toBe(`${srv.url}/mcp`);

    const unauthRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(unauthRes.status).toBe(401);

    const unauthCard = await discoverAgentEndpoint(srv.mcpUrl!);
    expect(unauthCard.kind).toBe("mcp");
    expect(unauthCard.auth).toBe("bearer");

    const authCard = await discoverAgentEndpoint(srv.mcpUrl!, {
      bearerToken: "secret-agent-mcp",
    });
    const toolNames = authCard.capabilities
      .filter((c) => c.kind === "mcp-tool")
      .map((c) => c.name);
    expect(toolNames).toContain("ask");
    expect(toolNames).toContain("ping_tool");
    expect(toolNames).not.toContain("hidden_tool");

    const client = new RemoteMcpClient({
      serverUrl: srv.mcpUrl!,
      label: "mcp-agent",
      interactiveAuth: false,
      headers: { authorization: "Bearer secret-agent-mcp" },
    });
    await client.connect();
    try {
      const mcpTools = client.getTools();
      const pingOut = (await mcpTools.ping_tool!.execute({ value: "hi" })) as { data?: string };
      expect(JSON.parse(String(pingOut.data))).toEqual({ echoed: "hi" });
      const askOut = (await mcpTools.ask!.execute({ prompt: "say hi" })) as { data?: string };
      expect(askOut.data).toBe("mcp-agent-answer");
    } finally {
      await client.disconnect();
    }

    const noMcpSrv = await serveAgent({
      id: "no-mcp-agent",
      storage: new MemoryStorage(),
      models: modelsWithFaux(fauxProvider()),
      model: { provider: faux.provider.name, modelId: faux.models[0]!.id },
      mcpServer: false,
    });
    serversToClose.push(noMcpSrv);
    expect(noMcpSrv.mcpUrl).toBeUndefined();
    const res404 = await fetch(`${noMcpSrv.url}/mcp`, { method: "POST" });
    expect(res404.status).toBe(404);
  });

  it("allows creating and running multiple independent chat threads concurrently", async () => {
    let releaseThread1!: () => void;
    const thread1Gate = new Promise<void>((resolve) => {
      releaseThread1 = resolve;
    });
    let thread1Started!: () => void;
    const thread1StartedPromise = new Promise<void>((resolve) => {
      thread1Started = resolve;
    });

    const respond = async (context: unknown) => {
      const serialized = JSON.stringify(context);
      if (serialized.includes("THREAD_1_PROMPT")) {
        thread1Started();
        await thread1Gate;
        return fauxAssistantMessage("Thread 1 delayed reply");
      }
      return fauxAssistantMessage("Thread 2 immediate reply");
    };

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([respond, respond]);

    const srv = await serveAgent({
      id: "concurrent-threads-agent",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
    });
    serversToClose.push(srv);

    const initialState = (await (await fetch(`${srv.url}/api/state`)).json()) as {
      conversationId: number;
    };
    const t1 = initialState.conversationId;

    // 1. Start Thread 1 (blocks on thread1Gate)
    const chat1 = await fetch(`${srv.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "THREAD_1_PROMPT", conversationId: t1 }),
    });
    expect(chat1.status).toBe(202);
    await thread1StartedPromise;

    const t1BusyState = (await (
      await fetch(`${srv.url}/api/state?conversationId=${t1}`)
    ).json()) as {
      busy: boolean;
      conversations: Array<{ id: number; busy?: boolean }>;
    };
    expect(t1BusyState.busy).toBe(true);

    // 2. While Thread 1 is still busy, create Thread 2 and run it independently
    const newRes = await fetch(`${srv.url}/api/chat/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(newRes.status).toBe(200);
    const { conversationId: t2 } = (await newRes.json()) as { conversationId: number };
    expect(t2).not.toBe(t1);

    const t2IdleState = (await (
      await fetch(`${srv.url}/api/state?conversationId=${t2}`)
    ).json()) as {
      busy: boolean;
      conversations: Array<{ id: number; busy?: boolean }>;
    };
    expect(t2IdleState.busy).toBe(false);
    expect(t2IdleState.conversations.find((c) => c.id === t1)?.busy).toBe(true);
    expect(t2IdleState.conversations.find((c) => c.id === t2)?.busy).toBe(false);

    const chat2 = await fetch(`${srv.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "THREAD_2_PROMPT", conversationId: t2 }),
    });
    expect(chat2.status).toBe(202);

    // Wait for Thread 2 to complete WHILE Thread 1 is still blocked
    let t2Final:
      | { busy: boolean; messages: Array<{ role: string; text?: string }> }
      | undefined;
    for (let i = 0; i < 80; i++) {
      const s = (await (
        await fetch(`${srv.url}/api/state?conversationId=${t2}`)
      ).json()) as {
        busy: boolean;
        messages: Array<{ role: string; text?: string }>;
      };
      if (!s.busy && s.messages.some((m) => m.text?.includes("Thread 2 immediate reply"))) {
        t2Final = s;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(t2Final).toBeDefined();
    expect(t2Final!.busy).toBe(false);
    expect(t2Final!.messages.some((m) => m.text?.includes("Thread 1"))).toBe(false);

    // Thread 1 must still be busy until released
    const t1StillBusy = (await (
      await fetch(`${srv.url}/api/state?conversationId=${t1}`)
    ).json()) as { busy: boolean };
    expect(t1StillBusy.busy).toBe(true);

    // 3. Release Thread 1 and verify it finishes cleanly with isolated transcript
    releaseThread1();
    let t1Final:
      | { busy: boolean; messages: Array<{ role: string; text?: string }> }
      | undefined;
    for (let i = 0; i < 80; i++) {
      const s = (await (
        await fetch(`${srv.url}/api/state?conversationId=${t1}`)
      ).json()) as {
        busy: boolean;
        messages: Array<{ role: string; text?: string }>;
      };
      if (!s.busy && s.messages.some((m) => m.text?.includes("Thread 1 delayed reply"))) {
        t1Final = s;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(t1Final).toBeDefined();
    expect(t1Final!.busy).toBe(false);
    expect(t1Final!.messages.some((m) => m.text?.includes("Thread 2"))).toBe(false);
  });

  it("allocates publicPort, redirects / to /shell/ when unbound, and proxies / when a custom server binds publicPort", async () => {
    const dir = await mkdtemp(join(tmpdir(), "umwelten-public-port-"));
    const localCleanups: Array<() => Promise<void>> = [
      () => rm(dir, { recursive: true, force: true }),
    ];
    try {
      const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
      const models = createModels();
      models.setProvider(faux.provider);

      const srv = await serveAgent({
        id: "public-port-agent",
        workspaceDir: dir,
        models,
        model: { provider: "faux", modelId: "faux-1" },
        publicPort: "auto",
        sandbox: false,
        terminal: false,
      });
      localCleanups.push(() => srv.close());

      expect(typeof srv.publicPort).toBe("number");
      expect(srv.publicPort!).toBeGreaterThan(0);

      // 1. Nothing bound to publicPort -> GET / redirects to /shell/
      const unboundRoot = await fetch(`${srv.url}/`, { redirect: "manual" });
      expect(unboundRoot.status).toBe(302);
      expect(unboundRoot.headers.get("location")).toBe("/shell/");

      // 2. Bind any custom HTTP server to 127.0.0.1:${srv.publicPort}
      const { createServer } = await import("node:http");
      const customApp = createServer((req, res) => {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end(`custom-public-app:${req.method}:${req.url}`);
      });
      await new Promise<void>((resolveListen) =>
        customApp.listen(srv.publicPort!, "127.0.0.1", () => resolveListen()),
      );
      let customClosed = false;
      const closeCustom = async () => {
        if (customClosed) return;
        customClosed = true;
        await new Promise<void>((resolveClose) => customApp.close(() => resolveClose()));
      };
      localCleanups.push(closeCustom);

      // 3. `/` and custom paths proxy transparently while `/shell/*` and `/health` stay intact
      const boundRoot = await fetch(`${srv.url}/`);
      expect(boundRoot.status).toBe(200);
      expect(await boundRoot.text()).toBe("custom-public-app:GET:/");

      const boundSub = await fetch(`${srv.url}/hello?from=test`);
      expect(boundSub.status).toBe(200);
      expect(await boundSub.text()).toBe("custom-public-app:GET:/hello?from=test");

      const shellManifest = await fetch(`${srv.url}/shell/manifest.json`);
      expect(shellManifest.status).toBe(200);

      const health = await fetch(`${srv.url}/health`);
      expect(health.status).toBe(200);

      // 4. Stop custom server -> `/` falls back cleanly to `/shell/`
      await closeCustom();
      const fallbackRoot = await fetch(`${srv.url}/`, { redirect: "manual" });
      expect(fallbackRoot.status).toBe(302);
      expect(fallbackRoot.headers.get("location")).toBe("/shell/");
    } finally {
      for (const fn of localCleanups.reverse()) {
        await fn().catch(() => undefined);
      }
    }
  });

  it("creates, resumes, and rehydrates dedicated external threads via threadKey and /api/feedback", async () => {
    const dir = join(rootDir, "threaded-feedback-agent");
    const storeDir = join(dir, "store");
    const wsDir = join(dir, "workspace");
    await mkdir(storeDir, { recursive: true });
    await mkdir(wsDir, { recursive: true });

    const faux = fauxProvider({ models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage("Investigated issue #42 and prepared branch."),
      fauxAssistantMessage("Addressed PR review comment on issue #42."),
      fauxAssistantMessage("Logged user widget feedback."),
      fauxAssistantMessage("Resumed issue #42 after restart."),
    ]);
    const models = modelsWithFaux(faux);

    const srv1 = await serveAgent({
      id: "threaded-agent",
      workDir: storeDir,
      workspaceDir: wsDir,
      models,
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
      terminal: false,
    });

    const firstAsk = await fetch(`${srv1.url}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Fix login redirect loop on mobile",
        threadKey: "github:The-Focus-AI/widget#42",
        threadTitle: "GH #42 · Fix login redirect",
        source: "github",
        externalUrl: "https://github.com/The-Focus-AI/widget/issues/42",
        author: "wschenk",
      }),
    });
    expect(firstAsk.status).toBe(200);
    const firstJson = (await firstAsk.json()) as {
      text: string;
      conversationId: number;
      createdThread: boolean;
      threadKey: string;
      title: string;
    };
    expect(firstJson.createdThread).toBe(true);
    expect(firstJson.conversationId).toBeGreaterThan(1);
    expect(firstJson.threadKey).toBe("github:The-Focus-AI/widget#42");
    expect(firstJson.title).toBe("GH #42 · Fix login redirect");

    const followUpAsk = await fetch(`${srv1.url}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Also cover Safari cookie handling",
        threadKey: "github:The-Focus-AI/widget#42",
        source: "github",
      }),
    });
    expect(followUpAsk.status).toBe(200);
    const followUpJson = (await followUpAsk.json()) as {
      conversationId: number;
      createdThread: boolean;
    };
    expect(followUpJson.createdThread).toBe(false);
    expect(followUpJson.conversationId).toBe(firstJson.conversationId);

    const fbPost = await fetch(`${srv1.url}/api/feedback`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Button contrast is too low in dark mode",
        threadKey: "feedback:ui-contrast-1",
        title: "Feedback · Dark mode contrast",
        source: "feedback",
        author: "sam@thefocus.ai",
        async: false,
      }),
    });
    expect(fbPost.status).toBe(200);
    const fbJson = (await fbPost.json()) as {
      conversationId: number;
      createdThread: boolean;
      threadKey: string;
    };
    expect(fbJson.createdThread).toBe(true);
    expect(fbJson.conversationId).not.toBe(firstJson.conversationId);

    const fbList = (await (await fetch(`${srv1.url}/api/feedback`)).json()) as {
      threads: Array<{ threadKey?: string; conversationId: number }>;
    };
    expect(fbList.threads.map((t) => t.threadKey)).toContain("github:The-Focus-AI/widget#42");
    expect(fbList.threads.map((t) => t.threadKey)).toContain("feedback:ui-contrast-1");

    // Restart server against the same durable storeDir and confirm threads & metadata survive
    await srv1.close();

    const srv2 = await serveAgent({
      id: "threaded-agent",
      workDir: storeDir,
      workspaceDir: wsDir,
      models,
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
      terminal: false,
    });
    serversToClose.push(srv2);

    const stateAfterRestart = (await (
      await fetch(`${srv2.url}/api/state?conversationId=${firstJson.conversationId}`)
    ).json()) as {
      conversations: Array<{
        id: number;
        title: string;
        threadKey?: string;
        source?: string;
        externalUrl?: string;
      }>;
      messages: Array<{ role: string; text: string }>;
    };
    const rehydrated = stateAfterRestart.conversations.find((c) => c.id === firstJson.conversationId);
    expect(rehydrated).toBeDefined();
    expect(rehydrated?.title).toBe("GH #42 · Fix login redirect");
    expect(rehydrated?.source).toBe("github");
    expect(rehydrated?.externalUrl).toBe("https://github.com/The-Focus-AI/widget/issues/42");
    expect(stateAfterRestart.messages.filter((m) => m.role === "user")).toHaveLength(2);

    const postRestartAsk = await fetch(`${srv2.url}/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Final check after restart",
        threadKey: "github:The-Focus-AI/widget#42",
      }),
    });
    expect(postRestartAsk.status).toBe(200);
    const postRestartJson = (await postRestartAsk.json()) as {
      conversationId: number;
      createdThread: boolean;
    };
    expect(postRestartJson.createdThread).toBe(false);
    expect(postRestartJson.conversationId).toBe(firstJson.conversationId);
  });

  it("exposes thinking traces in /api/state, streams SSE via /api/chat/stream, and serves /api/clf-beats/*", async () => {
    expect(DEFAULT_SHELL_COMPONENTS).toContain("classifier-beats");
    expect(DEFAULT_SHELL_COMPONENTS).not.toContain("beats");

    const faux = fauxProvider({
      provider: "faux-stream",
      models: [{ id: "m1" }],
      tokensPerSecond: 1000,
      tokenSize: { min: 10, max: 20 },
    });
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking("Checking invariants step by step."),
        fauxText("Verified and ready."),
      ]),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);

    const srv = await serveAgent({
      id: "stream-clf-agent",
      storage: new MemoryStorage(),
      models,
      model: { provider: "faux-stream", modelId: "m1" },
      port: 0,
      sandbox: false,
    });
    serversToClose.push(srv);

    const streamAbort = new AbortController();
    const streamRes = await fetch(`${srv.url}/api/chat/stream`, {
      signal: streamAbort.signal,
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get("content-type")).toContain("text/event-stream");

    const reader = streamRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const readUntil = async (needle: string, timeoutMs = 4000) => {
      const deadline = Date.now() + timeoutMs;
      while (!sseBuffer.includes(needle)) {
        if (Date.now() > deadline) {
          throw new Error(`Timed out waiting for "${needle}" in SSE:\n${sseBuffer}`);
        }
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: boolean; value?: Uint8Array }>((resolve) =>
            setTimeout(() => resolve({ done: false }), 100),
          ),
        ]);
        if (chunk.value) sseBuffer += decoder.decode(chunk.value, { stream: true });
        if (chunk.done) break;
      }
    };

    try {
      await readUntil("event: ready");
      const chatRes = await fetch(`${srv.url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Check invariants please" }),
      });
      expect(chatRes.status).toBe(202);

      await readUntil("event: run_end");
      expect(sseBuffer).toContain("event: thinking");
      expect(sseBuffer).toContain("event: delta");
      expect(sseBuffer).toContain("Checking invariants step by step.");
      expect(sseBuffer).toContain("Verified and ready.");
    } finally {
      streamAbort.abort();
    }

    const stRes = await fetch(`${srv.url}/api/state`);
    expect(stRes.status).toBe(200);
    const st = (await stRes.json()) as {
      messages: Array<{ role: string; text: string; thinking?: string }>;
    };
    const asst = st.messages.find((m) => m.role === "assistant");
    expect(asst?.thinking).toBe("Checking invariants step by step.");
    expect(asst?.text).toBe("Verified and ready.");

    const cfgRes = await fetch(`${srv.url}/api/clf-beats/config`);
    expect(cfgRes.status).toBe(200);

    const clfRes = await fetch(`${srv.url}/api/clf-beats/classify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    expect(clfRes.status).toBe(200);
    const clf = (await clfRes.json()) as {
      classifiedCount: number;
      beats: Array<{ classification?: { turnStatus: string; quality: string } }>;
    };
    expect(clf.classifiedCount).toBe(1);
    expect(clf.beats[0]?.classification?.turnStatus).toBe("finished");
    expect(clf.beats[0]?.classification?.quality).toBe("satisfied");

    const liveRes = await fetch(`${srv.url}/api/clf-beats/live`);
    expect(liveRes.status).toBe(200);

    // Provisional title on POST /api/chat/new defaults to titleSource="auto" and can be refined,
    // while PATCH /api/threads/:id pins titleSource="user".
    const newThreadRes = await fetch(`${srv.url}/api/chat/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "raw prompt provisional" }),
    });
    expect(newThreadRes.status).toBe(200);
    const { conversationId: newConvId } = (await newThreadRes.json()) as {
      conversationId: number;
    };
    const refineRes = await srv.setThreadTitle(newConvId, "Refined Auto Title", {
      source: "auto",
    });
    expect(refineRes.updated).toBe(true);
    expect(refineRes.title).toBe("Refined Auto Title");

    const pinRes = await fetch(`${srv.url}/api/threads/${newConvId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Pinned By User" }),
    });
    expect(pinRes.status).toBe(200);
    const blockedRes = await srv.setThreadTitle(newConvId, "Should Not Replace", {
      source: "auto",
    });
    expect(blockedRes.updated).toBe(false);
    expect(blockedRes.title).toBe("Pinned By User");

    // POST /api/chat/abort cancels cleanly and returns 200.
    const abortRes = await fetch(`${srv.url}/api/chat/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: newConvId }),
    });
    expect(abortRes.status).toBe(200);
    expect(await abortRes.json()).toMatchObject({
      ok: true,
      conversationId: newConvId,
      aborted: true,
    });
  });

  it("passes shell.layout, panels, theme, brand, title, and zeroFlash directly through serveAgent()", async () => {
    const faux = fauxProvider({
      provider: "faux-shell-pass",
      models: [{ id: "m1" }],
    });
    const models = createModels();
    models.setProvider(faux.provider);

    const srv = await serveAgent({
      id: "shell-passthrough-agent",
      storage: new MemoryStorage(),
      models,
      model: { provider: "faux-shell-pass", modelId: "m1" },
      port: 0,
      sandbox: false,
      shell: {
        layout: "workbench-layout",
        panels: ["chat", "workspace"],
        theme: "habitats-light",
        brand: "TheFocus.AI",
        title: "Direct Shell",
        zeroFlash: true,
      },
    });
    serversToClose.push(srv);

    const htmlRes = await fetch(`${srv.url}/shell/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("<title>Direct Shell — TheFocus.AI</title>");
    expect(html).toContain('id="umw-zero-flash"');

    const manifest = (await (
      await fetch(`${srv.url}/shell/manifest.json`)
    ).json()) as { entries: Array<{ id: string }> };
    expect(manifest.entries.map((e) => e.id)).toEqual(["workbench-layout", "chat", "workspace"]);

    const themeJson = (await (await fetch(`${srv.url}/shell/theme.json`)).json()) as {
      theme: { id: string; mode: string };
    };
    expect(themeJson.theme.id).toBe("habitats-light");
    expect(themeJson.theme.mode).toBe("light");
  });
});
