/**
 * The serving contract (shell/SERVING-CONTRACT.md), as code — host-agnostic.
 *
 * Any host that serves the Shell mounts this: a pure async map from a URL
 * path to a response covering the shell page, the boot script, the manifest,
 * the substrate runtime, component modules, custom components, and solo
 * pages. A habitat container mounts it, and so does the Mycel Exchange
 * (#409) — what a host contributes is its manifest entries, its components
 * directory, and a transpiler.
 *
 * This module lives OUTSIDE `src/` deliberately: everything under `src/` is
 * servable to the browser as `./substrate/<name>.js`, and this file imports
 * node builtins. It keeps the package's zero-dependency posture by taking
 * the TypeScript-to-ESM transpiler as an option (`transpile`) instead of
 * importing one — each host brings its own (esbuild, today).
 */

import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  SHELL_CHROME_THEME_CSS,
} from "../src/chrome.js";
import {
  DENSITY_PRESETS,
  THEME_PRESETS,
  compileThemeCss,
  parseDesignMd,
  resolveTheme,
  type ShellTheme,
} from "../src/theme.js";
import {
  SHELL_LAYOUT_CONTRACT,
  SHELL_PANEL_CONTRACT,
  buildShellLlmsTxt,
  validateShellComponentSource,
  type ShellComponentValidationResult,
} from "../src/contract.js";

export {
  SHELL_PANEL_CONTRACT,
  SHELL_LAYOUT_CONTRACT,
  validateShellComponentSource,
  buildShellLlmsTxt,
  type ShellComponentValidationResult,
};

export interface ShellManifestEntry {
  id: string;
  url: string;
  config?: unknown;
  disabled?: boolean;
  /**
   * Change stamp: when a host changes an entry's version, the shell
   * hot-reloads that entry (the self-assembly loop's signal). Custom
   * components use the file's mtime.
   */
  version?: number;
  /**
   * A provider component supplies services and renders nothing (the
   * conversation and tools providers). Solo pages mount every provider
   * plus the one requested panel, so the panel's declarations resolve.
   */
  provides?: boolean;
}

/** TypeScript source in, browser ESM out. Hosts inject esbuild here. */
export type TranspileFn = (source: string) => Promise<string>;

/** Reference to a built-in shell component under `shell/components/<id>.js`. */
export type BuiltInComponentRef =
  | string
  | {
      id: string;
      config?: unknown;
      disabled?: boolean;
      provides?: boolean;
    };

export interface ShellZeroFlashOptions {
  styleId?: string;
  storageKey?: string;
  defaultMode?: "light" | "dark";
}

