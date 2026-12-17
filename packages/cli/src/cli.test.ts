import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAgentManifest, serveAgent, type RunningAgentServer } from "@umwelten/agent";
import { agentCommand, initAgentWorkspace, program } from "./cli.js";

describe("@umwelten/cli", () => {
  let rootDir: string;
  const servers: RunningAgentServer[] = [];

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-cli-"));
  });

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {});
    }
    await rm(rootDir, { recursive: true, force: true });
  });

  it("registers sessions and agent commands without removed mycel or supplier commands", () => {
    const names = program.commands.map((c) => c.name());
    expect(names).toContain("sessions");
    expect(names).toContain("agent");
    expect(names).not.toContain("habitat");
    expect(names).not.toContain("mycel");
    expect(names).not.toContain("supplier");

    const up = agentCommand.commands.find((c) => c.name() === "up");
    expect(up).toBeDefined();
    const optionFlags = up!.options.map((o) => o.long);
    expect(optionFlags).toEqual(expect.arrayContaining(["--dir", "--port", "--model"]));
  });

  it("loads agent.json via loadAgentManifest and serves /health and /shell/", async () => {
    await mkdir(join(rootDir, "agent"), { recursive: true });
    await writeFile(join(rootDir, "agent", "INSTRUCTIONS.md"), "CLI test agent.");
    await writeFile(
      join(rootDir, "agent.json"),
      JSON.stringify({
        id: "cli-test-agent",
        name: "CLI Test Agent",
        instructions: "agent/INSTRUCTIONS.md",
      }),
    );

    const manifest = await loadAgentManifest(rootDir);
    const server = await serveAgent({
      workspaceDir: manifest.rootDir,
      manifest,
      port: 0,
      sandbox: false,
    });
    servers.push(server);

    const health = await fetch(`${server.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", id: "cli-test-agent" });

    const shell = await fetch(`${server.url}/shell/`);
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain('<script type="module" src="./shell.js"></script>');
  });

  it("initializes a minimal 2-file DurableAgent workspace with git v0 tag and zero agent.json", async () => {
    const projectDir = join(rootDir, "my-app");
    const initCmd = agentCommand.commands.find((c) => c.name() === "init");
    expect(initCmd).toBeDefined();

    const res = await initAgentWorkspace({
      dir: projectDir,
      model: "mycel:deepseek/deepseek-v4.1-flash",
    });

    expect(res.id).toBe("my-app");
    expect(res.gitInitialized).toBe(true);
    expect(res.taggedV0).toBe(true);

    const entries = (await readdir(projectDir)).sort();
    expect(entries).toEqual([".git", ".gitignore", "package.json"]);

    const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.agent).toContain("${UMWELTEN_DIR:-");
    expect(pkg.scripts?.agent).not.toContain('--dir "/');
    expect(pkg.scripts?.agent).toContain('packages/cli/src/entry.ts agent up --dir "$PWD"');
    expect(pkg.scripts?.agent).toContain('--model "mycel:deepseek/deepseek-v4.1-flash"');

    const tags = execFileSync("git", ["-C", projectDir, "tag"], {
      encoding: "utf8",
    }).trim();
    expect(tags.split("\n")).toContain("v0");

    const server = await serveAgent({
      workspaceDir: projectDir,
      id: res.id,
      port: 0,
      sandbox: false,
    });
    servers.push(server);

    const health = await fetch(`${server.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", id: "my-app" });
  });
});
