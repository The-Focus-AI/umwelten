import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import {
  buildAgentUIResource,
  serveAgent,
  withUIResources,
  type RunningAgentServer,
} from "@umwelten/agent";
import { tool } from "@umwelten/pi";
import { RemoteMcpClient, discoverAgentEndpoint } from "@umwelten/protocols";
import { z } from "zod";

interface CliOpts {
  smoke: boolean;
  port: number;
  token?: string;
  model?: string;
}

function parseArgs(): CliOpts {
  const argv = process.argv.slice(2);
  let smoke = false;
  let port = 7465;
  let token: string | undefined;
  let model: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--smoke") smoke = true;
    else if (a === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (a === "--token" && argv[i + 1]) token = argv[++i];
    else if (a === "--model" && argv[i + 1]) model = argv[++i];
  }
  return { smoke, port, token, model };
}

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function recordResult(results: boolean[], ok: boolean, name: string, detail: string): void {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

async function seedSkillWorkspace(wsDir: string): Promise<void> {
  await mkdir(join(wsDir, "skills", "demo-skill"), { recursive: true });
  await writeFile(
    join(wsDir, "agent.json"),
    JSON.stringify({
      id: "lab35-mcp",
      name: "Lab 35 Local MCP Agent",
      skills: "skills",
      instructions: "Expose tools and skills over /mcp.",
    }),
    "utf8",
  );
  await writeFile(
    join(wsDir, "skills", "demo-skill", "SKILL.md"),
    [
      "---",
      "name: demo-skill",
      "description: Sample workspace skill exposed over /mcp",
      "---",
      "",
      "# Demo Skill",
      "Use lookup_item to inspect catalog items.",
    ].join("\n"),
    "utf8",
  );
}

function buildDemoTools() {
  return {
    lookup_item: tool({
      description: "Look up a catalog item and return an interactive card.",
      inputSchema: z.object({ sku: z.string().min(1) }),
      async execute({ sku }) {
        return withUIResources(
          { sku, status: "in_stock", qty: 12 },
          [
            buildAgentUIResource({
              uri: `ui://lab35/item/${encodeURIComponent(sku)}`,
              html: `<div data-sku="${sku}"><strong>${sku}</strong>: 12 in stock</div>`,
            }),
          ],
        );
      },
    }),
    internal_admin: tool({
      description: "Internal-only tool excluded from /mcp.",
      inputSchema: z.object({}),
      async execute() {
        return { admin: true };
      },
    }),
  };
}

async function runSmoke(): Promise<number> {
  const root = await mkdtemp(join(tmpdir(), "umw-lab35-smoke-"));
  const wsDir = join(root, "workspace");
  await seedSkillWorkspace(wsDir);

  const bearerToken = "lab35-secret-token";
  const results: boolean[] = [];
  let srv: RunningAgentServer | undefined;
  let noMcpSrv: RunningAgentServer | undefined;
  let client: RemoteMcpClient | undefined;

  try {
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([fauxAssistantMessage("Durable ask reply from lab35.")]);

    srv = await serveAgent({
      workspaceDir: wsDir,
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      bearerToken,
      allowUnauthenticatedLoopback: false,
      sandbox: false,
      mcpServer: {
        excludeTools: ["internal_admin"],
      },
      tools: buildDemoTools(),
    });

    // 1. mcp-bearer-auth
    const unauthRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    const unauthCard = await discoverAgentEndpoint(srv.mcpUrl!);
    const checkAuth =
      unauthRes.status === 401 &&
      unauthCard.kind === "mcp" &&
      unauthCard.auth === "bearer";
    recordResult(
      results,
      checkAuth,
      "mcp-bearer-auth",
      `unauth=${unauthRes.status}, kind=${unauthCard.kind}, auth=${String(unauthCard.auth)}`,
    );

    // 2. mcp-discovery-and-exclude
    const authCard = await discoverAgentEndpoint(srv.mcpUrl!, { bearerToken });
    const toolNames = authCard.capabilities
      .filter((c) => c.kind === "mcp-tool")
      .map((c) => c.name);
    const checkDiscovery =
      toolNames.includes("ask") &&
      toolNames.includes("lookup_item") &&
      !toolNames.includes("internal_admin");
    recordResult(
      results,
      checkDiscovery,
      "mcp-discovery-and-exclude",
      `tools=${toolNames.join(",")}`,
    );

    // 3 & 4. RemoteMcpClient calls lookup_item (ui://), ask, and lists workspace skills
    client = new RemoteMcpClient({
      serverUrl: srv.mcpUrl!,
      label: "lab35",
      interactiveAuth: false,
      headers: { authorization: `Bearer ${bearerToken}` },
    });
    await client.connect();

    const mcpTools = client.getTools();
    const lookupOut = (await mcpTools.lookup_item!.execute({ sku: "WIDGET-42" })) as {
      data?: string;
      _uiResources?: Array<{ uri: string }>;
    };
    const parsedLookup = JSON.parse(String(lookupOut.data)) as { sku?: string; qty?: number };
    const hasUi =
      Array.isArray(lookupOut._uiResources) &&
      lookupOut._uiResources.some((r) => r.uri === "ui://lab35/item/WIDGET-42");

    const askOut = (await mcpTools.ask!.execute({ prompt: "hello" })) as { data?: string };
    const checkToolsAndUi =
      parsedLookup.sku === "WIDGET-42" &&
      parsedLookup.qty === 12 &&
      hasUi &&
      askOut.data === "Durable ask reply from lab35.";
    recordResult(
      results,
      checkToolsAndUi,
      "mcp-tools-and-ui-resource",
      `sku=${String(parsedLookup.sku)}, ui=${String(hasUi)}, ask=${String(askOut.data)}`,
    );

    const listedSkills = client.skills.supported
      ? (await client.skills.list()).skills
      : [];
    const skillNames = listedSkills.map((s) => s.frontmatter.name);
    const checkSkills = client.skills.supported && skillNames.includes("demo-skill");
    recordResult(
      results,
      checkSkills,
      "mcp-skills-exposed",
      `supported=${String(client.skills.supported)}, skills=${skillNames.join(",")}`,
    );

    // 5. mcp-opt-out
    const noMcpFaux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    noMcpSrv = await serveAgent({
      id: "lab35-no-mcp",
      storage: new MemoryStorage(),
      models: modelsWithFaux(noMcpFaux),
      model: { provider: "faux", modelId: "faux-1" },
      mcpServer: false,
    });
    const res404 = await fetch(`${noMcpSrv.url}/mcp`, { method: "POST" });
    const checkOptOut = noMcpSrv.mcpUrl === undefined && res404.status === 404;
    recordResult(
      results,
      checkOptOut,
      "mcp-opt-out",
      `mcpUrl=${String(noMcpSrv.mcpUrl)}, POST /mcp=${res404.status}`,
    );
  } finally {
    await client?.disconnect().catch(() => {});
    await noMcpSrv?.close().catch(() => {});
    await srv?.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }

  return results.every(Boolean) ? 0 : 1;
}

async function runInteractive(opts: CliOpts): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "umw-lab35-live-"));
  const wsDir = join(root, "workspace");
  await seedSkillWorkspace(wsDir);

  const srv = await serveAgent({
    workspaceDir: wsDir,
    port: opts.port,
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.token
      ? { bearerToken: opts.token, allowUnauthenticatedLoopback: false }
      : {}),
    sandbox: false,
    mcpServer: {
      excludeTools: ["internal_admin"],
    },
    tools: buildDemoTools(),
  });

  console.log(`Lab 35 Local MCP Server listening at ${srv.mcpUrl}`);
  console.log(
    `Model: ${
      srv.model
        ? `${srv.model.provider}:${srv.model.modelId}`
        : "none (start local-model-labs-m4-max, start Ollama, or set UMWELTEN_MODEL / MYCEL_API_KEY)"
    }`,
  );
  console.log(`Workbench UI: ${srv.url}/shell/`);
  if (opts.token) {
    console.log(`Authorization: Bearer ${opts.token}`);
  }

  await new Promise<void>((resolveStop) => {
    const stop = async () => {
      await srv.close();
      await rm(root, { recursive: true, force: true }).catch(() => {});
      resolveStop();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
  });
}

const opts = parseArgs();
if (opts.smoke) {
  runSmoke()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
} else {
  runInteractive(opts).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