export interface ShellServeOptions {
  /** Dedicated single layout slot (string built-in id, `BuiltInComponentRef`, full `ShellManifestEntry`, or `null` for none). Always mounts first; auto-disabled when `custom:layout` exists. */
  layout?: BuiltInComponentRef | ShellManifestEntry | null;
  /** Panel entries merged alongside `builtInComponents` without affecting `layout`. */
  panels?: BuiltInComponentRef[];
  /** Manifest entries. Default: none — the host names its surface. */
  entries?: ShellManifestEntry[];
  /**
   * Allowlist of built-in component ids from `@umwelten/substrate/shell/components/*.js`
   * (e.g. `["workbench-layout", "chat", "beats", "connections", "workspace", "terminal", "traces"]`,
   * or objects carrying `config` like `{ id: "fleet-connections", config: { endpoint: "/api/fleet" } }`).
   * Included in `manifest.json` and served under `./components/<id>.js`.
   */
  builtInComponents?: BuiltInComponentRef[];
  /** Root of the @umwelten/substrate package. Default: this package. */
  substrateRoot?: string;
  /** Directory of this host's own/custom component modules served under `./components/*.js`. */
  componentsDir?: string;
  /**
   * Directory of host-authored components (a habitat's
   * workDir/components — what create_component writes). Scanned per
   * manifest request: each *.js file becomes an entry `custom:<name>`
   * at `./custom/<name>.js`, versioned by mtime, so the shell picks up
   * creations, edits, and removals live.
   */
  customComponentsDir?: string;
  /**
   * Host-contributed entries appended to the roster — how a host with more
   * than the standard surface (Gaia's orchestrator panels) declares it.
   * A function is re-evaluated per manifest request, for rosters that
   * follow live state.
   */
  extraEntries?:
    | ShellManifestEntry[]
    | (() => Promise<ShellManifestEntry[]>);
  /** URL prefix the shell is mounted at. Default "/shell". */
  prefix?: string;
  /**
   * Transpile the substrate runtime for the browser. Without one, the
   * `substrate/*.js` paths 404 — the shell cannot boot, so every real host
   * passes one.
   */
  transpile?: TranspileFn;
  /**
   * Host policy over the assembled roster, applied last — e.g. a habitat
   * disables its stock layout entry whenever an agent-authored
   * `custom:layout` is present (ADR 0034). Runs on every manifest request.
   */
  transformEntries?: (
    entries: ShellManifestEntry[],
  ) => ShellManifestEntry[];
  /**
   * Preset theme id (`"thefocus-dark-amber"`, `"thefocus-cream"`,
   * `"swiss-editorial"`, `"mycel-forest"`, `"habitats-light"`) or explicit `ShellTheme`.
   */
  theme?: string | ShellTheme;
  /**
   * Path to a `design.md` file on disk OR inline `design.md` Markdown string.
   * Parsed via `parseDesignMd()` and appended to `./theme.css` on every request
   * so both the main shell and `/solo/<id>/` iframes share the brand identity.
   */
  designMd?: string;
  /** Brand label replacing `<span class="org">Shell</span>` and page `<title>` suffix. */
  brand?: string;
  /** Display title replacing `<span class="current" id="host-name">assembling…</span>` and page `<title>`. */
  title?: string;
  /** Optional favicon URL injected into `<head>`. */
  faviconHref?: string;
  /** CSS class added to `<body>` on main shell HTML. */
  bodyClass?: string;
  /** CSS class toggled once the layout has mounted; hides `main#region` until present to avoid layout flash. */
  activeClass?: string;
  /** Inject synchronous theme-mode bootstrap script + critical first-paint CSS before `</head>`. */
  zeroFlash?: boolean | ShellZeroFlashOptions;
  /** Optional final transform over served shell HTML (`index.html` and `solo/<id>/`). */
  transformHtml?: (html: string, ctx: { path: string; isSolo: boolean }) => string;
}

async function resolveHostTheme(
  options?: ShellServeOptions,
): Promise<{ custom: boolean; theme: ShellTheme }> {
  if (options?.designMd) {
    const raw = options.designMd;
    const looksMultiline = raw.includes("\n");
    const markdown =
      !looksMultiline && existsSync(raw) ? await readFile(raw, "utf8") : raw;
    return { custom: true, theme: parseDesignMd(markdown) };
  }
  if (options?.theme) {
    return { custom: true, theme: resolveTheme(options.theme) };
  }
  return { custom: false, theme: resolveTheme("habitats-light") };
}

export interface ShellResponse {
  status: number;
  contentType: string;
  body: string | Buffer;
  /** Redirect target (status 30x). */
  location?: string;
}

/** A served file name: single flat segment, .js only. */
const SAFE_MODULE = /^[a-zA-Z0-9_-]+\.js$/;
/** Self-hosted Geist files (OFL) plus the license text. */
const SAFE_FONT = /^[a-zA-Z0-9_.-]+\.(woff2|txt)$/;
/** Self-hosted vendored browser libraries (e.g. xterm.js + CSS + license). */
const SAFE_VENDOR = /^[a-zA-Z0-9_.-]+\.(js|css|txt)$/;

function ownPackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Standalone bundled dist (e.g. `umwelten` dist/index.js -> dist/substrate/)
  if (existsSync(join(here, "substrate", "shell"))) {
    return join(here, "substrate");
  }
  if (existsSync(join(here, "..", "substrate", "shell"))) {
    return resolve(here, "..", "substrate");
  }
  // Workspace layout: serve/ sits directly under packages/substrate.
  return resolve(here, "..");
}

/**
 * Absolute path to the bundled `@umwelten/substrate` skills directory
 * (`skills/substrate/SKILL.md` + `references/`), ready to pass to `loadSkills()`
 * or `nodeSkillFiles()` on an MCP skills server.
 */
