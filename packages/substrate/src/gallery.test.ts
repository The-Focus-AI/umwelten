import { describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateShellComponentSource } from "./contract.js";
import { GALLERY_CATALOG, startSubstrateGallery } from "../serve/gallery.js";

const packageRoot = resolve(fileURLToPath(import.meta.url), "..", "..");
const componentsDir = join(packageRoot, "shell", "components");

describe("Substrate components & gallery", () => {
  it("all built-in shell components pass static authoring contract validation", async () => {
    const files = (await readdir(componentsDir)).filter((f) => f.endsWith(".js"));
    expect(files.length).toBeGreaterThanOrEqual(25);

    for (const file of files) {
      const id = file.replace(/\.js$/, "");
      const src = await readFile(join(componentsDir, file), "utf8");
      const res = validateShellComponentSource(id, src);
      expect(res.errors, `${file} errors`).toEqual([]);
      expect(res.ok, `${file} validation ok`).toBe(true);
    }
  });

  it("serves gallery catalog, solo previews, custom theme overrides, ui.js, and demos", async () => {
    const srv = await startSubstrateGallery({
      port: 0,
      host: "127.0.0.1",
      substrateRoot: packageRoot,
      transpile: async (source) => source,
    });

    try {
      const idx = await fetch(`${srv.url}/`);
      expect(idx.status).toBe(200);
      expect(await idx.text()).toContain("Substrate Gallery");

      const catRes = await fetch(`${srv.url}/api/catalog`);
      expect(catRes.status).toBe(200);
      const cat = (await catRes.json()) as {
        items: typeof GALLERY_CATALOG;
        validations: Record<string, { ok: boolean }>;
      };
      expect(cat.items.length).toBe(GALLERY_CATALOG.length);

      for (const id of [
        "tokens-specimen",
        "thread-rail",
        "transcript-view",
        "classifier-beats",
        "approval-gate",
        "diff-viewer",
        "chart-panel",
        "checklist-panel",
        "command-palette",
      ]) {
        const solo = await fetch(
          `${srv.url}/preview/${id}/thefocus-dark-amber/_/shell/solo/${id}/`,
        );
        expect(solo.status, `solo ${id}`).toBe(200);

        const manifest = await fetch(
          `${srv.url}/preview/${id}/thefocus-dark-amber/_/shell/manifest.json`,
        );
        expect(manifest.status, `manifest ${id}`).toBe(200);
        const manJson = (await manifest.json()) as {
          entries: Array<{ id: string }>;
        };
        expect(manJson.entries.some((e) => e.id === id)).toBe(true);

        const themeCss = await fetch(
          `${srv.url}/preview/${id}/thefocus-dark-amber/_/shell/theme.css`,
        );
        expect(themeCss.status).toBe(200);
        expect(await themeCss.text()).toContain("HOST THEME / DESIGN.MD");

        const uiModule = await fetch(
          `${srv.url}/preview/${id}/thefocus-dark-amber/_/shell/substrate/ui.js`,
        );
        expect(uiModule.status).toBe(200);
      }

      for (const demo of [
        "agent-workbench",
        "review-studio",
        "data-ops",
        "focus-reader",
        "all-components",
      ]) {
        const demoRes = await fetch(`${srv.url}/demos/${demo}/habitats-light/shell/`);
        expect(demoRes.status, `demo ${demo}`).toBe(200);
      }

      // Verify markdown-doc fixture uses real newlines (not double-escaped literal \n)
      const mdDoc = cat.items.find((i) => i.id === "markdown-doc");
      const mdText = String(mdDoc?.defaultConfig?.markdown ?? "");
      expect(mdText).toContain("\n## ");
      expect(mdText).not.toContain("\\n## ");

      // Verify traces + audit mock schemas match traces.js expectations
      const tracesRes = await fetch(`${srv.url}/preview/traces/habitats-light/_/api/traces`);
      expect(tracesRes.status).toBe(200);
      const tracesJson = (await tracesRes.json()) as {
        traces: Array<{ model: string; inputTokens: number; outputTokens: number; latencyMs: number }>;
      };
      expect(tracesJson.traces.length).toBeGreaterThanOrEqual(3);
      expect(tracesJson.traces[0]).toMatchObject({
        model: expect.any(String),
        inputTokens: expect.any(Number),
        outputTokens: expect.any(Number),
        latencyMs: expect.any(Number),
      });

      const auditRes = await fetch(`${srv.url}/preview/traces/habitats-light/_/api/audit`);
      expect(auditRes.status).toBe(200);
      const auditJson = (await auditRes.json()) as {
        entries: Array<{ method: string; host: string; decision: string }>;
      };
      expect(auditJson.entries.length).toBeGreaterThanOrEqual(2);
      expect(auditJson.entries[0]).toMatchObject({
        method: expect.any(String),
        host: expect.any(String),
        decision: expect.any(String),
      });
    } finally {
      await srv.close();
    }
  });
});
