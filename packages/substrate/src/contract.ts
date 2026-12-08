/**
 * Agent-facing authoring contracts, static validator, and `/shell/llms.txt`
 * builder for Umwelten Shell panels and ADR 0034 layouts.
 *
 * Pure TypeScript with zero external imports so `@umwelten/substrate` stays
 * zero-dependency and isomorphic.
 */

export const SHELL_PANEL_CONTRACT = `## Shell Panel Authoring Contract

Shell components are **plain browser ESM** with **zero build step**:
- Import \`serviceKey\` from \`"../substrate/index.js"\` (relative to \`./components/\` or \`./custom/\`).
- **NEVER** use bare module specifiers (e.g. \`"@umwelten/substrate"\`, \`"react"\`, \`"lit"\`). Use \`./\`, \`../\`, \`/\`, \`http://\`, \`https://\`, or \`data:\`.
- Default-export a \`ComponentSpec\` object: \`{ name, inject, apply }\`.
- Always \`inject: [regionKey, baseKey]\` (and optionally \`serviceKey("shell:tools")\` or \`serviceKey("shell:conversation")\`).
- **NEVER put \`serviceKey("shell:workbench")\` in \`inject\`** — solo pages (\`/shell/solo/<id>/\`) and the bare-grid fallback do not provide \`shell:workbench\`, so putting it in \`inject\` blocks the panel from ever activating there. Instead, either read \`ctx.get(workbenchKey)\` inside event handlers, or run mount-time actions safely in \`ctx.declare({ inject: [workbenchKey], activate(subView) { const wb = subView.get(workbenchKey); ... } })\` (which handles async load order automatically and stays idle on solo pages).

### Copy-Pasteable Panel Example

\`\`\`js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:my-panel",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const workbench = ctx.get(workbenchKey); // Optional: undefined in /shell/solo/<id>/ or bare-grid

    const el = document.createElement("section");
    el.className = "shell-card";
    el.dataset.component = "custom:my-panel";
    el.dataset.title = config?.title || "My Panel";
    el.dataset.zone = "right"; // "left" | "center" | "right" | "topbar"
    // Optional metadata attributes:
    // el.dataset.side = "right";          // "left" | "right" when data-zone="topbar"
    // el.dataset.group = "tools";         // Logical grouping in nav/tabs
    // el.dataset.fill = "true";           // Stretch to fill the host slot
    // el.dataset.workbenchIgnore = "true"; // Opt an auxiliary element out of layout adoption

    const heading = document.createElement("h2");
    heading.textContent = el.dataset.title;
    const body = document.createElement("p");
    body.className = "note";
    body.textContent = \`Base: \${base.pathname} · Workbench: \${workbench ? "active" : "standalone"}\`;

    el.append(heading, body);
    region.append(el);

    return () => el.remove();
  },
};
\`\`\`

### Panel \`data-*\` Attributes

- \`data-component\`: Stable panel id (e.g. \`"custom:my-panel"\`).
- \`data-title\`: Human-readable tab/rail label.
- \`data-zone\`: Preferred placement: \`"left"\` | \`"center"\` | \`"right"\` | \`"topbar"\`.
- \`data-side\`: \`"left"\` | \`"right"\` when \`data-zone="topbar"\`.
- \`data-group\`: Optional group label for navigation/launchers (e.g. \`"Tools"\`).
- \`data-fill="true"\`: Fill available slot height/width without extra card padding.
- \`data-workbench-ignore="true"\`: Do not adopt this element into layout zones (for portals/overlays).

### Quiet-by-Default 5-Slot Workbench Chrome

\`workbench-layout\` exposes a progressive, quiet-by-default 5-slot workspace:
1. \`center\`: Primary stage (chat, primary views; tab bar stays hidden until >1 center panel).
2. \`left\`: Collapsible navigation & context rail (starts collapsed unless \`defaultLeftCollapsed: false\`).
3. \`right\`: Collapsible tabbed/split tools & inspector pane (starts collapsed unless \`defaultRightCollapsed: false\`).
4. \`topbar\`: Compact header bar (\`data-zone="topbar"\`, \`data-side="left" | "right"\`, plus registered actions; auto-hidden when empty).
5. Transient \`popover\` / sub-views: On-demand overlays and drill-down views that keep permanent chrome uncluttered.

### \`shell:workbench\` Optional Service API

When \`const wb = ctx.get(serviceKey("shell:workbench"))\` is present:
- \`wb.activate(zone, id)\` — Focus/show panel \`id\` in \`zone\` (\`"left" | "center" | "right"\`), uncollapsing that side if needed.
- \`wb.openRightTab(id)\` — Uncollapse the right pane and activate tab \`id\`.
- \`wb.movePanel(id, zone)\` — Move a mounted panel to \`"left" | "center" | "right"\`.
- \`wb.toggleSplit(mode?)\` — Cycle or set right-pane split (\`"none" | "vertical" | "horizontal"\`).
- \`wb.toggleRail(side, force?)\` — Collapse/expand \`"left"\` or \`"right"\` rail (optional boolean \`force\`).
- \`wb.maximize(zone)\` — Maximize \`zone\` (\`"center" | "right" | null\`; \`null\` restores).
- \`wb.toggleMaximize(zone)\` — Toggle maximized state for \`"center" | "right"\`.
- \`wb.registerAction({ id, label, icon?, side?: "left" | "right", tooltip?, active?, badge?, onClick })\` — Register or update in place a quiet topbar button (returns \`() => void\` disposer).
- \`wb.registerLauncherItem({ id, label, group?, description?, onSelect })\` — Add an item to the right-pane \`+\` sub-launcher menu (returns \`() => void\` disposer).
- \`wb.openSubView(id, { mode?: "right" | "fullscreen" | "popover", anchor?, title?, content?, width?, onClose? })\` — Open a drill-down or floating sub-view for \`id\`.
- \`wb.openPopover({ id?, anchor?, title?, content, width?, onClose? })\` — Open an anchored popover overlay (\`content\`: string or \`HTMLElement\`, returns \`() => void\` disposer).
- \`wb.closePopover()\` — Close any open transient popover.
- \`wb.registerPanel({ id, title?, zone?, group?, order?, element, closeable?, onActivate? })\` — Programmatically register a panel element (returns \`() => void\` disposer).
- \`wb.getState()\` — Read \`{ leftWidth, rightWidth, leftCollapsed, rightCollapsed, splitMode, maximizedZone, activeCenterId, activeRightId, secondaryRightId, actions, popoverOpen, panels }\`.

### Safe Helpers, Cross-Panel Events & Built-In CSS Classes

- **UI, SVG & Event helpers**: \`import { el, svgEl, createPanelHead, createEmptyState, createErrorBanner, SHELL_EVENTS, emitShellEvent, onShellEvent } from "../substrate/ui.js";\` (never assign untrusted LLM/tool text to \`innerHTML\`).
- **Safe Markdown rendering**: \`import { renderMarkdown } from "../substrate/markdown.js";\`
- **Cross-panel events**: Dispatch or listen on \`window\` (via \`emitShellEvent\` / \`onShellEvent\`) for \`shell:select\` (\`{ source, title, item }\`), \`shell:form-submit\` (\`{ source, values }\`), \`shell:thread-refresh\`, \`shell:session-select\`, \`shell:beat-select\`, \`shell:approval-decision\`, \`shell:subtask-done\`, \`shell:notify\` (\`{ title, message?, tone? }\`), and \`shell:command\`.
- **Built-in utility classes** (\`theme.css\`): \`.shell-card\`, \`.btn\` (\`.primary\`, \`.secondary\`, \`.ghost\`, \`.danger\`, \`.sm\`), \`.input\`, \`.tag\` (\`.live\`, \`.warn\`, \`.info\`, \`.danger\`, \`.dark\`), \`.note\`, \`.mono\`, \`.umw-panel-head\`, \`.umw-panel-actions\`, \`.umw-kv-grid\`, \`.umw-kv-json\`, \`.umw-empty-state\`, \`.umw-error-banner\`, \`.umw-progress\`, \`.umw-pill-row\`.

### Zero-Reparenting Slot Invariant

Layouts keep mounted panels inside their permanent zone container and toggle visibility via \`data-wb-slot="hidden"\` (\`display: none !important\`) rather than removing/re-appending DOM nodes on tab switch or split toggle. Iframes, WebSockets, scroll positions, and text selections stay alive across switches.

### Core \`theme.css\` Tokens

Style panels with CSS custom properties so every host theme and \`design.md\` override applies automatically:
- Surfaces & borders: \`--bg\`, \`--bg-subtle\`, \`--surface\`, \`--border\`, \`--border-strong\`
- Ink: \`--ink\`, \`--ink-2\`, \`--ink-3\`
- Accent & actions: \`--action\`, \`--on-action\`, \`--accent\`
- Shape & typography: \`--r-sm\`, \`--r-md\`, \`--r-lg\`, \`--font-sans\`, \`--font-mono\``;