export function getSubstrateSkillsDir(substrateRoot?: string): string {
  return join(substrateRoot ?? ownPackageRoot(), "skills");
}

function normalizeBuiltInRef(ref: BuiltInComponentRef): {
  id: string;
  config?: unknown;
  disabled?: boolean;
  provides?: boolean;
} {
  const raw = typeof ref === "string" ? ref : ref.id;
  const id = raw.replace(/\.js$/, "");
  if (!SAFE_MODULE.test(`${id}.js`)) {
    throw new Error(`Invalid built-in component id: ${JSON.stringify(raw)}`);
  }
  return typeof ref === "string"
    ? { id }
    : {
        id,
        ...(ref.config !== undefined ? { config: ref.config } : {}),
        ...(ref.disabled !== undefined ? { disabled: ref.disabled } : {}),
        ...(ref.provides !== undefined ? { provides: ref.provides } : {}),
      };
}

/** Scan the host-authored components dir into manifest entries. */
async function scanCustomComponents(
  dir: string,
): Promise<ShellManifestEntry[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => SAFE_MODULE.test(n));
  } catch {
    return []; // no components dir yet — nothing custom
  }
  const entries: ShellManifestEntry[] = [];
  for (const name of names.sort()) {
    try {
      const s = await stat(join(dir, name));
      entries.push({
        id: `custom:${name.replace(/\.js$/, "")}`,
        url: `./custom/${name}`,
        version: Math.floor(s.mtimeMs),
      });
    } catch {
      // raced with a delete — skip
    }
  }
  return entries;
}

function isManifestEntry(
  val: BuiltInComponentRef | ShellManifestEntry,
): val is ShellManifestEntry {
  return typeof val === "object" && val !== null && "url" in val && typeof val.url === "string";
}

function normalizeLayoutOption(
  layout: BuiltInComponentRef | ShellManifestEntry,
): ShellManifestEntry {
  if (isManifestEntry(layout)) {
    return { ...layout };
  }
  const norm = normalizeBuiltInRef(layout);
  return {
    id: norm.id,
    url: `./components/${norm.id}.js`,
    ...(norm.config !== undefined ? { config: norm.config } : {}),
    ...(norm.disabled !== undefined ? { disabled: norm.disabled } : {}),
    ...(norm.provides !== undefined ? { provides: norm.provides } : {}),
  };
}

function escapeShellHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildZeroFlashHeadSnippet(options?: ShellServeOptions): string {
  const parts: string[] = [];
  if (options?.faviconHref) {
    parts.push(`<link rel="icon" type="image/svg+xml" href="${escapeShellHtmlText(options.faviconHref)}">`);
  }
  if (options?.zeroFlash) {
    const zOpts = typeof options.zeroFlash === "object" ? options.zeroFlash : {};
    const styleId = escapeShellHtmlText(zOpts.styleId ?? "umw-zero-flash");
    const storageKey = JSON.stringify(zOpts.storageKey ?? "gaia:theme-mode");
    const defaultMode = zOpts.defaultMode === "dark" ? "dark" : "light";
    parts.push(`<script>
(function () {
  try {
    var pref = localStorage.getItem(${storageKey}) || ${JSON.stringify(defaultMode)};
    if (pref !== "dark" && pref !== "light" && pref !== "system") pref = ${JSON.stringify(defaultMode)};
    var sysDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    var isDark = pref === "dark" || (pref === "system" && sysDark);
    var doc = document.documentElement;
    doc.dataset.themePref = pref;
    doc.dataset.themeMode = isDark ? "dark" : "light";
    doc.dataset.theme = isDark ? "thefocus-dark-amber" : "habitats-light";
    doc.dataset.homeTheme = isDark ? "clean-dark" : "clean-light";
  } catch (e) {
    document.documentElement.dataset.homeTheme = ${defaultMode === "dark" ? '"clean-dark"' : '"clean-light"'};
  }
})();
</script>`);
    const bodySelector = options.bodyClass
      ? `body.${options.bodyClass}`
      : "body";
    const hideRule =
      options.bodyClass && options.activeClass
        ? `\n${bodySelector}:not(.${options.activeClass}) > main#region { visibility: hidden; }\n${bodySelector}:not(.${options.activeClass}) > main#region > * { visibility: hidden; }`
        : "";
    parts.push(`<style id="${styleId}">
${SHELL_CHROME_THEME_CSS}
${bodySelector} {
  background: var(--bg, #FFFFFF);
  color: var(--ink, #101828);
  margin: 0;
}
${bodySelector} > header.topbar {
  background: var(--surface, var(--bg, #FFFFFF));
  border-bottom: 1px solid var(--border, #e4e7ec);
}
${bodySelector} > #shell-status {
  display: none !important;
}${hideRule}
</style>`);
  }
  return parts.join("\n");
}

