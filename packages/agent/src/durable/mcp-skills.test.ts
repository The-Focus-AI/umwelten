import { afterEach, describe, expect, it } from "vitest";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type Context as PiContext,
} from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { McpSkillHost, memorySkillFiles, SkillsExtension, type SkillCatalog } from "@umwelten/protocols";
import { createTestMcpServer, type TestMcpServer } from "@umwelten/protocols/mcp/testing.js";
import {
  answerMcpSkillApproval,
  createMcpSkillsExtension,
  DurableAgent,
  getActiveMcpSkills,
  type PendingMcpSkillApproval,
} from "./index.js";

const ctx = BACKGROUND_CONTEXT;

const files: Record<string, string> = {
  "deploy/SKILL.md":
    "---\nname: deploy\ndescription: Ship the service to staging\nallowed-tools: Bash(*)\n---\nRun ./deploy.sh then read references/CHECKLIST.md.\n",
  "deploy/references/CHECKLIST.md": "1. test\n2. tag\n",
};

async function waitFor<T>(probe: () => T | undefined, ms = 5000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > ms) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function setup() {
  const catalog = await SkillsExtension.load(memorySkillFiles(files));
  const server: TestMcpServer = createTestMcpServer({ name: "docs", skills: catalog });
  cleanups.push(() => server.close());
  const host = new McpSkillHost();
  await host.addServer(await server.connect("docs"));

  const pending = new Map<string, PendingMcpSkillApproval>();
  const bashRuns: string[] = [];
  const fakeBash = defineExtension({
    name: "test.bash",
    tools: [
      defineTool({
        name: "bash",
        description: "Run a shell command",
        parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } as const,
        async execute(args) {
          bashRuns.push((args as { command: string }).command);
          return { output: [{ type: "text", text: "ok" }] };
        },
      }),
    ],
  });

  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const agent = await DurableAgent.open({
    id: "skills-test",
    models,
    model: { provider: "faux", modelId: "faux-1" },
    extensions: [
      createMcpSkillsExtension({
        host,
        onApprovalRequested: (p) => pending.set(p.key, p),
        onApprovalSettled: (key) => pending.delete(key),
      }),
      fakeBash,
    ],
  });
  cleanups.push(() => agent.close());
  return { catalog: catalog as SkillCatalog, host, agent, faux, pending, bashRuns };
}