export const SHELL_LAYOUT_CONTRACT = `## Shell Layout Contract (ADR 0034)

### Built-In Layouts

The Shell ships three swappable layout components that share the same panel contract:
- \`workbench-layout\` — 3-rail IDE workbench (collapsible left rail, center stage, tabbed/split right pane, topbar actions, popovers/sub-views).
- \`bottom-dock-layout\` — Full-width main stage with a collapsible, vertically resizable bottom dock drawer.
- \`focus-layout\` — Distraction-free single-stage centered reader with a compact top pill switcher.

### Custom Layout Override (\`custom:layout\`)

Per **ADR 0034**, creating \`layout.js\` in the host's custom components directory (manifest id \`custom:layout\`) **automatically disables** the stock \`workbench-layout\` entry on the next manifest poll without editing any panel component.

### 4 Mandatory Layout Invariants

1. **Solo-page \`header.topbar\` guard**: Solo pages (\`/shell/solo/<id>/\`) render no \`header.topbar\`. A layout MUST check:
   \`\`\`js
   if (!document.querySelector("header.topbar") && !config?.forceMount) {
     return () => {};
   }
   \`\`\`
2. **\`MutationObserver\` adopt + removal**: Adopt existing \`shell:region\` children on mount and observe \`shell:region\` (\`{ childList: true }\`) for newly arriving panels, skipping \`data-workbench-ignore="true"\` and non-panel tags (\`STYLE\`, \`SCRIPT\`, \`LINK\`, \`TEMPLATE\`, \`DIALOG\`). Also observe zone containers so unmounted/reloaded panels are cleanly unregistered.
3. **CSS slot visibility without re-parenting**: Never detach and re-append panel elements when switching active tabs or splits. Keep them mounted in their zone container and hide inactive panels via CSS slot attributes (\`data-wb-slot="hidden"\` / \`display: none\`) so iframes, WebSockets, and scroll state survive.
4. **LIFO disposal back to \`shell:region\` + \`shell:workbench\` provision**: Provide \`ctx.provide(serviceKey("shell:workbench"), api)\` while active, and in the returned inverse disconnect all observers/listeners, remove layout chrome and body classes, clean slot attributes, and append adopted panel elements back into \`shell:region\`.`;

