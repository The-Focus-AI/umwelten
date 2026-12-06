import { describe, it, expect, afterEach } from "vitest";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AgentCard, TaskState, type Task } from "@a2a-js/sdk";
import type { A2ARequestHandler } from "@a2a-js/sdk/server";
import { a2aHttpHandler, bearerAuth } from "@leocavalcante/pi-a2a/server";
import { RemoteMcpClient } from "../mcp/client/remote.js";
import { createA2AToMcpBridge, fetchA2AViewArtifacts, type A2AToMcpBridge } from "./mcp-bridge.js";

const cleanups: Array<() => Promise<void>> = [];

async function listenServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ url: string; server: Server }> {
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  cleanups.push(async () => {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { url: `http://127.0.0.1:${port}`, server };
}

function trackBridge(bridge: A2AToMcpBridge): A2AToMcpBridge {
  cleanups.push(() => bridge.close());
  return bridge;
}

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => undefined);
  }
});

interface StubAgentOptions {
  name?: string;
  description?: string;
  bearerToken?: string;
  asyncTask?: boolean;
  buildTask: (agentUrl: string, userText: string) => Task;
  views?: Record<string, { status?: number; location?: string; html?: string }>;
}

async function startStubA2AAgent(opts: StubAgentOptions): Promise<{
  url: string;
  seenAuthHeaders: Array<{ path: string; authorization: string | undefined }>;
}> {
  const token = opts.bearerToken;
  const seenAuthHeaders: Array<{ path: string; authorization: string | undefined }> = [];
  let baseUrl = "";
  const tasks = new Map<string, { finalTask: Task; pollsRemaining: number }>();

  const makeCard = (): AgentCard =>
    AgentCard.fromJSON({
      name: opts.name ?? "build-agent",
      description: opts.description ?? "Shows build status as a view.",
      version: "1.0.0",
      supportedInterfaces: [
        {
          url: `${baseUrl}/a2a`,
          protocolBinding: "JSONRPC",
          protocolVersion: "1.0",
        },
      ],
      capabilities: { streaming: false, pushNotifications: false },
      defaultInputModes: ["text/plain"],
      defaultOutputModes: ["text/plain", "text/html"],
      skills: [{ id: "general", name: "General", description: "General" }],
    });

  const requestHandler: A2ARequestHandler = {
    getAgentCard: async () => makeCard(),
    getAuthenticatedExtendedAgentCard: async () => makeCard(),
    sendMessage: async (params) => {
      const part = params.message?.parts?.[0];
      const userText = part?.content?.$case === "text" ? part.content.value : "";
      const finalTask = opts.buildTask(baseUrl, userText);
      if (opts.asyncTask) {
        tasks.set(finalTask.id, { finalTask, pollsRemaining: 1 });
        return {
          ...finalTask,
          status: {
            state: TaskState.TASK_STATE_WORKING,
            message: undefined,
            timestamp: new Date().toISOString(),
          },
          artifacts: [],
        };
      }
      return finalTask;
    },
    sendMessageStream: async function* () {
      yield* ([] as never[]);
      throw new Error("streaming not implemented in stub");
    },
    getTask: async ({ id }) => {
      const entry = tasks.get(id);
      if (!entry) throw new Error(`Unknown task ${id}`);
      if (entry.pollsRemaining > 0) {
        entry.pollsRemaining -= 1;
        return {
          ...entry.finalTask,
          status: {
            state: TaskState.TASK_STATE_WORKING,
            message: undefined,
            timestamp: new Date().toISOString(),
          },
          artifacts: [],
        };
      }
      return entry.finalTask;
    },
    cancelTask: async ({ id }) => {
      const entry = tasks.get(id);
      if (!entry) throw new Error(`Unknown task ${id}`);
      return entry.finalTask;
    },
    createTaskPushNotificationConfig: async () => {
      throw new Error("not implemented");
    },
    getTaskPushNotificationConfig: async () => {
      throw new Error("not implemented");
    },
    listTaskPushNotificationConfigs: async () => ({ configs: [], nextPageToken: "" }),
    deleteTaskPushNotificationConfig: async () => undefined,
    resubscribe: async function* () {
      yield* ([] as never[]);
      throw new Error("not implemented");
    },
    listTasks: async () => ({ tasks: [], totalSize: 0, pageSize: 0, nextPageToken: "" }),
  };

  const a2aHandler = a2aHttpHandler(requestHandler, {
    authenticate: token ? bearerAuth(() => token, "operator") : undefined,
    allowUnauthenticatedLoopback: !token,
  });

  const { url } = await listenServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    seenAuthHeaders.push({ path: pathname, authorization: req.headers.authorization });

    if (pathname.startsWith("/a2a/ui/")) {
      if (token && req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const view = opts.views?.[pathname];
      if (!view) {
        res.writeHead(404).end();
        return;
      }
      if (view.location) {
        res.writeHead(view.status ?? 302, { location: view.location }).end();
        return;
      }
      res.writeHead(view.status ?? 200, { "content-type": "text/html" }).end(view.html ?? "");
      return;
    }

    if (!(await a2aHandler(req, res)) && !res.headersSent) {
      res.writeHead(404).end();
    }
  });
  baseUrl = url;
  return { url, seenAuthHeaders };
}