function decorateShellHtml(
  rawHtml: string,
  reqPath: string,
  isSolo: boolean,
  options?: ShellServeOptions,
): string {
  let html = rawHtml;
  if (!isSolo) {
    const safeTitle = options?.title ? escapeShellHtmlText(options.title) : undefined;
    const safeBrand = options?.brand ? escapeShellHtmlText(options.brand) : undefined;
    if (safeTitle || safeBrand) {
      const pageTitle = safeTitle && safeBrand
        ? `${safeTitle} — ${safeBrand}`
        : (safeTitle ?? safeBrand ?? "Shell");
      html = html.replace("<title>Shell</title>", `<title>${pageTitle}</title>`);
    }
    if (options?.bodyClass) {
      html = html.replace("<body>", `<body class="${escapeShellHtmlText(options.bodyClass)}">`);
    }
    if (safeBrand) {
      html = html.replace('<span class="org">Shell</span>', `<span class="org">${safeBrand}</span>`);
    }
    if (safeTitle) {
      html = html.replace(
        '<span class="current" id="host-name">assembling…</span>',
        `<span class="current" id="host-name">${safeTitle}</span>`,
      );
    }
  }
  const headSnippet = buildZeroFlashHeadSnippet(options);
  if (headSnippet) {
    const idx = html.indexOf("</head>");
    if (idx !== -1) {
      html = `${html.slice(0, idx)}${headSnippet}\n${html.slice(idx)}`;
    }
  }
  if (options?.transformHtml) {
    html = options.transformHtml(html, { path: reqPath, isSolo });
  }
  return html;
}

/**
 * The full component roster a host currently serves: the host's entries
 * plus the scanned custom components. One source of truth for the manifest
 * and for MCP resource publication (#406, ADR 0032 — components project
 * onto the wire as UI resources).
 */
export async function listShellComponents(
  options?: ShellServeOptions,
): Promise<ShellManifestEntry[]> {
  let entries: ShellManifestEntry[] = [...(options?.entries ?? [])];
  const seenIds = new Set(entries.map((e) => e.id));
  for (const ref of [...(options?.builtInComponents ?? []), ...(options?.panels ?? [])]) {
    const norm = normalizeBuiltInRef(ref);
    if (seenIds.has(norm.id)) continue;
    seenIds.add(norm.id);
    entries.push({
      id: norm.id,
      url: `./components/${norm.id}.js`,
      ...(norm.config !== undefined ? { config: norm.config } : {}),
      ...(norm.disabled !== undefined ? { disabled: norm.disabled } : {}),
      ...(norm.provides !== undefined ? { provides: norm.provides } : {}),
    });
  }
  const extra = options?.extraEntries;
  if (typeof extra === "function") {
    for (const item of await extra()) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        entries.push(item);
      }
    }
  } else if (extra) {
    for (const item of extra) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        entries.push(item);
      }
    }
  }
  if (options?.customComponentsDir) {
    entries.push(...(await scanCustomComponents(options.customComponentsDir)));
  }

  let layoutId: string | undefined;
  if (options?.layout !== undefined && options.layout !== null) {
    const layoutEntry = normalizeLayoutOption(options.layout);
    layoutId = layoutEntry.id;
    entries = entries.filter((e) => e.id !== layoutEntry.id);
    entries.unshift(layoutEntry);
  }

  const customLayoutIdx = entries.findIndex((e) => e.id === "custom:layout" && !e.disabled);
  if (customLayoutIdx !== -1) {
    const customEntry = entries[customLayoutIdx]!;
    entries = [
      customEntry,
      ...entries
        .filter((_, idx) => idx !== customLayoutIdx)
        .map((e) =>
          (layoutId && e.id === layoutId) || e.id === "workbench-layout"
            ? { ...e, disabled: true }
            : e,
        ),
    ];
  }

  return options?.transformEntries ? options.transformEntries(entries) : entries;
}

