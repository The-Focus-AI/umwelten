import { cp, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "tsup";

const here = dirname(fileURLToPath(import.meta.url));
const substrateDir = join(here, "..", "substrate");
const voiceDir = join(here, "..", "voice");

/**
 * Build the one published package.
 *
 * The workspace splits the codebase into focused packages so the dependency DAG
 * stays clean (`@umwelten/substrate` has zero internal dependencies,
 * `@umwelten/sessions` and `@umwelten/protocols` are independent roots).
 * None of that has to be true on npm. `umwelten` has shipped as a single
 * self-contained package for nineteen versions, and this keeps it that way:
 * the split stays an implementation detail we can rearrange without a release.
 *
 * So every `@umwelten/*` import is inlined here, and every third-party import
 * stays external and is declared in `dependencies` — preserving the published
 * package shape.
 */
export default defineConfig({
  entry: {
    // Preserve the published layout, including `bin` → dist/cli/entry.js, so
    // an existing global install upgrades in place rather than moving its
    // executable.
    index: "src/index.ts",
    "cli/entry": "../cli/src/entry.ts",
    "mcp-serve": "src/mcp-serve.ts",
    substrate: "src/substrate.ts",
    "substrate-serve": "src/substrate-serve.ts",
    voice: "src/voice.ts",
    gepa: "src/gepa.ts",
  },
  outDir: "dist",
  format: ["esm"],
  platform: "node",
  target: "node20",
  // Everything in `dependencies` is external by default; this pulls the
  // workspace packages *in* rather than leaving imports nothing can resolve.
  noExternal: [/^@umwelten\//],
  // Declarations are built by scripts/build-dts.mjs (run after tsup by the
  // `build` script), not by tsup's `dts`: those must inline the same
  // `@umwelten/*` packages, and tsup's dts build cannot (see that script).
  sourcemap: true,
  clean: true,
  shims: false,
  async onSuccess() {
    // Copy @umwelten/substrate static shell assets + TS sources into dist/substrate/
    // so the bundled package serves /shell/* standalone without workspace paths.
    const targetRoot = join(here, "dist", "substrate");
    await mkdir(targetRoot, { recursive: true });
    await cp(join(substrateDir, "shell"), join(targetRoot, "shell"), {
      recursive: true,
    });
    await cp(join(substrateDir, "src"), join(targetRoot, "src"), {
      recursive: true,
      filter: (src) => !src.endsWith(".test.ts"),
    });
    await cp(join(substrateDir, "skills"), join(targetRoot, "skills"), {
      recursive: true,
    });
    // Copy @umwelten/voice Substrate panel components into dist/voice/components/
    const voiceTargetRoot = join(here, "dist", "voice", "components");
    await mkdir(voiceTargetRoot, { recursive: true });
    await cp(join(voiceDir, "components"), voiceTargetRoot, {
      recursive: true,
    });
  },
});