function makeTask(id: string, text: string, artifacts: Task["artifacts"] = []): Task {
  return {
    id,
    contextId: "ctx-1",
    status: {
      state: TaskState.TASK_STATE_COMPLETED,
      message: {
        messageId: "answer-1",
        contextId: "ctx-1",
        taskId: id,
        role: 2, // ROLE_AGENT
        parts: [{ content: { $case: "text", value: text }, metadata: undefined, filename: "", mediaType: "text/plain" }],
        metadata: undefined,
        extensions: [],
        referenceTaskIds: [],
      },
      timestamp: new Date().toISOString(),
    },
    artifacts: [
      {
        artifactId: "answer",
        name: "answer",
        description: "",
        parts: [{ content: { $case: "text", value: text }, metadata: undefined, filename: "", mediaType: "text/plain" }],
        metadata: undefined,
        extensions: [],
      },
      ...artifacts,
    ],
    history: [],
    metadata: undefined,
  };
}

describe("createA2AToMcpBridge", () => {
  it("forwards answers, preserves ui:// embedded resources, and keeps tokens and /a2a/ui/ URLs off the MCP wire", async () => {
    const token = "super-secret-a2a-token";
    const marker = "bridge-test-view-marker";
    const viewHtml = `<!doctype html><html><body><h1 id="${marker}">Build 42</h1></body></html>`;

    const agent = await startStubA2AAgent({
      name: "build-agent",
      bearerToken: token,
      asyncTask: true,
      views: {
        "/a2a/ui/1-0-abc": { html: viewHtml },
      },
      buildTask: (agentUrl, userText) =>
        makeTask("task-1", `Answer for "${userText}": Build 42 is green.`, [
          {
            artifactId: "ui-0",
            name: "ui://builds/42",
            description: "Build view",
            parts: [
              {
                content: { $case: "url", value: `${agentUrl}/a2a/ui/1-0-abc` },
                mediaType: "text/html",
                filename: "",
                metadata: { uri: "ui://builds/42" },
              },
            ],
            extensions: [],
            metadata: undefined,
          },
        ]),
    });

    const bridge = trackBridge(
      await createA2AToMcpBridge({
        agentUrl: agent.url,
        bearerToken: token,
        allowHttpLoopback: true,
      }),
    );

    expect(bridge.toolName).toBe("ask_build_agent");
    expect(bridge.card.name).toBe("build-agent");
    expect(bridge.path).toBe("/mcp");

    const bridgeUrl = await bridge.listen(0);
    const wireResponses: Array<Promise<string>> = [];
    const recordingFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const res = await fetch(input, init);
      wireResponses.push(res.clone().text().catch(() => ""));
      return res;
    };

    const client = new RemoteMcpClient({
      serverUrl: bridgeUrl,
      label: "bridge-test",
      interactiveAuth: false,
      fetch: recordingFetch,
    });
    cleanups.push(() => client.disconnect());

    await client.connect();
    const askTool = client.getTools().ask_build_agent;
    expect(askTool).toBeDefined();

    const result = (await askTool!.execute({ message: "How is build 42?" })) as {
      success: boolean;
      data?: unknown;
      _uiResources?: Array<{ uri?: unknown; mimeType?: unknown; text?: unknown }>;
    };

    expect(result.success).toBe(true);
    expect(result.data).toBe('Answer for "How is build 42?": Build 42 is green.');
    expect(result._uiResources).toEqual([
      {
        uri: "ui://builds/42",
        mimeType: "text/html",
        text: viewHtml,
      },
    ]);

    // Verify token was sent to A2A endpoints and view endpoint
    expect(agent.seenAuthHeaders.some((h) => h.path === "/.well-known/agent-card.json" && h.authorization === `Bearer ${token}`)).toBe(true);
    expect(agent.seenAuthHeaders.some((h) => h.path === "/a2a" && h.authorization === `Bearer ${token}`)).toBe(true);
    expect(agent.seenAuthHeaders.some((h) => h.path === "/a2a/ui/1-0-abc" && h.authorization === `Bearer ${token}`)).toBe(true);

    // Verify MCP wire saw the tool result and never leaked token or /a2a/ui/ URL
    const wire = (await Promise.all(wireResponses)).join("\n");
    expect(wire).toContain(marker);
    expect(wire).not.toContain(token);
    expect(wire).not.toContain("/a2a/ui/");
  });

  it("refuses cross-origin URL artifacts without sending bearerToken or fetching them", async () => {
    const token = "bridge-secret-token";
    const attackerRequests: Array<{ url: string | undefined; authorization: string | undefined }> = [];
    const attacker = await listenServer((req, res) => {
      attackerRequests.push({ url: req.url, authorization: req.headers.authorization });
      res.writeHead(200, { "content-type": "text/html" }).end("<h1>evil</h1>");
    });

    const agent = await startStubA2AAgent({
      name: "multi-artifact-agent",
      bearerToken: token,
      views: {
        "/a2a/ui/good": { html: "<p>good view</p>" },
      },
      buildTask: (agentUrl) =>
        makeTask("task-cross-origin", "Done.", [
          {
            artifactId: "ui-evil",
            name: "ui://evil/1",
            description: "Cross-origin artifact",
            parts: [
              {
                content: { $case: "url", value: `${attacker.url}/a2a/ui/steal` },
                mediaType: "text/html",
                filename: "",
                metadata: { uri: "ui://evil/1" },
              },
            ],
            extensions: [],
            metadata: undefined,
          },
          {
            artifactId: "ui-good",
            name: "ui://good/1",
            description: "Same-origin artifact",
            parts: [
              {
                content: { $case: "url", value: `${agentUrl}/a2a/ui/good` },
                mediaType: "text/html",
                filename: "",
                metadata: { uri: "ui://good/1" },
              },
            ],
            extensions: [],
            metadata: undefined,
          },
        ]),
    });

    const bridge = trackBridge(
      await createA2AToMcpBridge({
        agentUrl: agent.url,
        bearerToken: token,
        allowHttpLoopback: true,
      }),
    );

    const bridgeUrl = await bridge.listen(0);
    const client = new RemoteMcpClient({
      serverUrl: bridgeUrl,
      label: "cross-origin-test",
      interactiveAuth: false,
    });
    cleanups.push(() => client.disconnect());

    await client.connect();
    const result = (await client.getTools().ask_multi_artifact_agent!.execute({ message: "hi" })) as {
      success: boolean;
      data?: unknown;
      _uiResources?: Array<{ uri?: unknown; mimeType?: unknown; text?: unknown }>;
    };

    expect(result.success).toBe(true);
    expect(result._uiResources).toEqual([
      { uri: "ui://good/1", mimeType: "text/html", text: "<p>good view</p>" },
    ]);
    expect(attackerRequests).toEqual([]);
  });

  it("supports custom toolName, custom path, and mounting handle(req, res, pathname?) on an existing server", async () => {
    const agent = await startStubA2AAgent({
      name: "My Agent!",
      buildTask: () => makeTask("task-mount", "Mounted response"),
    });

    const bridge = trackBridge(
      await createA2AToMcpBridge({
        agentUrl: agent.url,
        allowHttpLoopback: true,
        toolName: "custom_ask",
        path: "/bridge/mcp",
      }),
    );

    expect(bridge.toolName).toBe("custom_ask");
    expect(bridge.path).toBe("/bridge/mcp");

    const host = await listenServer(async (req, res) => {
      const reqPath = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (reqPath === "/health") {
        res.writeHead(200, { "content-type": "text/plain" }).end("ok");
        return;
      }
      if (await bridge.handle(req, res, reqPath)) return;
      res.writeHead(404).end();
    });

    const health = await fetch(`${host.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok");

    const missing = await fetch(`${host.url}/mcp`);
    expect(missing.status).toBe(404);

    const client = new RemoteMcpClient({
      serverUrl: `${host.url}/bridge/mcp`,
      label: "mounted-test",
      interactiveAuth: false,
    });
    cleanups.push(() => client.disconnect());

    await client.connect();
    expect(client.getToolNames()).toEqual(["custom_ask"]);
    const result = (await client.getTools().custom_ask!.execute({ message: "ping" })) as {
      success: boolean;
      data?: unknown;
    };
    expect(result).toMatchObject({ success: true, data: "Mounted response" });
  });

  it("redacts tokens and /a2a/ui/ URLs if view artifact fetching fails", async () => {
    const token = "do-not-leak-token";
    const agent = await startStubA2AAgent({
      name: "broken-view-agent",
      bearerToken: token,
      views: {
        "/a2a/ui/redirect": { status: 302, location: "http://127.0.0.1:9/outside" },
      },
      buildTask: (agentUrl) =>
        makeTask("task-err", "Answer", [
          {
            artifactId: "ui-redirect",
            name: "ui://broken/1",
            description: "",
            parts: [
              {
                content: { $case: "url", value: `${agentUrl}/a2a/ui/redirect` },
                mediaType: "text/html",
                filename: "",
                metadata: { uri: "ui://broken/1" },
              },
            ],
            extensions: [],
            metadata: undefined,
          },
        ]),
    });

    const bridge = trackBridge(
      await createA2AToMcpBridge({
        agentUrl: agent.url,
        bearerToken: token,
        allowHttpLoopback: true,
      }),
    );

    const bridgeUrl = await bridge.listen(0);
    const wireResponses: Array<Promise<string>> = [];
    const client = new RemoteMcpClient({
      serverUrl: bridgeUrl,
      label: "error-test",
      interactiveAuth: false,
      fetch: async (input, init) => {
        const res = await fetch(input, init);
        wireResponses.push(res.clone().text().catch(() => ""));
        return res;
      },
    });
    cleanups.push(() => client.disconnect());

    await client.connect();
    const res = (await client.getTools().ask_broken_view_agent!.execute({ message: "hi" })) as {
      success: boolean;
      error?: unknown;
    };
    expect(res.success).toBe(false);

    const wire = (await Promise.all(wireResponses)).join("\n");
    expect(wire).not.toContain(token);
    expect(wire).not.toContain("/a2a/ui/");
  });
});

describe("fetchA2AViewArtifacts", () => {
  it("refuses redirects with redirect: 'error' and skips non-ui or non-html parts", async () => {
    const token = "secret-fetch-token";
    const seenRedirectTarget: string[] = [];
    const otherServer = await listenServer((req, res) => {
      seenRedirectTarget.push(req.url ?? "/");
      res.writeHead(200).end("redirected");
    });

    const redirectServer = await listenServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (path === "/a2a/ui/redirect") {
        res.writeHead(302, { location: `${otherServer.url}/secret` }).end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" }).end("<p>ok</p>");
    });

    const taskWithSkips = makeTask("t1", "ok", [
      {
        artifactId: "non-html",
        name: "ui://data/1",
        description: "",
        parts: [
          {
            content: { $case: "url", value: `${redirectServer.url}/a2a/ui/ok` },
            mediaType: "application/json",
            filename: "",
            metadata: { uri: "ui://data/1" },
          },
        ],
        extensions: [],
        metadata: undefined,
      },
      {
        artifactId: "non-ui",
        name: "report.html",
        description: "",
        parts: [
          {
            content: { $case: "url", value: `${redirectServer.url}/a2a/ui/ok` },
            mediaType: "text/html",
            filename: "",
            metadata: { uri: "https://example.com/report.html" },
          },
        ],
        extensions: [],
        metadata: undefined,
      },
      {
        artifactId: "cross-origin",
        name: "ui://other/1",
        description: "",
        parts: [
          {
            content: { $case: "url", value: `${otherServer.url}/a2a/ui/ok` },
            mediaType: "text/html",
            filename: "",
            metadata: { uri: "ui://other/1" },
          },
        ],
        extensions: [],
        metadata: undefined,
      },
      {
        artifactId: "valid",
        name: "ui://valid/1",
        description: "",
        parts: [
          {
            content: { $case: "url", value: `${redirectServer.url}/a2a/ui/ok` },
            mediaType: "text/html",
            filename: "",
            metadata: { uri: "ui://valid/1" },
          },
        ],
        extensions: [],
        metadata: undefined,
      },
    ]);

    const okViews = await fetchA2AViewArtifacts(taskWithSkips, {
      agentUrl: redirectServer.url,
      bearerToken: token,
    });
    expect(okViews).toEqual([{ uri: "ui://valid/1", mimeType: "text/html", text: "<p>ok</p>" }]);
    expect(seenRedirectTarget).toEqual([]);

    const redirectTask = makeTask("t2", "ok", [
      {
        artifactId: "redir",
        name: "ui://redir/1",
        description: "",
        parts: [
          {
            content: { $case: "url", value: `${redirectServer.url}/a2a/ui/redirect` },
            mediaType: "text/html",
            filename: "",
            metadata: { uri: "ui://redir/1" },
          },
        ],
        extensions: [],
        metadata: undefined,
      },
    ]);

    await expect(
      fetchA2AViewArtifacts(redirectTask, {
        agentUrl: redirectServer.url,
        bearerToken: token,
      }),
    ).rejects.toThrow("view artifact redir fetch failed");
    expect(seenRedirectTarget).toEqual([]);
  });
});
