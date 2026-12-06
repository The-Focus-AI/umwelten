import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..");
const vendorDir = join(rootDir, "packages", "substrate", "shell", "vendor");
const require = createRequire(import.meta.url);
const agentRequire = createRequire(join(rootDir, "packages", "agent", "package.json"));
const { build } = agentRequire("esbuild");

await mkdir(vendorDir, { recursive: true });

await build({
  stdin: {
    contents: [
      'export { Terminal } from "@xterm/xterm";',
      'export { FitAddon } from "@xterm/addon-fit";',
      'export { WebLinksAddon } from "@xterm/addon-web-links";',
      'export { Unicode11Addon } from "@xterm/addon-unicode11";',
      'export { ClipboardAddon } from "@xterm/addon-clipboard";',
    ].join("\n"),
    resolveDir: rootDir,
    loader: "js",
  },
  outfile: join(vendorDir, "xterm.js"),
  bundle: true,
  format: "esm",
  minify: true,
  platform: "browser",
  target: ["es2020"],
  legalComments: "none",
});

const xtermPkgDir = dirname(require.resolve("@xterm/xterm/package.json"));
await copyFile(join(xtermPkgDir, "css", "xterm.css"), join(vendorDir, "xterm.css"));
await copyFile(join(xtermPkgDir, "LICENSE"), join(vendorDir, "LICENSE-xterm.txt"));

console.log(`Vendored xterm.js assets to ${vendorDir}`);