/** Solo-page ids: builtin ids plus custom:<name>. Anything else is a 404. */
const SAFE_SOLO_ID = /^[a-zA-Z0-9:_-]+$/;

/**
 * Register every panel as a ui://shell/<id> MCP resource whose read returns
 * the mcp-ui external-URL projection: the component's solo page under
 * `publicBase`. Providers and disabled entries are skipped — they render
 * nothing. The registrar is typed structurally so tests can hand it a stock
 * McpServer without importing container internals.
 */
export function registerShellResources(
  mcpServer: {
    registerResource(
      name: string,
      uri: string,
      config: { title?: string; description?: string; mimeType?: string },
      read: () => Promise<{
        contents: { uri: string; mimeType: string; text: string }[];
      }>,
    ): unknown;
  },
  components: ShellManifestEntry[],
  publicBase: string,
  serverName: string,
): void {
  for (const component of components) {
    if (component.provides || component.disabled) continue;
    const soloUrl = `${publicBase}/shell/solo/${encodeURIComponent(component.id)}/`;
    const uri = `ui://shell/${component.id}`;
    mcpServer.registerResource(
      `shell-${component.id}`,
      uri,
      {
        title: component.id,
        description: `Shell component "${component.id}" of ${serverName} — read returns its mountable page URL`,
        mimeType: "text/uri-list",
      },
      async () => ({
        contents: [{ uri, mimeType: "text/uri-list", text: soloUrl }],
      }),
    );
  }
}

/**
 * A solo page hosts exactly one component — the mountable projection behind
 * a `ui://shell/<id>` resource (ADR 0032): a peer's foreign-mount host
 * iframes this URL (#407). Providers (entries marked `provides`) mount too,
 * so the target's declarations resolve; everything else stays out.
 */
