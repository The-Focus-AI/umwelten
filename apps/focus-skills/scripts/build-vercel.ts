/**
 * Build Vercel Build Output API v3 output in .vercel/output:
 * one Node.js function (bundled with esbuild, skills copied beside it) that
 * receives every path. Deploy with `vercel deploy --prebuilt`.
 */

import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { fetchSkills } from "./fetch-skills.js";

const appDir = fileURLToPath(new URL("..", import.meta.url));
const out = join(appDir, ".vercel/output");
const fn = join(out, "functions/index.func");

const skills = await fetchSkills();
await rm(out, { recursive: true, force: true });
await mkdir(fn, { recursive: true });
await build({
  entryPoints: [join(appDir, "src/vercel.ts")],
  outfile: join(fn, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
await cp(skills, join(fn, "skills"), { recursive: true });
await writeFile(
  join(fn, ".vc-config.json"),
  JSON.stringify({ runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, supportsResponseStreaming: true, maxDuration: 30 }, null, 2),
);
await writeFile(join(out, "config.json"), JSON.stringify({ version: 3, routes: [{ src: "/(.*)", dest: "/index" }] }, null, 2));
console.log(`Vercel output → ${out}`);
