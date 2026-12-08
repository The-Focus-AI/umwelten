#!/usr/bin/env tsx
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GALLERY_CATALOG, startSubstrateGallery } from "@umwelten/agent";

const here = resolve(fileURLToPath(import.meta.url), "..");
const repoRoot = resolve(here, "..");
const substrateRoot = resolve(repoRoot, "packages/substrate");

async function runSmoke(): Promise<void> {
  const srv = await startSubstrateGallery({ port: 0, host: "127.0.0.1", substrateRoot });
  try {
    const indexRes = await fetch(`${srv.url}/`);
    if (!indexRes.ok) throw new Error(`GET / failed: ${indexRes.status}`);

    const catRes = await fetch(`${srv.url}/api/catalog`);
    if (!catRes.ok) throw new Error(`GET /api/catalog failed: ${catRes.status}`);
    const cat = (await catRes.json()) as {
      items: Array<{ id: string; kind: string }>;
      validations: Record<string, { ok: boolean; errors: string[] }>;
    };

    const invalid = Object.entries(cat.validations).filter(([, v]) => !v.ok);
    if (invalid.length > 0) {
      throw new Error(
        `Component validation failures: ${invalid.map(([k, v]) => `${k}: ${v.errors.join(", ")}`).join(" | ")}`,
      );
    }

    for (const item of cat.items) {
      if (item.kind === "demo") {
        const res = await fetch(`${srv.url}/demos/${encodeURIComponent(item.id)}/thefocus-dark-amber/shell/`);
        if (!res.ok) throw new Error(`Demo ${item.id} failed: ${res.status}`);
      } else {
        const soloUrl = `${srv.url}/preview/${encodeURIComponent(item.id)}/habitats-light/_/shell/solo/${encodeURIComponent(item.id)}/`;
        const manifestUrl = `${srv.url}/preview/${encodeURIComponent(item.id)}/habitats-light/_/shell/manifest.json`;
        const themeUrl = `${srv.url}/preview/${encodeURIComponent(item.id)}/thefocus-dark-amber/_/shell/theme.css`;
        const uiModUrl = `${srv.url}/preview/${encodeURIComponent(item.id)}/habitats-light/_/shell/substrate/ui.js`;
        const [soloRes, manRes, themeRes, uiRes] = await Promise.all([
          fetch(soloUrl),
          fetch(manifestUrl),
          fetch(themeUrl),
          fetch(uiModUrl),
        ]);
        if (!soloRes.ok) throw new Error(`Solo ${item.id} failed: ${soloRes.status}`);
        if (!manRes.ok) throw new Error(`Manifest ${item.id} failed: ${manRes.status}`);
        if (!themeRes.ok) throw new Error(`Theme ${item.id} failed: ${themeRes.status}`);
        if (!uiRes.ok) throw new Error(`substrate/ui.js ${item.id} failed: ${uiRes.status}`);
        const css = await themeRes.text();
        if (!css.includes("HOST THEME / DESIGN.MD")) {
          throw new Error(`Expected theme CSS override for ${item.id}`);
        }
      }
    }

    console.log(
      `PASS Substrate Gallery smoke: ${cat.items.length} catalog items, ${Object.keys(cat.validations).length} validated components, all preview/solo/demo/theme/ui routes HTTP 200`,
    );
  } finally {
    await srv.close();
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--smoke")) {
    await runSmoke();
    return;
  }

  const portArgIdx = args.indexOf("--port");
  const port = portArgIdx >= 0 ? Number.parseInt(args[portArgIdx + 1] ?? "7491", 10) : 7491;
  const srv = await startSubstrateGallery({
    port: Number.isFinite(port) ? port : 7491,
    host: "127.0.0.1",
    substrateRoot,
  });

  console.log(`Substrate Gallery running at ${srv.url} (${GALLERY_CATALOG.length} entries)`);
  console.log(`Press Ctrl+C to stop.`);

  await new Promise<void>((resolveStop) => {
    const stop = async () => {
      await srv.close();
      resolveStop();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