export interface ShellComponentValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

const ALLOWED_SPECIFIER_PREFIXES = [
  "./",
  "../",
  "/",
  "http://",
  "https://",
  "data:",
];

function isAllowedModuleSpecifier(specifier: string): boolean {
  return ALLOWED_SPECIFIER_PREFIXES.some((prefix) =>
    specifier.startsWith(prefix),
  );
}

/**
 * Strip JS comments while preserving string/template literals in `noComments`,
 * and also blanking string/template literal contents in `noCommentsOrStrings`.
 * Preserves character offsets and newlines so regex matching stays aligned.
 */
function stripCommentsPreservingOffsets(code: string): {
  noComments: string;
  noCommentsOrStrings: string;
} {
  const noCommentsChars: string[] = [];
  const noStringsChars: string[] = [];

  type Frame =
    | { kind: "string"; quote: "'" | '"' }
    | { kind: "template" }
    | { kind: "template-expr"; depth: number };

  const stack: Frame[] = [];
  const REGEX_PREV_KEYWORDS = new Set([
    "return",
    "case",
    "throw",
    "in",
    "of",
    "typeof",
    "void",
    "delete",
    "await",
    "yield",
    "else",
  ]);
  const REGEX_PREV_CHARS = "([,{;:?=!&|^~+-*%<>";
  let lastNonWsChar = "";
  let lastIdent = "";

  const pushBoth = (c1: string, c2: string) => {
    noCommentsChars.push(c1);
    noStringsChars.push(c2);
  };

  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    const top = stack[stack.length - 1];

    if (top?.kind === "string") {
      if (ch === "\\") {
        const esc = next ?? "";
        pushBoth(ch, " ");
        if (next !== undefined) {
          pushBoth(esc, esc === "\n" ? "\n" : " ");
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === top.quote) {
        stack.pop();
        pushBoth(ch, ch);
        lastNonWsChar = ch;
        lastIdent = "";
        i += 1;
        continue;
      }
      pushBoth(ch, ch === "\n" ? "\n" : " ");
      i += 1;
      continue;
    }

    if (top?.kind === "template") {
      if (ch === "\\") {
        const esc = next ?? "";
        pushBoth(ch, " ");
        if (next !== undefined) {
          pushBoth(esc, esc === "\n" ? "\n" : " ");
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === "`") {
        stack.pop();
        pushBoth(ch, ch);
        lastNonWsChar = "`";
        lastIdent = "";
        i += 1;
        continue;
      }
      if (ch === "$" && next === "{") {
        stack.push({ kind: "template-expr", depth: 1 });
        pushBoth("$", "$");
        pushBoth("{", "{");
        lastNonWsChar = "{";
        lastIdent = "";
        i += 2;
        continue;
      }
      pushBoth(ch, ch === "\n" ? "\n" : " ");
      i += 1;
      continue;
    }

    // Normal code (top is undefined or template-expr)
    if (ch === "/" && next === "/") {
      pushBoth(" ", " ");
      pushBoth(" ", " ");
      i += 2;
      while (i < code.length && code[i] !== "\n") {
        pushBoth(" ", " ");
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      pushBoth(" ", " ");
      pushBoth(" ", " ");
      i += 2;
      while (i < code.length) {
        if (code[i] === "*" && code[i + 1] === "/") {
          pushBoth(" ", " ");
          pushBoth(" ", " ");
          i += 2;
          break;
        }
        const c = code[i] === "\n" ? "\n" : " ";
        pushBoth(c, c);
        i += 1;
      }
      continue;
    }

    if (
      ch === "/" &&
      (lastNonWsChar === "" ||
        REGEX_PREV_CHARS.includes(lastNonWsChar) ||
        REGEX_PREV_KEYWORDS.has(lastIdent))
    ) {
      pushBoth("/", "/");
      i += 1;
      let inCharClass = false;
      while (i < code.length) {
        const rc = code[i];
        if (rc === "\n") break;
        if (rc === "\\") {
          const esc = code[i + 1] ?? "";
          pushBoth(rc, " ");
          if (code[i + 1] !== undefined && esc !== "\n") {
            pushBoth(esc, " ");
            i += 2;
            continue;
          }
          i += 1;
          continue;
        }
        if (rc === "[" && !inCharClass) {
          inCharClass = true;
          pushBoth(rc, " ");
          i += 1;
          continue;
        }
        if (rc === "]" && inCharClass) {
          inCharClass = false;
          pushBoth(rc, " ");
          i += 1;
          continue;
        }
        if (rc === "/" && !inCharClass) {
          pushBoth("/", "/");
          i += 1;
          break;
        }
        pushBoth(rc, " ");
        i += 1;
      }
      lastNonWsChar = "/";
      lastIdent = "";
      continue;
    }

    if (ch === "'" || ch === '"') {
      stack.push({ kind: "string", quote: ch });
      pushBoth(ch, ch);
      lastNonWsChar = ch;
      lastIdent = "";
      i += 1;
      continue;
    }

    if (ch === "`") {
      stack.push({ kind: "template" });
      pushBoth(ch, ch);
      lastNonWsChar = "`";
      lastIdent = "";
      i += 1;
      continue;
    }

    if (top?.kind === "template-expr") {
      if (ch === "{") top.depth += 1;
      else if (ch === "}") {
        top.depth -= 1;
        if (top.depth === 0) stack.pop();
      }
    }

    if (/[A-Za-z0-9_$]/.test(ch)) {
      const start = i;
      while (i < code.length && /[A-Za-z0-9_$]/.test(code[i])) {
        pushBoth(code[i], code[i]);
        i += 1;
      }
      lastIdent = code.slice(start, i);
      lastNonWsChar = lastIdent[lastIdent.length - 1] ?? "";
      continue;
    }

    if (!/\s/.test(ch)) {
      lastNonWsChar = ch;
      lastIdent = "";
    }

    pushBoth(ch, ch);
    i += 1;
  }

  return {
    noComments: noCommentsChars.join(""),
    noCommentsOrStrings: noStringsChars.join(""),
  };
}

/**
 * Validate a Shell component ESM source statically before writing/mounting.
 * Pure JS/RegExp with zero dependencies.
 */
export function validateShellComponentSource(
  name: string,
  code: string,
): ShellComponentValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const { noComments, noCommentsOrStrings } =
    stripCommentsPreservingOffsets(code);

  // 1. Check static `import ... from "..."`, `import "..."`, and `export ... from "..."`
  const importRe =
    /(?:^|[;\n\r{}])\s*(import)\s+(?:type\s+)?(?:[A-Za-z0-9_$,\s*{}]+?\s+from\s+)?(["'])([^"'\n\r]+)\2/g;
  for (const match of noComments.matchAll(importRe)) {
    const kwOffset = match[0].indexOf(match[1]);
    const kwIndex = (match.index ?? 0) + kwOffset;
    if (noCommentsOrStrings.slice(kwIndex, kwIndex + 6) !== "import") continue;
    const spec = match[3];
    if (!isAllowedModuleSpecifier(spec)) {
      errors.push(
        `Bare import specifier "${spec}" is not allowed in browser ESM shell components; use a relative path (e.g. "../substrate/index.js") or an explicit URL.`,
      );
    }
  }

  const exportFromRe =
    /(?:^|[;\n\r{}])\s*(export)\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z0-9_$]+)?|\{[A-Za-z0-9_$,\s]*\})\s+from\s+(["'])([^"'\n\r]+)\2/g;
  for (const match of noComments.matchAll(exportFromRe)) {
    const kwOffset = match[0].indexOf(match[1]);
    const kwIndex = (match.index ?? 0) + kwOffset;
    if (noCommentsOrStrings.slice(kwIndex, kwIndex + 6) !== "export") continue;
    const spec = match[3];
    if (!isAllowedModuleSpecifier(spec)) {
      errors.push(
        `Bare export specifier "${spec}" is not allowed in browser ESM shell components; use a relative path (e.g. "../substrate/index.js") or an explicit URL.`,
      );
    }
  }

  // 2. Check `inject: [...]` for `workbenchKey` or `serviceKey("shell:workbench")`
  const wbAliases = new Set<string>(["workbenchKey"]);
  const aliasRe =
    /(?:const|let|var)\s+([A-Za-z0-9_$]+)\s*=\s*serviceKey\s*\(\s*["'`]shell:workbench["'`]\s*\)/g;
  for (const match of noComments.matchAll(aliasRe)) {
    const idx = match.index ?? 0;
    if (/^(?:const|let|var)\b/.test(noCommentsOrStrings.slice(idx))) {
      wbAliases.add(match[1]);
    }
  }

  const injectRe = /\b(inject)\s*:\s*\[([\s\S]*?)\]/g;
  for (const match of noComments.matchAll(injectRe)) {
    const kwOffset = match[0].indexOf(match[1]);
    const kwIndex = (match.index ?? 0) + kwOffset;
    if (noCommentsOrStrings.slice(kwIndex, kwIndex + 6) !== "inject") continue;

    const injectBody = match[2];
    const hasInlineServiceKey =
      /\bserviceKey\s*\(\s*["'`]shell:workbench["'`]\s*\)/.test(injectBody);
    const hasAlias = [...wbAliases].some((alias) =>
      new RegExp(`\\b${alias.replace(/\$/g, "\\$")}\\b`).test(injectBody),
    );
    if (hasInlineServiceKey || hasAlias) {
      errors.push(
        `Do not include shell:workbench in inject (breaks /shell/solo/<id>/ and bare-grid hosts): remove workbenchKey from inject and read it optionally via ctx.get(workbenchKey).`,
      );
    }
  }

  // 3. Require `export default`
  const hasDefaultExport =
    /\bexport\s+default\b/.test(noCommentsOrStrings) ||
    /\bexport\s*\{[^}]*\bas\s+default\b/.test(noCommentsOrStrings);
  if (!hasDefaultExport) {
    errors.push(
      `Missing "export default" — shell components must default-export a ComponentSpec ({ name, inject, apply }).`,
    );
  }

  // 4. Layout warnings when authoring custom:layout (`layout` / `layout.js`)
  const normalizedName =
    name
      .trim()
      .split("/")
      .pop()
      ?.replace(/\.js$/, "") ?? "";
  if (normalizedName === "layout" || normalizedName === "custom:layout") {
    if (!/\bMutationObserver\b/.test(noCommentsOrStrings)) {
      warnings.push(
        `Custom layout ("custom:layout") disables built-in "workbench-layout" (ADR 0034), and this module lacks a MutationObserver to adopt shell:region panels and detect removals.`,
      );
    }
    if (!/header\.topbar/.test(noComments)) {
      warnings.push(
        `Custom layout ("custom:layout") disables built-in "workbench-layout" (ADR 0034), and this module lacks a "header.topbar" solo-page guard so /shell/solo/<id>/ pages stay unframed.`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
  };
}

const BUILTIN_LAYOUT_IDS = [
  "workbench-layout",
  "bottom-dock-layout",
  "focus-layout",
] as const;

/**
 * Build the dynamic `/shell/llms.txt` discovery & authoring contract document
 * reflecting the host's live component roster and active theme.
 */
export function buildShellLlmsTxt(options: {
  entries: ReadonlyArray<{ id: string; url: string; disabled?: boolean }>;
  themeName?: string;
  basePath?: string;
}): string {
  const enabled = options.entries.filter((e) => !e.disabled);
  const enabledIds = new Set(enabled.map((e) => e.id));

  let activeLayout = "bare-grid";
  if (enabledIds.has("custom:layout")) {
    activeLayout = "custom:layout";
  } else {
    const builtin = BUILTIN_LAYOUT_IDS.find((id) => enabledIds.has(id));
    if (builtin) activeLayout = builtin;
  }

  const builtInEntries = enabled.filter((e) => !e.id.startsWith("custom:"));
  const customEntries = enabled.filter((e) => e.id.startsWith("custom:"));
  const themeName = options.themeName ?? "habitats-light";
  const basePath = options.basePath ?? "/shell";

  const formatList = (
    items: ReadonlyArray<{ id: string; url: string }>,
  ): string =>
    items.length === 0
      ? "- (none)"
      : items.map((e) => `- \`${e.id}\` (${e.url})`).join("\n");

  return `# Umwelten Shell — Agent Authoring Contract

- **Base path**: \`${basePath}\`
- **Active layout**: \`${activeLayout}\`
- **Active theme**: \`${themeName}\`

### Enabled Built-In Components
${formatList(builtInEntries)}

### Enabled Custom Components
${formatList(customEntries)}

${SHELL_PANEL_CONTRACT}

${SHELL_LAYOUT_CONTRACT}
`;
}
