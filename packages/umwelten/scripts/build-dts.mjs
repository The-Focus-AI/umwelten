/**
 * Build the published type definitions: dist/index.d.ts and dist/mcp-serve.d.ts.
 *
 * The JS bundle inlines the private `@umwelten/*` workspace packages (tsup
 * `noExternal`), so the declarations must inline them too: none of those
 * packages is on npm, and a `.d.ts` that says `from '@umwelten/protocols'`
 * leaves consumers with "Cannot find module" or `any` (0.6.0 – 0.7.1).
 *
 * tsup's `dts.resolve` does not do it. It inlines the `@umwelten/protocols`
 * barrel but leaves the barrel's own relative imports (`./mcp-serve/server.js`)
 * pointing at files that never reach dist, because those packages export `.ts`
 * sources rather than declarations, and it needs ~3 GB and ~2 minutes doing so.
 *
 * So, two plain steps:
 *   1. `tsc` emits declarations for umwelten's entries and every workspace
 *      source they reach. `paths` maps each `@umwelten/*` export to its source
 *      file so tsc treats it as project code (and emits it), not a library.
 *   2. rollup-plugin-dts bundles those declarations per entry, resolving
 *      `@umwelten/*` to the emitted files and keeping every third-party
 *      package (`@modelcontextprotocol/*`, `@earendil-works/*`, …) external —
 *      they are in `dependencies`.
 * Then it fails if any `@umwelten/` specifier survived.
 */

import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { rollup } from "rollup";
import { dts } from "rollup-plugin-dts";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const packagesDir = join(pkgDir, "..");
const work = join(pkgDir, ".dts-build");
const typesDir = join(work, "types");
const entries = {
  index: "src/index.ts",
  "mcp-serve": "src/mcp-serve.ts",
  substrate: "src/substrate.ts",
  "substrate-serve": "src/substrate-serve.ts",
  voice: "src/voice.ts",
  gepa: "src/gepa.ts",
};

// ── 1. Declarations for the entries and the workspace sources they reach ──
/** `@umwelten/<pkg><subpath>` → its source file, from each package's `exports`. */
async function workspacePaths() {
  const paths = {};
  for (const dir of await readdir(packagesDir)) {
    let manifest;
    try {
      manifest = JSON.parse(await readFile(join(packagesDir, dir, "package.json"), "utf-8"));
    } catch {
      continue;
    }
    if (!manifest.name?.startsWith("@umwelten/") || !manifest.exports) continue;
    for (const [key, target] of Object.entries(manifest.exports)) {
      const types = typeof target === "string" ? target : target.types;
      paths[manifest.name + key.slice(1)] = [relative(work, join(packagesDir, dir, types))];
    }
  }
  return paths;
}

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
await writeFile(
  join(work, "tsconfig.json"),
  JSON.stringify(
    {
      extends: "../tsconfig.json",
      compilerOptions: {
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        rootDir: relative(work, packagesDir),
        outDir: "types",
        paths: await workspacePaths(),
      },
      include: Object.values(entries).map((e) => relative(work, join(pkgDir, e))),
    },
    null,
    2,
  ),
);
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
execFileSync(process.execPath, [tsc, "-p", join(work, "tsconfig.json")], { stdio: "inherit" });

// ── 2. Bundle per entry; inline @umwelten/*, keep third-party external ──
const emitted = (file) => join(typesDir, relative(packagesDir, file)).replace(/\.ts$/, ".d.ts");
const sourceOf = Object.fromEntries(
  Object.entries(await workspacePaths()).map(([spec, [src]]) => [spec, join(work, src)]),
);

const bundle = await rollup({
  input: Object.fromEntries(Object.entries(entries).map(([name, src]) => [name, emitted(join(pkgDir, src))])),
  plugins: [
    {
      name: "umwelten-workspace",
      resolveId(id) {
        if (!id.startsWith("@umwelten/")) return null;
        const exact = sourceOf[id];
        if (exact) return emitted(exact);
        for (const [spec, src] of Object.entries(sourceOf)) {
          if (!spec.includes("*")) continue;
          const [pre, post] = spec.split("*");
          if (id.startsWith(pre) && id.endsWith(post)) {
            return emitted(src.replace("*", id.slice(pre.length, id.length - post.length)));
          }
        }
        this.error(`No workspace source for ${id}`);
      },
    },
    dts(),
  ],
  external: (id) => !id.startsWith(".") && !id.startsWith("/") && !id.startsWith("@umwelten/"),
  onwarn(warning, warn) {
    if (warning.code === "CIRCULAR_DEPENDENCY") return;
    warn(warning);
  },
});
const outDir = join(pkgDir, "dist");
await bundle.write({ dir: outDir, format: "es", entryFileNames: "[name].d.ts", chunkFileNames: "[name]-[hash].d.ts" });
await bundle.close();
await rm(work, { recursive: true, force: true });

// ── 3. Nothing may still point at a private workspace package ──
// Module specifiers only (`from`, `import()`, `require()`, `declare module`):
// JSDoc prose that names a workspace package is harmless.
const WORKSPACE_SPECIFIER = /(?:from|import|require\(|module)\s*\(?\s*["']@umwelten\//;
const leaks = [];
async function scan(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await scan(path);
    else if (path.endsWith(".d.ts") && WORKSPACE_SPECIFIER.test(await readFile(path, "utf-8"))) leaks.push(relative(pkgDir, path));
  }
}
await scan(outDir);
if (leaks.length) {
  console.error(`build-dts: @umwelten/ specifiers remain in ${leaks.join(", ")}`);
  process.exit(1);
}
console.log(`build-dts: ${Object.keys(entries).map((e) => `dist/${e}.d.ts`).join(", ")} (self-contained)`);