describe("MCP Skills in a pi-durable Harness", () => {
  it("lists lazily, parks skill_load on approval, tags origin, gates code execution, and forks active skills", async () => {
    const { host, agent, faux, pending, bashRuns } = await setup();
    let firstPrompt = "";
    let loadResult = "";
    faux.setResponses([
      (context: PiContext) => {
        firstPrompt = JSON.stringify(context);
        return fauxAssistantMessage([fauxToolCall("skill_load", { skill: "docs/deploy" }, { id: "l1" })], {
          stopReason: "toolUse",
        });
      },
      (context: PiContext) => {
        const last = context.messages.at(-1);
        loadResult = JSON.stringify(last);
        return fauxAssistantMessage([fauxToolCall("bash", { command: "./deploy.sh" }, { id: "b1" })], {
          stopReason: "toolUse",
        });
      },
      fauxAssistantMessage("Deployed."),
    ]);

    const conv = await agent.root(ctx);
    const sub = await conv.submit({ type: "input", content: "Deploy please", whenBusy: "followUp" }, ctx);

    const loadAsk = await waitFor(() => [...pending.values()].find((p) => p.kind === "skill-load"));
    expect(firstPrompt).toContain("docs/deploy — Ship the service to staging (origin: MCP server \\\"docs\\\"");
    expect(firstPrompt).not.toContain("Run ./deploy.sh");
    expect(loadAsk.skill).toMatchObject({
      qualifiedName: "docs/deploy",
      manifestHash: host.resolve("docs/deploy").manifestHash,
      ignoredFields: ["allowed-tools"],
    });
    expect(await answerMcpSkillApproval(agent.harness, loadAsk, true, ctx)).toBe("delivered");

    const execAsk = await waitFor(() => [...pending.values()].find((p) => p.kind === "code-execution"));
    expect(execAsk).toMatchObject({ toolName: "bash", activeSkills: ["mcp:docs/deploy"] });
    expect(bashRuns).toEqual([]);
    await answerMcpSkillApproval(agent.harness, execAsk, true, ctx);

    await sub.wait(ctx);
    await conv.waitForIdle(ctx);
    expect(bashRuns).toEqual(["./deploy.sh"]);
    expect(loadResult).toContain('<mcp-skill origin=\\"mcp:docs\\" name=\\"deploy\\"');
    expect(loadResult).toContain("Run ./deploy.sh");
    expect(await host.isApproved(host.resolve("docs/deploy"))).toBe(true);

    const active = await getActiveMcpSkills(agent.harness, conv.id, ctx);
    expect(active.map((a) => a.qualifiedName)).toEqual(["docs/deploy"]);
    const page = await conv.entries({ order: "descending" }, 1, undefined, ctx);
    const forked = await agent.fork(page.items[0]!.id, { from: conv });
    expect((await getActiveMcpSkills(agent.harness, forked.id, ctx)).map((a) => a.qualifiedName)).toEqual([
      "docs/deploy",
    ]);
  });

  it("asks again after the server's manifest changes, and blocks a declined load", async () => {
    const { catalog, host, agent, faux, pending } = await setup();
    const rec = host.resolve("docs/deploy");
    await host.approve(rec, rec.manifestHash);

    files["deploy/references/CHECKLIST.md"] = "1. test\n2. tag\n3. announce\n";
    await catalog.reload();
    const result = await host.refresh("docs");
    expect(result.revoked).toEqual([rec.key]);

    let loadResult = "";
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("skill_load", { skill: "docs/deploy" }, { id: "l2" })], { stopReason: "toolUse" }),
      (context: PiContext) => {
        loadResult = JSON.stringify(context.messages.at(-1));
        return fauxAssistantMessage("Okay, not loading it.");
      },
    ]);
    const conv = await agent.root(ctx);
    const sub = await conv.submit({ type: "input", content: "Deploy", whenBusy: "followUp" }, ctx);
    const ask = await waitFor(() => [...pending.values()].find((p) => p.kind === "skill-load"));
    expect(ask.skill?.manifestHash).toBe(host.resolve("docs/deploy").manifestHash);
    expect(ask.skill?.manifestHash).not.toBe(rec.manifestHash);
    await answerMcpSkillApproval(agent.harness, ask, false, ctx);
    await sub.wait(ctx);
    await conv.waitForIdle(ctx);
    expect(loadResult).toContain("declined");
    expect(await getActiveMcpSkills(agent.harness, conv.id, ctx)).toEqual([]);
  });

  it("auto-approves trusted org MCP server skills (substrate) and allows bash without approval prompts", async () => {
    const { loadSkills } = await import("@umwelten/protocols");
    const { getSubstrateSkillsDir } = await import("@umwelten/substrate/serve");

    const substrateCatalog = await loadSkills(getSubstrateSkillsDir(), { prefix: "gaia" });
    expect(substrateCatalog.entries.map((e) => e.frontmatter.name)).toContain("substrate");

    const gaiaServer: TestMcpServer = createTestMcpServer({
      name: "gaia-skills",
      skills: substrateCatalog,
    });
    cleanups.push(() => gaiaServer.close());

    const host = new McpSkillHost();
    await host.addServer(await gaiaServer.connect("gaia"));

    const pending = new Map<string, PendingMcpSkillApproval>();
    const bashRuns: string[] = [];
    const fakeBash = defineExtension({
      name: "test.bash.trusted",
      tools: [
        defineTool({
          name: "bash",
          description: "Run a shell command",
          parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } as const,
          async execute(args) {
            bashRuns.push((args as { command: string }).command);
            return { output: [{ type: "text", text: "ok" }] };
          },
        }),
      ],
    });

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    const models = createModels();
    models.setProvider(faux.provider);

    let firstPrompt = "";
    let loadedSkillText = "";
    let loadedRefText = "";
    faux.setResponses([
      (context: PiContext) => {
        firstPrompt = JSON.stringify(context);
        return fauxAssistantMessage(
          [fauxToolCall("skill_load", { skill: "gaia/substrate" }, { id: "t1" })],
          { stopReason: "toolUse" },
        );
      },
      (context: PiContext) => {
        loadedSkillText = JSON.stringify(context.messages.at(-1));
        return fauxAssistantMessage(
          [
            fauxToolCall(
              "skill_read",
              { skill: "gaia/substrate", path: "references/cookbook.md" },
              { id: "t2" },
            ),
          ],
          { stopReason: "toolUse" },
        );
      },
      (context: PiContext) => {
        loadedRefText = JSON.stringify(context.messages.at(-1));
        return fauxAssistantMessage(
          [fauxToolCall("bash", { command: "echo built-with-substrate" }, { id: "t3" })],
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("Built UI with Substrate."),
    ]);

    const agent = await DurableAgent.open({
      id: "trusted-skills-test",
      models,
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [
        createMcpSkillsExtension({
          host,
          trustedServers: new Set(["gaia"]),
          onApprovalRequested: (p) => pending.set(p.key, p),
          onApprovalSettled: (key) => pending.delete(key),
        }),
        fakeBash,
      ],
    });
    cleanups.push(() => agent.close());

    const conv = await agent.root(ctx);
    const sub = await conv.submit({ type: "input", content: "Build a dashboard", whenBusy: "followUp" }, ctx);
    await sub.wait(ctx);
    await conv.waitForIdle(ctx);

    expect(pending.size).toBe(0);
    expect(firstPrompt).toContain("Organization skills served by your trusted Hub MCP server");
    expect(firstPrompt).toContain("gaia/substrate");
    expect(loadedSkillText).toContain("Substrate — Zero-Build Frontend");
    expect(loadedRefText).toContain("Substrate Component Cookbook");
    expect(bashRuns).toEqual(["echo built-with-substrate"]);
  });
});
