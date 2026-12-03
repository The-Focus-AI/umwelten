import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHabitatManifest, serveHabitat, type RunningHabitatServer } from "@umwelten/habitat";
import { habitatCommand, program } from "./cli.js";

describe("@umwelten/cli", () => {
  let rootDir: string;
  const servers: RunningHabitatServer[] = [];

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-cli-"));
  });

  afterEach(async () => {
    while (servers.length > 0) {
      await servers.pop()!.close().catch(() => {});
    }
    await rm(rootDir, { recursive: true, force: true });
  });

  it("registers sessions and habitat commands without removed mycel or supplier commands", () => {
    const names = program.commands.map((c) => c.name());
    expect(names).toContain("sessions");
    expect(names).toContain("habitat");
    expect(names).not.toContain("mycel");
    expect(names).not.toContain("supplier");

    const up = habitatCommand.commands.find((c) => c.name() === "up");
    expect(up).toBeDefined();
    const optionFlags = up!.options.map((o) => o.long);
    expect(optionFlags).toEqual(expect.arrayContaining(["--dir", "--port", "--model"]));
  });

  it("loads habitat.json via loadHabitatManifest and serves /health and /shell/", async () => {
    await mkdir(join(rootDir, "habitat"), { recursive: true });
    await writeFile(join(rootDir, "habitat", "INSTRUCTIONS.md"), "CLI test habitat.");
    await writeFile(
      join(rootDir, "habitat.json"),
      JSON.stringify({
        id: "cli-test-hab",
        name: "CLI Test Habitat",
        instructions: "habitat/INSTRUCTIONS.md",
      }),
    );

    const manifest = await loadHabitatManifest(rootDir);
    const server = await serveHabitat({
      workspaceDir: manifest.rootDir,
      manifest,
      port: 0,
      sandbox: false,
    });
    servers.push(server);

    const health = await fetch(`${server.url}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", id: "cli-test-hab" });

    const shell = await fetch(`${server.url}/shell/`);
    expect(shell.status).toBe(200);
    expect(await shell.text()).toContain('<script type="module" src="./shell.js"></script>');
  });
});