function soloPage(id: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${id}</title>
<link rel="stylesheet" href="../../theme.css">
</head>
<body>
  <main id="region"></main>
  <div id="solo-status">assembling…</div>
  <script type="module">
    import { createContext, serviceKey, Loader } from "../../substrate/index.js";
    const base = new URL("../../", import.meta.url);
    const target = ${JSON.stringify(id)};
    const root = createContext();
    root.provide(serviceKey("shell:region"), document.getElementById("region"));
    root.provide(serviceKey("shell:base"), base);
    const loader = new Loader(root, {
      importModule: (url, g) =>
        import(new URL(url + (url.includes("?") ? "&" : "?") + "v=" + g, base).href),
    });
    const versions = new Map();
    const status = document.getElementById("solo-status");
    async function sync() {
      try {
        const res = await fetch(new URL("manifest.json", base));
        if (!res.ok) throw new Error("manifest: HTTP " + res.status);
        const manifest = await res.json();
        const entries = (manifest.entries ?? []).filter(
          (e) => e.provides || e.id === target,
        );
        await loader.apply(entries);
        for (const e of entries) {
          const prev = versions.get(e.id);
          versions.set(e.id, e.version);
          if (prev !== undefined && e.version !== undefined && e.version !== prev) {
            await loader.reload(e.id);
          }
        }
        const t = loader.entries().find((e) => e.id === target);
        status.textContent = !t
          ? "no component " + target + " on this host"
          : t.error
            ? String(t.error)
            : t.fiber?.active
              ? ""
              : "waiting for services…";
        beacon(t);
      } catch (err) {
        status.textContent = err.message;
        beacon(undefined, err.message);
      }
    }
    // Status beacon for a foreign-mount host (#407): when this page runs in
    // an iframe, tell the parent how the mount is going and how tall the
    // content is. Carries no data beyond mount state; targetOrigin "*" is
    // fine for that, and the parent filters by iframe source.
    function beacon(entry, failure) {
      if (window.parent === window) return;
      window.parent.postMessage(
        {
          type: "shell:solo",
          target,
          active: entry?.fiber?.active === true,
          error: failure ?? (entry?.error ? String(entry.error) : undefined),
          height: document.documentElement.scrollHeight,
        },
        "*",
      );
    }
    async function loop() { await sync(); setTimeout(loop, 2000); }
    loop();
    window.__shell = { root, loader };
  </script>
</body>
</html>
`;
}

/** Transpile cache: absolute path → { mtimeMs, code }. */
const transpiled = new Map<string, { mtimeMs: number; code: string }>();

async function transpileCached(
  absPath: string,
  transpile: TranspileFn,
): Promise<string> {
  const s = await stat(absPath);
  const cached = transpiled.get(absPath);
  if (cached && cached.mtimeMs === s.mtimeMs) return cached.code;
  const code = await transpile(await readFile(absPath, "utf8"));
  transpiled.set(absPath, { mtimeMs: s.mtimeMs, code });
  return code;
}

const JS = "application/javascript; charset=utf-8";
const HTML = "text/html; charset=utf-8";
const JSON_TYPE = "application/json; charset=utf-8";

/**
 * Map a request path (no query) onto the serving contract. Returns
 * undefined for paths outside the shell prefix; a 404 ShellResponse for
 * paths inside it that name nothing.
 */
export async function resolveShellRequest(
  path: string,
  options?: ShellServeOptions,
): Promise<ShellResponse | undefined> {
  const prefix = options?.prefix ?? "/shell";
  if (path !== prefix && !path.startsWith(`${prefix}/`)) return undefined;
  // Canonicalize the bare prefix to a trailing slash, so the page's
  // relative URLs (./shell.js, ./manifest.json) resolve under the prefix
  // rather than beside it.
  if (path === prefix) {
    return {
      status: 302,
      contentType: "text/plain; charset=utf-8",
      body: "",
      location: `${prefix}/`,
    };
  }
  const rel = path.slice(prefix.length + 1);

  const substrateRoot = options?.substrateRoot ?? ownPackageRoot();
  const shellDir = join(substrateRoot, "shell");

  const notFound: ShellResponse = {
    status: 404,
    contentType: JSON_TYPE,
    body: JSON.stringify({ error: "Not found", path }),
  };

  try {
    if (rel === "" || rel === "index.html") {
      const rawHtml = await readFile(join(shellDir, "index.html"), "utf8");
      return {
        status: 200,
        contentType: HTML,
        body: decorateShellHtml(rawHtml, path, false, options),
      };
    }
    if (rel === "shell.js") {
      return {
        status: 200,
        contentType: JS,
        body: await readFile(join(shellDir, "shell.js")),
      };
    }
    if (rel === "theme.css") {
      const baseCss = await readFile(join(shellDir, "theme.css"), "utf8");
      const resolved = await resolveHostTheme(options);
      const body = resolved.custom
        ? `${baseCss}\n\n/* === HOST THEME / DESIGN.MD === */\n${compileThemeCss(resolved.theme, ":root")}\n`
        : baseCss;
      return {
        status: 200,
        contentType: "text/css; charset=utf-8",
        body,
      };
    }
    if (rel === "theme.json") {
      const resolved = await resolveHostTheme(options);
      return {
        status: 200,
        contentType: JSON_TYPE,
        body: JSON.stringify(
          {
            custom: resolved.custom,
            theme: resolved.theme,
            presets: Object.keys(THEME_PRESETS),
            densities: Object.keys(DENSITY_PRESETS),
          },
          null,
          2,
        ),
      };
    }
    if (rel.startsWith("fonts/")) {
      const name = rel.slice("fonts/".length);
      if (!SAFE_FONT.test(name)) return notFound;
      const fontPath = join(shellDir, "fonts", name);
      return {
        status: 200,
        contentType: name.endsWith(".woff2")
          ? "font/woff2"
          : "text/plain; charset=utf-8",
        body: await readFile(fontPath),
      };
    }
    if (rel.startsWith("vendor/")) {
      const name = rel.slice("vendor/".length);
      if (!SAFE_VENDOR.test(name)) return notFound;
      const vendorPath = join(shellDir, "vendor", name);
      const contentType = name.endsWith(".js")
        ? JS
        : name.endsWith(".css")
          ? "text/css; charset=utf-8"
          : "text/plain; charset=utf-8";
      return {
        status: 200,
        contentType,
        body: await readFile(vendorPath),
      };
    }
    if (rel === "manifest.json") {
      return {
        status: 200,
        contentType: JSON_TYPE,
        body: JSON.stringify(
          { entries: await listShellComponents(options) },
          null,
          2,
        ),
      };
    }
    if (rel === "llms.txt") {
      const resolved = await resolveHostTheme(options);
      return {
        status: 200,
        contentType: "text/markdown; charset=utf-8",
        body: buildShellLlmsTxt({
          entries: await listShellComponents(options),
          themeName: resolved.theme.name,
          basePath: prefix,
        }),
      };
    }
    if (rel.startsWith("solo/")) {
      const parts = rel.split("/");
      const id = decodeURIComponent(parts[1] ?? "");
      if (!SAFE_SOLO_ID.test(id)) return notFound;
      // Canonicalize to a trailing slash so the page's ../../ resolves.
      if (parts.length === 2) {
        return {
          status: 302,
          contentType: "text/plain; charset=utf-8",
          body: "",
          location: `${prefix}/solo/${parts[1]}/`,
        };
      }
      if (parts.length === 3 && (parts[2] === "" || parts[2] === "index.html")) {
        return {
          status: 200,
          contentType: HTML,
          body: decorateShellHtml(soloPage(id), path, true, options),
        };
      }
      return notFound;
    }
    if (rel.startsWith("substrate/")) {
      const name = rel.slice("substrate/".length);
      if (!SAFE_MODULE.test(name) || !options?.transpile) return notFound;
      const tsPath = join(
        substrateRoot,
        "src",
        name.replace(/\.js$/, ".ts"),
      );
      return {
        status: 200,
        contentType: JS,
        body: await transpileCached(tsPath, options.transpile),
      };
    }
    if (rel.startsWith("components/")) {
      const name = rel.slice("components/".length);
      if (!SAFE_MODULE.test(name)) return notFound;
      if (options?.componentsDir) {
        const hostPath = join(options.componentsDir, name);
        if (existsSync(hostPath)) {
          return {
            status: 200,
            contentType: JS,
            body: await readFile(hostPath),
          };
        }
      }
      const baseId = name.replace(/\.js$/, "");
      const layoutRef = options?.layout;
      const allRefs = [
        ...(options?.builtInComponents ?? []),
        ...(options?.panels ?? []),
        ...(layoutRef && !isManifestEntry(layoutRef) ? [layoutRef] : []),
      ];
      const allowedBuiltIns =
        allRefs.length > 0
          ? new Set(allRefs.map((ref) => normalizeBuiltInRef(ref).id))
          : undefined;
      const layoutManifestEntry = layoutRef && isManifestEntry(layoutRef) ? [layoutRef] : [];
      const referencedInEntries = [
        ...(options?.entries ?? []),
        ...layoutManifestEntry,
        ...(Array.isArray(options?.extraEntries) ? options.extraEntries : []),
      ].some(
        (e) => e.url === `./components/${name}` || e.url === `components/${name}`,
      );
      const canServeBuiltIn = allowedBuiltIns
        ? allowedBuiltIns.has(baseId) || referencedInEntries
        : referencedInEntries || !options?.componentsDir;
      if (canServeBuiltIn) {
        const builtInPath = join(shellDir, "components", name);
        if (existsSync(builtInPath)) {
          return {
            status: 200,
            contentType: JS,
            body: await readFile(builtInPath),
          };
        }
      }
      return notFound;
    }
    if (rel.startsWith("custom/")) {
      const name = rel.slice("custom/".length);
      if (!SAFE_MODULE.test(name) || !options?.customComponentsDir)
        return notFound;
      return {
        status: 200,
        contentType: JS,
        body: await readFile(join(options.customComponentsDir, name)),
      };
    }
  } catch {
    return notFound;
  }
  return notFound;
}

/**
 * (req, res) glue over resolveShellRequest. Returns true when the request
 * was inside the shell prefix and has been answered.
 */
export function createShellHandler(
  options?: ShellServeOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  return async (req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const answer = await resolveShellRequest(path, options);
    if (!answer) return false;
    res.writeHead(answer.status, {
      "Content-Type": answer.contentType,
      "Cache-Control": "no-store",
      ...(answer.location ? { Location: answer.location } : {}),
    });
    res.end((req.method ?? "GET").toUpperCase() === "HEAD" ? undefined : answer.body);
    return true;
  };
}
