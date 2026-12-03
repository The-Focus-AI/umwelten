import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listShellComponents, resolveShellRequest } from "./serve-shell.js";

describe("serve-shell builtInComponents & componentsDir", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), "umwelten-serve-shell-"));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it("includes builtInComponents in manifest.json and serves allowed built-in modules", async () => {
    const opts = {
      builtInComponents: [
        "chat",
        "beats",
        { id: "fleet-connections", config: { endpoint: "/api/fleet" } },
      ],
    };

    const entries = await listShellComponents(opts);
    expect(entries).toEqual([
      { id: "chat", url: "./components/chat.js" },
      { id: "beats", url: "./components/beats.js" },
      {
        id: "fleet-connections",
        url: "./components/fleet-connections.js",
        config: { endpoint: "/api/fleet" },
      },
    ]);

    const manifestRes = await resolveShellRequest("/shell/manifest.json", opts);
    expect(manifestRes?.status).toBe(200);
    const manifest = JSON.parse(String(manifestRes?.body));
    expect(manifest.entries).toHaveLength(3);

    const chatRes = await resolveShellRequest("/shell/components/chat.js", opts);
    expect(chatRes?.status).toBe(200);
    expect(String(chatRes?.body)).toContain('name: "chat"');

    // Built-in component NOT in allowlist returns 404
    const tracesRes = await resolveShellRequest("/shell/components/traces.js", opts);
    expect(tracesRes?.status).toBe(404);

    // Solo page serves cleanly for built-in component id
    const soloRes = await resolveShellRequest("/shell/solo/chat/", opts);
    expect(soloRes?.status).toBe(200);
    expect(String(soloRes?.body)).toContain('"chat"');
  });

  it("serves host componentsDir alongside builtInComponents and customComponentsDir", async () => {
    const hostDir = join(tmpDir, "host-components");
    const customDir = join(tmpDir, "custom-components");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(hostDir, { recursive: true });
    await mkdir(customDir, { recursive: true });
    await writeFile(join(hostDir, "custom-host.js"), 'export default { name: "custom-host", apply() {} };');
    await writeFile(join(customDir, "widget.js"), 'export default { name: "widget", apply() {} };');

    const opts = {
      entries: [{ id: "custom-host", url: "./components/custom-host.js" }],
      builtInComponents: ["workspace"],
      componentsDir: hostDir,
      customComponentsDir: customDir,
    };

    const entries = await listShellComponents(opts);
    expect(entries.map((e) => e.id)).toEqual(["custom-host", "workspace", "custom:widget"]);

    const hostMod = await resolveShellRequest("/shell/components/custom-host.js", opts);
    expect(hostMod?.status).toBe(200);
    expect(String(hostMod?.body)).toContain("custom-host");

    const builtInMod = await resolveShellRequest("/shell/components/workspace.js", opts);
    expect(builtInMod?.status).toBe(200);
    expect(String(builtInMod?.body)).toContain('name: "workspace"');

    const customMod = await resolveShellRequest("/shell/custom/widget.js", opts);
    expect(customMod?.status).toBe(200);
    expect(String(customMod?.body)).toContain("widget");
  });
});
