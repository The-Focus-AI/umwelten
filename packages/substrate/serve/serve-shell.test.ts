import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  SHELL_PANEL_CONTRACT,
  createShellHandler,
  listShellComponents,
  resolveShellRequest,
} from "./serve-shell.js";

const execFileAsync = promisify(execFile);
const substrateDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

  it("serves workbench-layout.js, workspace.js, terminal.js, and theme.css over createShellHandler with valid ESM syntax", async () => {
    const handler = createShellHandler({
      builtInComponents: ["workbench-layout", "chat", "workspace", "terminal"],
    });
    const srv: Server = createServer(async (req, res) => {
      if (!(await handler(req, res))) {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    try {
      const port = (srv.address() as { port: number }).port;
      const base = `http://127.0.0.1:${port}`;

      const manifestRes = await fetch(`${base}/shell/manifest.json`);
      expect(manifestRes.status).toBe(200);
      const manifest = (await manifestRes.json()) as { entries: Array<{ id: string }> };
      expect(manifest.entries.map((e) => e.id)).toEqual([
        "workbench-layout",
        "chat",
        "workspace",
        "terminal",
      ]);

      for (const [id, marker] of [
        ["workbench-layout", 'serviceKey("shell:workbench")'],
        ["workspace", "/api/workspace/files"],
        ["terminal", "../api/terminal"],
      ] as const) {
        const res = await fetch(`${base}/shell/components/${id}.js`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("application/javascript");
        const body = await res.text();
        expect(body).toContain(marker);

        // Verify valid ESM syntax with Node's --check
        await execFileAsync(process.execPath, [
          "--check",
          join(substrateDir, "shell", "components", `${id}.js`),
        ]);
      }

      const cssRes = await fetch(`${base}/shell/theme.css`);
      expect(cssRes.status).toBe(200);
      const css = await cssRes.text();
      expect(css).toContain("[hidden] { display: none !important; }");
      expect(css).toContain(".umw-workbench");
      expect(css).toContain(".umw-editor");
      expect(css).toContain(".umw-term");

      const xtermJsRes = await fetch(`${base}/shell/vendor/xterm.js`);
      expect(xtermJsRes.status).toBe(200);
      expect(xtermJsRes.headers.get("content-type")).toContain("application/javascript");
      await execFileAsync(process.execPath, [
        "--check",
        join(substrateDir, "shell", "vendor", "xterm.js"),
      ]);

      const xtermCssRes = await fetch(`${base}/shell/vendor/xterm.css`);
      expect(xtermCssRes.status).toBe(200);
      expect(xtermCssRes.headers.get("content-type")).toContain("text/css");
      expect(await xtermCssRes.text()).toContain(".xterm");

      const xtermLicRes = await fetch(`${base}/shell/vendor/LICENSE-xterm.txt`);
      expect(xtermLicRes.status).toBe(200);
      expect(xtermLicRes.headers.get("content-type")).toContain("text/plain");

      const badVendorTraversal = await resolveShellRequest("/shell/vendor/../theme.css");
      expect(badVendorTraversal?.status).toBe(404);
      const badVendorEncodedTraversal = await fetch(`${base}/shell/vendor/..%2Ftheme.css`);
      expect(badVendorEncodedTraversal.status).toBe(404);
      const badVendorExt = await fetch(`${base}/shell/vendor/xterm.json`);
      expect(badVendorExt.status).toBe(404);

      const themeJsonRes = await fetch(`${base}/shell/theme.json`);
      expect(themeJsonRes.status).toBe(200);
      const themeJson = (await themeJsonRes.json()) as {
        custom: boolean;
        theme: { id: string };
        presets: string[];
        densities: string[];
      };
      expect(themeJson.custom).toBe(false);
      expect(themeJson.theme.id).toBe("habitats-light");
      expect(themeJson.presets).toContain("thefocus-dark-amber");
      expect(themeJson.densities).toEqual(["compact", "comfortable", "spacious"]);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it("compiles host designMd into /shell/theme.css and exposes ./theme.json", async () => {
    const designMdPath = join(tmpDir, "design.md");
    await writeFile(
      designMdPath,
      `# Client Brand\n\n- Square corners everywhere.\n\n\`\`\`css\n:root {\n  --ink: #0E1014;\n  --cream: #F3F1EA;\n  --amber: #F2B33D;\n  --slate: #1A1E26;\n}\n\`\`\`\n`,
    );
    const opts = {
      builtInComponents: ["kpi-strip", "theme-switcher"],
      designMd: designMdPath,
    };
    const cssRes = await resolveShellRequest("/shell/theme.css", opts);
    expect(cssRes?.status).toBe(200);
    const css = String(cssRes?.body);
    expect(css).toContain("HOST THEME / DESIGN.MD");
    expect(css).toContain("--bg: #0E1014;");
    expect(css).toContain("--action: #F2B33D;");
    expect(css).toContain("--r-md: 0px;");

    const jsonRes = await resolveShellRequest("/shell/theme.json", opts);
    expect(jsonRes?.status).toBe(200);
    const json = JSON.parse(String(jsonRes?.body)) as {
      custom: boolean;
      theme: { mode: string; colors: { action: string } };
    };
    expect(json.custom).toBe(true);
    expect(json.theme.mode).toBe("dark");
    expect(json.theme.colors.action).toBe("#F2B33D");
  });

  it("serves /shell/llms.txt as text/markdown with active layout and panel contract", async () => {
    const customDir = join(tmpDir, "custom-components");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(customDir, { recursive: true });
    await writeFile(join(customDir, "notes.js"), "export default { name: 'custom:notes', apply() {} };");

    const res = await resolveShellRequest("/shell/llms.txt", {
      builtInComponents: ["workbench-layout", "chat"],
      customComponentsDir: customDir,
      theme: "thefocus-dark-amber",
    });

    expect(res?.status).toBe(200);
    expect(res?.contentType).toContain("text/markdown");
    const body = String(res?.body);
    expect(body).toContain("workbench-layout");
    expect(body).toContain("custom:notes");
    expect(body).toContain(SHELL_PANEL_CONTRACT);
  });

  it("supports separate layout + panels, custom:layout override, and zero-flash HTML branding", async () => {
    const customDir = join(tmpDir, "custom-layout-dir");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(customDir, { recursive: true });

    const opts = {
      layout: "workbench-layout",
      panels: ["chat", "workspace"],
      brand: "TheFocus.AI",
      title: "Fisher",
      faviconHref: "/favicon.svg",
      bodyClass: "habitat-main-shell",
      activeClass: "umw-home-active",
      zeroFlash: { styleId: "habitat-zero-flash" },
    };

    const entries = await listShellComponents(opts);
    expect(entries.map((e) => e.id)).toEqual(["workbench-layout", "chat", "workspace"]);

    // Changing panels keeps layout first and servable
    const lessPanels = await listShellComponents({ ...opts, panels: ["chat"] });
    expect(lessPanels.map((e) => e.id)).toEqual(["workbench-layout", "chat"]);
    const wbMod = await resolveShellRequest("/shell/components/workbench-layout.js", opts);
    expect(wbMod?.status).toBe(200);

    // custom:layout automatically overrides host layout without transformEntries hacks
    await writeFile(join(customDir, "layout.js"), "export default { name: 'custom:layout', apply() {} };");
    const overridden = await listShellComponents({ ...opts, customComponentsDir: customDir });
    expect(overridden[0]?.id).toBe("custom:layout");
    expect(overridden.find((e) => e.id === "workbench-layout")?.disabled).toBe(true);

    // Main HTML includes brand, title, favicon, bodyClass, activeClass, and zero-flash style/script
    const htmlRes = await resolveShellRequest("/shell/", opts);
    expect(htmlRes?.status).toBe(200);
    const html = String(htmlRes?.body);
    expect(html).toContain("<title>Fisher — TheFocus.AI</title>");
    expect(html).toContain('<span class="org">TheFocus.AI</span>');
    expect(html).toContain('<span class="current" id="host-name">Fisher</span>');
    expect(html).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg">');
    expect(html).toContain('<body class="habitat-main-shell">');
    expect(html).toContain('id="habitat-zero-flash"');
    expect(html).toContain("body.habitat-main-shell:not(.umw-home-active) > main#region");
  });
});
