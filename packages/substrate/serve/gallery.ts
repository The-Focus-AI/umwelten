/**
 * Interactive Storybook-style Substrate Gallery server (`packages/substrate/serve/gallery.ts`).
 *
 * Host-agnostic & zero-dependency: takes `transpile` (esbuild transform in Node)
 * and serves:
 *   - `/`                       Interactive gallery UI (search sidebar, theme/density/viewport toolbar, config playground, manifest snippet & contract tab)
 *   - `/api/catalog`            JSON catalog + live `validateShellComponentSource()` results
 *   - `/preview/:id/shell/*`    Solo / component preview (also accepts `/preview/:id/:theme/:cfg/shell/*`)
 *   - `/demos/:demo/shell/*`    Full multi-panel workbench scenes (also accepts `/demos/:demo/:theme/shell/*`)
 *   - `/.../:id/.../api/*`      Realistic fixture JSON endpoints for interactive previewing
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SHELL_LAYOUT_CONTRACT,
  validateShellComponentSource,
  type ShellComponentValidationResult,
} from "../src/contract.js";
import { DENSITY_PRESETS, THEME_PRESETS } from "../src/theme.js";
import {
  createShellHandler,
  listShellComponents,
  resolveShellRequest,
  type BuiltInComponentRef,
  type ShellManifestEntry,
  type ShellServeOptions,
  type TranspileFn,
} from "./serve-shell.js";

export interface GalleryItemMeta {
  id: string;
  title: string;
  category:
    | "Design Language"
    | "Conversation & Agent"
    | "Data & Visualization"
    | "Chrome & Utilities"
    | "Workbench Demos";
  kind: "component" | "custom" | "demo";
  zone: "left" | "center" | "right" | "topbar" | "layout";
  description: string;
  eventsEmitted: string[];
  eventsConsumed: string[];
  defaultConfig: Record<string, unknown>;
}

const TOKENS_SPECIMEN_SOURCE = `/**
 * Substrate Gallery Specimen: Design Language & Tokens
 */
import { serviceKey } from "../substrate/index.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createErrorBanner,
  createPanelHead,
  el,
  emitShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const SWATCH_TOKENS = [
  ["--bg", "Canvas background"],
  ["--bg-subtle", "Subtle surface"],
  ["--surface", "Card surface"],
  ["--border", "Standard border"],
  ["--border-strong", "Strong border"],
  ["--ink", "Primary ink"],
  ["--ink-2", "Body ink"],
  ["--ink-3", "Muted ink"],
  ["--action", "Primary action"],
  ["--accent", "Accent highlight"],
  ["--live", "Live / success"],
  ["--warn", "Warning"],
  ["--info", "Informational"],
  ["--danger", "Danger / error"],
];

export default {
  name: "custom:tokens-specimen",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const title = config?.title || "Habitats & design.md Design Language";

    const card = el(
      "section",
      {
        className: "shell-card",
        style: "display:flex;flex-direction:column;gap:16px;",
        dataset: { component: "custom:tokens-specimen", zone: "center", title },
      },
      [
        createPanelHead({
          title,
          badge: { text: "v0.2 tokens", tone: "live" },
        }),
        el("p", {
          className: "note",
          text: "Switch themes or density in the gallery toolbar above to see every token, button, tag, banner, and typography specimen update live.",
        }),
      ],
    );

    const swatchGrid = el("div", { className: "umw-theme-colors" });
    for (const [token, label] of SWATCH_TOKENS) {
      swatchGrid.append(
        el("div", { className: "umw-theme-swatch", title: label }, [
          el("span", { text: token }),
          el("span", {
            style: \`width:18px;height:18px;border-radius:var(--r-sm);border:1px solid var(--border-strong);background:var(\${token});\`,
          }),
        ]),
      );
    }
    card.append(
      el("div", { className: "umw-theme-label", text: "Color Tokens" }),
      swatchGrid,
    );

    card.append(
      el("div", { className: "umw-theme-label", text: "Buttons & Controls" }),
      el("div", { className: "umw-pill-row" }, [
        el("button", { className: "btn primary", text: "Primary", attrs: { type: "button" } }),
        el("button", { className: "btn secondary", text: "Secondary", attrs: { type: "button" } }),
        el("button", { className: "btn ghost", text: "Ghost", attrs: { type: "button" } }),
        el("button", { className: "btn danger", text: "Danger", attrs: { type: "button" } }),
        el("button", {
          className: "btn secondary sm",
          text: "Small + Toast",
          attrs: { type: "button" },
          on: {
            click: () =>
              emitShellEvent(SHELL_EVENTS.NOTIFY, {
                title: "Design Language",
                message: "Triggered notification from tokens specimen.",
                tone: "info",
              }),
          },
        }),
      ]),
      el("input", {
        className: "input",
        attrs: { type: "text", value: "Standard .input field (supports Focus & Placeholder)" },
      }),
    );

    card.append(
      el("div", { className: "umw-theme-label", text: "Semantic Status Tags & Progress" }),
      el("div", { className: "umw-pill-row" }, [
        el("span", { className: "tag", text: "neutral" }),
        el("span", { className: "tag live", text: "live / pass" }),
        el("span", { className: "tag warn", text: "warn / review" }),
        el("span", { className: "tag info", text: "info / active" }),
        el("span", { className: "tag danger", text: "danger / error" }),
        el("span", { className: "tag dark", text: "dark pill" }),
      ]),
      el("div", { className: "umw-progress" }, [
        el("div", { className: "umw-progress-fill", style: "width:68%;" }),
      ]),
    );

    card.append(
      el("div", { className: "umw-theme-label", text: "Feedback & Structural Primitives" }),
      createErrorBanner({
        title: "Sample Error Banner (.umw-error-banner)",
        message: "mlx runner failed: missing embedding weight",
        actionLabel: "Recover",
        onAction: () =>
          emitShellEvent(SHELL_EVENTS.NOTIFY, {
            title: "Recovery clicked",
            message: "Error banner callback invoked cleanly.",
            tone: "live",
          }),
      }),
      createEmptyState({
        title: "Sample Empty State (.umw-empty-state)",
        description: "Consistent zero-data card shared across all Substrate panels.",
        actionLabel: "Refresh",
        onAction: () => {},
      }),
    );

    region.append(card);
    return () => card.remove();
  },
};
`;

const SAMPLE_BEATS = [
  {
    index: 1,
    prompt: "Add multi-thread SQLite persistence to serveAgent()",
    answer:
      "Added `/api/conversations` and `/api/chat/new` endpoints backed by `DurableAgent` conversation IDs. All runtime server tests pass.",
    status: "finished",
    quality: "satisfied",
    topicShift: false,
    toolCalls: ["edit_file", "vitest_run"],
    scores: { isOver: 0.93, topicShift: 0.05, openLoops: 0.07 },
  },
  {
    index: 2,
    prompt: "Now switch over and verify Ollama clef-flash on this poem",
    answer: "",
    error: "mlx runner failed: missing embedding weight: model.embed_tokens.weight",
    status: "waiting_on_agent",
    quality: "needs_work",
    topicShift: "CLI classifier",
    toolCalls: ["ollama_run"],
    scores: { isOver: 0.11, topicShift: 0.91, openLoops: 0.94 },
  },
  {
    index: 3,
    prompt: "Surface that error in Classifier Beats with a New thread button",
    answer:
      "Updated `loadLiveBeats()` to read `/api/state`, classify errored turns instead of skipping empty answers, and render `.umw-error-banner` with **New thread** recovery.",
    status: "finished",
    quality: "satisfied",
    topicShift: false,
    toolCalls: ["edit_file", "tsx_smoke"],
    scores: { isOver: 0.95, topicShift: 0.12, openLoops: 0.04 },
  },
];

export const GALLERY_CATALOG: GalleryItemMeta[] = [
  {
    id: "tokens-specimen",
    title: "Design Language & Tokens",
    category: "Design Language",
    kind: "custom",
    zone: "center",
    description:
      "Live swatches for all CSS variables, typography, buttons, inputs, status tags, progress bars, error banners, and empty states.",
    eventsEmitted: ["shell:notify"],
    eventsConsumed: [],
    defaultConfig: { title: "Habitats & design.md Design Language" },
  },
  {
    id: "thread-rail",
    title: "Thread Rail",
    category: "Conversation & Agent",
    kind: "component",
    zone: "left",
    description:
      "Unified left navigator grouping pinned threads, active/idle DurableAgent conversations, and historical sessions with search & +New.",
    eventsEmitted: ["shell:session-select", "shell:select", "shell:thread-refresh"],
    eventsConsumed: ["shell:thread-refresh", "shell:session-select"],
    defaultConfig: {
      title: "Threads",
      activeId: "t-main",
      actions: [{ id: "voice", label: "Voice conversation", badge: "live" }],
      threads: [
        { id: "t-voice", title: "Voice channel", subtitle: "gemini-3.8-live", status: "active", pinned: true },
        { id: "t-main", title: "Substrate building blocks", subtitle: "14 msgs · 1m ago", status: "running", unread: false },
        { id: "t-err", title: "Ollama MLX runner error", subtitle: "errored · 6m ago", status: "waiting_on_user", unread: true },
        { id: "t-old", title: "PR #603 release prep", subtitle: "8 msgs · 2h ago", status: "idle" },
      ],
      sessions: [
        { id: "claude-881", title: "claude · Fix CIMD OAuth loop", subtitle: "claude-code · 12 beats" },
        { id: "pi-204", title: "pi · Spec-verify drift pass", subtitle: "pi-jsonl · 9 beats" },
      ],
    },
  },
  {
    id: "chat",
    title: "Chat Composer",
    category: "Conversation & Agent",
    kind: "component",
    zone: "center",
    description:
      "Full streaming DurableAgent composer with tool execution cards, inline ui:// iframes, STT mic, and thread controls.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Chat", endpoint: "/api/state" },
  },
  {
    id: "transcript-view",
    title: "Transcript View",
    category: "Conversation & Agent",
    kind: "component",
    zone: "center",
    description:
      "Lightweight read-only beat stream with safe Markdown, tool pills, topic-shift dividers, and errored-turn banners.",
    eventsEmitted: ["shell:beat-select"],
    eventsConsumed: ["shell:beat-select", "shell:session-select"],
    defaultConfig: {
      title: "Session Transcript",
      sessionTitle: "Lab 39 · Live Diagnostics",
      beats: SAMPLE_BEATS,
    },
  },
  {
    id: "classifier-beats",
    title: "Classifier Beats",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description:
      "Fast System 1 SVG pulse strip, calibrated probability bars, auto-title, visible error banner + recovery button, and beat Q&A.",
    eventsEmitted: ["shell:beat-select", "shell:thread-refresh"],
    eventsConsumed: ["shell:beat-select"],
    defaultConfig: {
      title: "Classifier Beats",
      autoTitle: "SQLite Threads & Classifier Recovery",
      beats: SAMPLE_BEATS,
      lastError: "",
    },
  },
  {
    id: "approval-gate",
    title: "Approval Gate (HITL)",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description:
      "Human-in-the-loop confirmation queue for risky tool calls, external pushes, and shell mutations with reviewer notes & topbar badge.",
    eventsEmitted: ["shell:approval-decision", "shell:notify"],
    eventsConsumed: [],
    defaultConfig: {
      title: "Approvals",
      items: [
        {
          id: "ap-1",
          title: "Push branch & open GitHub PR",
          tool: "bash",
          risk: "high",
          status: "pending",
          summary: "Requires confirmation before running remote git push and gh pr create.",
          preview: "git push -u origin feat/substrate-components-and-gallery && gh pr create --base main",
        },
        {
          id: "ap-2",
          title: "Publish static artifact bundle",
          tool: "npx @the-focus-ai/artifacts",
          risk: "medium",
          status: "pending",
          summary: "Uploads gallery HTML summary to an unlisted artifacts.thefocus.ai URL.",
          preview: { target: "build/gallery-report.html", visibility: "unlisted" },
        },
        {
          id: "ap-3",
          title: "Run Vitest offline suite",
          tool: "pnpm test:run",
          risk: "low",
          status: "approved",
          note: "Auto-approved read-only verification",
        },
      ],
    },
  },
  {
    id: "beats",
    title: "Beats (Spec-Distill)",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description: "Legacy spec-distill beat timeline inspector backed by /api/beats.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Beats" },
  },
  {
    id: "traces",
    title: "Traces",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description: "Execution turn, span, and tool-call trace timeline backed by /api/traces.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Traces" },
  },
  {
    id: "workspace",
    title: "Workspace Files",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description: "File tree explorer and inline text editor wired to /api/files.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Workspace" },
  },
  {
    id: "terminal",
    title: "Terminal (xterm.js)",
    category: "Conversation & Agent",
    kind: "component",
    zone: "right",
    description: "Interactive xterm.js terminal emulator wired to WebSocket /api/terminal.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Terminal" },
  },
  {
    id: "kpi-strip",
    title: "KPI Strip",
    category: "Data & Visualization",
    kind: "component",
    zone: "center",
    description: "Responsive metric cards with deltas, semantic trend tags, and SVG sparklines.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {
      title: "Classifier & Runtime KPIs",
      items: [
        { label: "is_over acc", value: "100%", delta: "Brier 0.004", trend: "up", spark: [82, 88, 91, 96, 100, 100] },
        { label: "Decision latency", value: "278ms", delta: "-42ms", trend: "up", spark: [410, 390, 340, 310, 290, 278] },
        { label: "Local title speed", value: "1.87s", delta: "inkling-2-mini", trend: "flat", spark: [2.1, 1.9, 2.0, 1.85, 1.88, 1.87] },
        { label: "Built-in panels", value: "25", delta: "+8 new", trend: "up", spark: [12, 15, 17, 17, 21, 25] },
      ],
    },
  },
  {
    id: "chart-panel",
    title: "Chart Panel",
    category: "Data & Visualization",
    kind: "component",
    zone: "center",
    description: "Zero-dependency theme-aware SVG line, bar, and distribution charts with mode switcher.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {
      title: "Classifier Latency & Accuracy",
      subtitle: "Live SVG chart modes",
      type: "line",
      labels: ["T1", "T2", "T3", "T4", "T5", "T6"],
      series: [
        { name: "clef-flash (ms)", values: [298, 346, 207, 180, 242, 183] },
        { name: "p(shift) x100", values: [2, 22, 89, 82, 3, 94] },
      ],
    },
  },
  {
    id: "data-table",
    title: "Data Table",
    category: "Data & Visualization",
    kind: "component",
    zone: "center",
    description: "Filterable, sortable data grid with CSV export; emits `shell:select` to drive `detail-inspector`.",
    eventsEmitted: ["shell:select"],
    eventsConsumed: [],
    defaultConfig: {
      title: "Lab Evaluation Runs",
      exportCsv: true,
      columns: [
        { key: "id", label: "Fixture" },
        { key: "over", label: "Turn State" },
        { key: "shift", label: "p(shift)" },
        { key: "ms", label: "Latency (ms)" },
      ],
      rows: [
        { id: "oauth-cimd-done", over: "finished", shift: "0.02", ms: 298 },
        { id: "waiting-on-user-choice", over: "waiting_on_user", shift: "0.22", ms: 346 },
        { id: "topic-shift-to-recipe", over: "waiting_on_agent", shift: "0.94", ms: 319 },
        { id: "all-done-with-summary", over: "finished", shift: "0.04", ms: 342 },
      ],
    },
  },
  {
    id: "detail-inspector",
    title: "Detail Inspector",
    category: "Data & Visualization",
    kind: "component",
    zone: "right",
    description: "Key-value and raw JSON record inspector synced to `shell:select` events.",
    eventsEmitted: [],
    eventsConsumed: ["shell:select"],
    defaultConfig: {
      title: "Detail Inspector",
      initialSource: "gallery",
      initialItem: {
        fixture: "topic-shift-to-recipe",
        status: "waiting_on_agent",
        pShift: 0.94,
        title: "Fast weeknight miso salmon recipe",
        backend: "openrouter:cloudflare/clef-flash",
      },
    },
  },
  {
    id: "checklist-panel",
    title: "Checklist Panel",
    category: "Data & Visualization",
    kind: "component",
    zone: "right",
    description: "Plan & verification checklist with progress bar, status filter pills, and click-to-cycle states.",
    eventsEmitted: ["shell:select"],
    eventsConsumed: [],
    defaultConfig: {
      title: "Release Checklist",
      interactive: true,
      steps: [
        { id: "1", title: "Export shared UI & SVG helpers from ui.ts", status: "done" },
        { id: "2", title: "Build 8 cohesive built-in panels", status: "done" },
        { id: "3", title: "Update SKILL.md & .agents/skills/substrate", status: "done" },
        { id: "4", title: "Launch Substrate Gallery smoke harness", status: "in_progress" },
        { id: "5", title: "Run full CI parity checks", status: "pending" },
      ],
    },
  },
  {
    id: "diff-viewer",
    title: "Diff Viewer",
    category: "Data & Visualization",
    kind: "component",
    zone: "center",
    description: "Unified & side-by-side split patch viewer across changed files with Copy Patch.",
    eventsEmitted: ["shell:select"],
    eventsConsumed: [],
    defaultConfig: {
      title: "Workspace Diff",
      mode: "unified",
      files: [
        {
          path: "examples/39-classifier-beats/run.ts",
          additions: 4,
          deletions: 2,
          hunks: [
            {
              header: "@@ -899,5 +899,7 @@ POST /api/clf-beats/ask",
              lines: [
                { type: "ctx", oldNo: 900, newNo: 900, text: "if (!question || !Number.isFinite(beatIndex)) {" },
                { type: "del", oldNo: 902, text: "let beats: ExplorerBeat[] = [];" },
                { type: "add", newNo: 902, text: "let beats: ExplorerBeat[];" },
                { type: "ctx", oldNo: 903, newNo: 903, text: "if (source === \"live\") {" },
              ],
            },
          ],
        },
        {
          path: "packages/substrate/src/ui.ts",
          additions: 12,
          deletions: 0,
          hunks: [
            {
              header: "@@ -1,0 +1,12 @@",
              lines: [
                { type: "add", newNo: 1, text: "export const SHELL_EVENTS = {" },
                { type: "add", newNo: 2, text: "  SELECT: \"shell:select\"," },
                { type: "add", newNo: 3, text: "  NOTIFY: \"shell:notify\"," },
                { type: "add", newNo: 4, text: "} as const;" },
              ],
            },
          ],
        },
      ],
    },
  },
  {
    id: "activity-log",
    title: "Activity Log",
    category: "Data & Visualization",
    kind: "component",
    zone: "right",
    description: "Filterable structured event log; automatically records `shell:form-submit` submissions.",
    eventsEmitted: [],
    eventsConsumed: ["shell:form-submit"],
    defaultConfig: {
      title: "Activity Log",
      entries: [
        { ts: "13:52:01", level: "info", source: "classifier", message: "Scored beat #1 (is_over=0.93)" },
        { ts: "13:52:04", level: "warn", source: "classifier", message: "Detected topic shift (p=0.91)" },
        { ts: "13:52:07", level: "error", source: "ollama", message: "mlx runner failed: missing embedding weight" },
        { ts: "13:52:10", level: "info", source: "beats", message: "Recovered error banner with New thread action" },
      ],
    },
  },
  {
    id: "form-panel",
    title: "Form Panel",
    category: "Data & Visualization",
    kind: "component",
    zone: "right",
    description: "Schema-driven form generating inputs, selects, checkboxes, and `shell:form-submit` events.",
    eventsEmitted: ["shell:form-submit"],
    eventsConsumed: [],
    defaultConfig: {
      title: "Classifier Config",
      description: "Adjust submodel routing thresholds and submit.",
      submitLabel: "Save Policy",
      fields: [
        { name: "classifierModel", label: "Classifier Model", type: "text", defaultValue: "openrouter:cloudflare/clef-flash" },
        { name: "titleModel", label: "Title Submodel", type: "select", options: ["ollama:inkling-2-mini:latest", "faux-title:titler-1"], defaultValue: "ollama:inkling-2-mini:latest" },
        { name: "shiftThreshold", label: "Topic Shift Threshold", type: "number", defaultValue: 0.7 },
        { name: "autoRecover", label: "Auto-surface error banners", type: "checkbox", defaultValue: true },
      ],
    },
  },
  {
    id: "markdown-doc",
    title: "Markdown Doc",
    category: "Data & Visualization",
    kind: "component",
    zone: "center",
    description: "Safe Markdown reader with auto-extracted table of contents and Copy Markdown button.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {
      title: "Design Spec",
      markdown: `# Substrate Architecture

> **Zero-build browser ESM** — every panel loads directly with **zero bundler** and **LIFO teardown**.

## Zero-Build Modules

Plain browser modules loaded dynamically by \`Loader\` share a unified design system:

- Reactive services via \`serviceKey("shell:region")\` and \`serviceKey("shell:base")\`
- Safe DOM, SVG & event helpers from \`../substrate/ui.js\`
- GFM tables, lists, blockquotes, and code blocks via \`renderMarkdown()\`

## Component Contracts

| Panel | Zone | Events |
| :--- | :---: | :--- |
| **thread-rail** | \`left\` | \`shell:session-select\` |
| **classifier-beats** | \`right\` | \`shell:beat-select\` |
| **approval-gate** | \`right\` | \`shell:approval-decision\` |

---

## Quick Example

\`\`\`js
import { serviceKey } from "../substrate/index.js";
import { SHELL_EVENTS, createPanelHead, el, emitShellEvent } from "../substrate/ui.js";

const card = el("section", { className: "shell-card" }, [
  createPanelHead({ title: "Status", badge: { text: "live", tone: "live" } }),
]);
\`\`\``,
    },
  },
  {
    id: "command-palette",
    title: "Command Palette",
    category: "Chrome & Utilities",
    kind: "component",
    zone: "topbar",
    description: "Global Cmd+K / Ctrl+K launcher across custom commands & workbench panels + `shell:notify` toasts.",
    eventsEmitted: ["shell:command", "shell:notify"],
    eventsConsumed: ["shell:notify"],
    defaultConfig: {
      title: "Command Palette",
      commands: [
        { id: "new-thread", label: "Start New Thread", group: "Conversation", shortcut: "⌘N" },
        { id: "re-score", label: "Re-score Classifier Beats", group: "Diagnostics", shortcut: "⌘R" },
        { id: "toggle-theme", label: "Switch Theme Preset", group: "Appearance", shortcut: "⌘T" },
      ],
    },
  },
  {
    id: "theme-switcher",
    title: "Theme Switcher",
    category: "Chrome & Utilities",
    kind: "component",
    zone: "right",
    description: "Switch between the 5 built-in presets, 3 densities, or apply custom `design.md` CSS blocks live.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Theme & design.md" },
  },
  {
    id: "connections",
    title: "Connections (MCP / A2A)",
    category: "Chrome & Utilities",
    kind: "component",
    zone: "right",
    description: "Displays connected MCP tools, skills, and capabilities from `/api/servers`.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Connections" },
  },
  {
    id: "fleet-connections",
    title: "Fleet Connections",
    category: "Chrome & Utilities",
    kind: "component",
    zone: "left",
    description: "Multi-agent fleet switcher displaying remote agent health and endpoints.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: { title: "Fleet Nodes", endpoint: "../api/fleet", itemsKey: "nodes" },
  },
  {
    id: "agent-workbench",
    title: "Agent Workbench (3-Rail)",
    category: "Workbench Demos",
    kind: "demo",
    zone: "layout",
    description: "Full 3-rail workspace composing `thread-rail`, `chat`, `transcript-view`, `classifier-beats`, `approval-gate`, `checklist-panel`, `command-palette`, and `theme-switcher`.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {},
  },
  {
    id: "review-studio",
    title: "Code & Spec Review Studio",
    category: "Workbench Demos",
    kind: "demo",
    zone: "layout",
    description: "PR review composition with `diff-viewer`, `chart-panel`, `checklist-panel`, `approval-gate`, `activity-log`, and `command-palette`.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {},
  },
  {
    id: "data-ops",
    title: "Data Ops (`bottom-dock-layout`)",
    category: "Workbench Demos",
    kind: "demo",
    zone: "layout",
    description: "Metric and table operations on `bottom-dock-layout` combining `kpi-strip`, `chart-panel`, `data-table`, `detail-inspector`, `form-panel`, and `activity-log`.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {},
  },
  {
    id: "focus-reader",
    title: "Focus Reader (`focus-layout`)",
    category: "Workbench Demos",
    kind: "demo",
    zone: "layout",
    description: "Distraction-free single-stage reader (`focus-layout`) hosting `markdown-doc`, `transcript-view`, `diff-viewer`, and `theme-switcher`.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {},
  },
  {
    id: "all-components",
    title: "All Built-Ins Showcase",
    category: "Workbench Demos",
    kind: "demo",
    zone: "layout",
    description: "Every built-in panel + `tokens-specimen` mounted simultaneously across left, center, right, and topbar chrome.",
    eventsEmitted: [],
    eventsConsumed: [],
    defaultConfig: {},
  },
];

function decodeConfigToken(token: string | undefined): Record<string, unknown> | undefined {
  if (!token || token === "_") return undefined;
  try {
    const json = Buffer.from(token, "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function defaultSubstrateRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(here, "substrate", "shell"))) return join(here, "substrate");
  if (existsSync(join(here, "..", "substrate", "shell"))) return resolve(here, "..", "substrate");
  return resolve(here, "..");
}

function buildConfigFor(
  id: string,
  override?: Record<string, unknown>,
): Record<string, unknown> {
  const item = GALLERY_CATALOG.find((c) => c.id === id);
  return { ...(item?.defaultConfig ?? {}), ...(override ?? {}) };
}

function buildDemoBuiltIns(demoId: string): BuiltInComponentRef[] {
  const pick = (ids: string[]): BuiltInComponentRef[] =>
    ids.map((id) => ({ id, config: buildConfigFor(id) }));

  switch (demoId) {
    case "agent-workbench":
      return [
        {
          id: "workbench-layout",
          config: { defaultLeftCollapsed: false, defaultRightCollapsed: false, leftTitle: "Agent Threads" },
        },
        ...pick([
          "thread-rail",
          "chat",
          "transcript-view",
          "classifier-beats",
          "approval-gate",
          "checklist-panel",
          "command-palette",
          "theme-switcher",
        ]),
      ];
    case "review-studio":
      return [
        {
          id: "workbench-layout",
          config: { defaultLeftCollapsed: true, defaultRightCollapsed: false, leftTitle: "Review Studio" },
        },
        ...pick([
          "diff-viewer",
          "chart-panel",
          "checklist-panel",
          "approval-gate",
          "activity-log",
          "command-palette",
        ]),
      ];
    case "data-ops":
      return [
        "bottom-dock-layout",
        ...pick([
          "kpi-strip",
          "chart-panel",
          "data-table",
          "detail-inspector",
          "form-panel",
          "activity-log",
        ]),
      ];
    case "focus-reader":
      return [
        "focus-layout",
        ...pick(["markdown-doc", "transcript-view", "diff-viewer", "theme-switcher"]),
      ];
    case "all-components":
    default:
      return [
        {
          id: "workbench-layout",
          config: { defaultLeftCollapsed: false, defaultRightCollapsed: false, leftTitle: "All Built-Ins" },
        },
        ...pick(
          GALLERY_CATALOG.filter((c) => c.kind === "component").map((c) => c.id),
        ),
      ];
  }
}

const MOCK_FILES: Record<string, string> = {
  "README.md": "# Substrate Gallery Workspace\n\nAll 25 built-in shell components styled with Habitats & `design.md` tokens.\n",
  "design.md": "# Design System\n\n- Crisp contrast, square or soft tokens via `:root`.\n",
  "packages/substrate/src/ui.ts": "export const SHELL_EVENTS = {\n  SELECT: \"shell:select\",\n  NOTIFY: \"shell:notify\",\n} as const;\n",
};

function mockApiResponse(apiRel: string, reqUrl: URL): { status: number; body: unknown } {
  const now = Date.now();
  if (apiRel === "state") {
    return {
      status: 200,
      body: {
        agent: "gallery-agent",
        model: "openrouter:cloudflare/clef-flash",
        busy: false,
        conversationId: "conv-1",
        conversations: [
          { id: "conv-1", title: "Gallery Demo Thread" },
        ],
        messages: [
          {
            id: "m1",
            role: "user",
            text: "Show me the new Substrate building blocks.",
            createdAt: new Date(now - 90_000).toISOString(),
          },
          {
            id: "m2",
            role: "assistant",
            text:
              "Mounted `thread-rail`, `transcript-view`, `classifier-beats`, `approval-gate`, `diff-viewer`, `chart-panel`, `checklist-panel`, and `command-palette`.",
            createdAt: new Date(now - 60_000).toISOString(),
          },
        ],
        approvals: [],
      },
    };
  }
  if (apiRel === "beats") {
    return {
      status: 200,
      body: {
        beats: [
          {
            index: 0,
            state: "finished",
            prompt: "Audit invoice Parquet manifest and summarize unpaid balances.",
            response: "Verified 6 datasets; 2 overdue invoices ($4,250.00 total) flagged.",
            totalCostUsd: 0.00142,
          },
          {
            index: 1,
            state: "finished",
            prompt: "Check CSS contrast across built-in themes.",
            response: "Cream #F3F1EA on Ink #0E1014 passes WCAG AAA contrast (16.8:1).",
            totalCostUsd: 0.00091,
          },
        ],
        lenses: [
          {
            beatIndex: 0,
            questions: [
              {
                question: "Which invoice is oldest?",
                answer: "Northwind Foundry — Invoice #INV-1042 (19 days past due).",
              },
            ],
          },
        ],
      },
    };
  }
  if (apiRel === "traces") {
    return {
      status: 200,
      body: {
        traces: [
          {
            id: "tr-101",
            createdAt: new Date(now - 45_000).toISOString(),
            endUser: "gallery-agent",
            model: "openrouter:cloudflare/clef-flash",
            supplier: "openrouter",
            inputTokens: 482,
            outputTokens: 64,
            chargeMicrodollars: 28,
            latencyMs: 248,
            status: "ok",
            task: "pi_classify(is_over, topic_shift)",
          },
          {
            id: "tr-102",
            createdAt: new Date(now - 32_000).toISOString(),
            endUser: "gallery-agent",
            model: "google:gemini-2.5-flash",
            supplier: "google-ai",
            inputTokens: 1240,
            outputTokens: 318,
            chargeMicrodollars: 145,
            latencyMs: 612,
            status: "ok",
            task: "durable_agent_turn",
          },
          {
            id: "tr-103",
            createdAt: new Date(now - 18_000).toISOString(),
            endUser: "titler",
            model: "ollama:inkling-2-mini:latest",
            supplier: "ollama-local",
            inputTokens: 210,
            outputTokens: 11,
            chargeMicrodollars: 0,
            latencyMs: 1180,
            status: "ok",
            task: "auto_title",
          },
          {
            id: "tr-104",
            createdAt: new Date(now - 6_000).toISOString(),
            endUser: "gallery-agent",
            model: "ollama:clef-flash",
            supplier: "ollama-mlx",
            inputTokens: 185,
            outputTokens: 0,
            chargeMicrodollars: 0,
            latencyMs: 92,
            status: "error",
            error: "mlx runner failed: missing embedding weight: model.embed_tokens.weight",
          },
        ],
      },
    };
  }
  if (apiRel === "audit") {
    return {
      status: 200,
      body: {
        entries: [
          {
            id: "aud-1",
            timestamp: new Date(now - 45_000).toISOString(),
            method: "POST",
            host: "openrouter.ai",
            credential: "OPENROUTER_API_KEY",
            decision: "allowed",
            statusCode: 200,
          },
          {
            id: "aud-2",
            timestamp: new Date(now - 32_000).toISOString(),
            method: "POST",
            host: "generativelanguage.googleapis.com",
            credential: "GEMINI_API_KEY",
            decision: "allowed",
            statusCode: 200,
          },
          {
            id: "aud-3",
            timestamp: new Date(now - 10_000).toISOString(),
            method: "GET",
            host: "169.254.169.254",
            credential: "none",
            decision: "blocked",
            statusCode: 403,
          },
        ],
      },
    };
  }
  if (apiRel === "workspace") {
    return {
      status: 200,
      body: {
        configured: true,
        branch: "feat/substrate-components-and-gallery",
        dirty: true,
        readOnly: false,
        root: "/workspace/umwelten",
        modified: [{ status: "M", path: "packages/substrate/src/markdown.ts" }],
        commits: [
          { shortHash: "b9fe012", subject: "upgrade pi-* to 1.8.0, add pi-classify & Labs 36-39" },
        ],
        findings: "# Workspace Notes\n\n- Token-driven panels adapt across all 5 theme presets.\n",
      },
    };
  }
  if (apiRel === "workspace/files" || apiRel === "files") {
    return {
      status: 200,
      body: { files: Object.keys(MOCK_FILES).sort() },
    };
  }
  if (apiRel === "workspace/file") {
    const filePath = reqUrl.searchParams.get("path") || "";
    if (filePath in MOCK_FILES) {
      return { status: 200, body: { path: filePath, content: MOCK_FILES[filePath] } };
    }
    return { status: 404, body: { error: "File not found" } };
  }
  if (apiRel === "workspace/git/diff") {
    return {
      status: 200,
      body: {
        diff: "--- a/packages/substrate/src/markdown.ts\n+++ b/packages/substrate/src/markdown.ts\n@@ -142 +142 @@\n+  root.className = \"umw-md\";",
      },
    };
  }
  if (apiRel === "servers") {
    return {
      status: 200,
      body: {
        servers: [
          {
            label: "github-mcp",
            kind: "mcp",
            url: "http://127.0.0.1:7480/mcp",
            status: "connected",
            tools: [
              { name: "pr_review", description: "Inspect pull request diffs and CI status" },
              { name: "issue_list", description: "List ready-for-agent repository issues" },
            ],
          },
          {
            label: "analyst-a2a",
            kind: "a2a",
            url: "http://127.0.0.1:7420/agents/analyst",
            status: "connected",
            a2aSkills: [
              { id: "classify-beats", name: "Classify Beats", description: "Run System 1 classifier over turns" },
            ],
          },
        ],
        pending: [],
      },
    };
  }
  if (apiRel === "fleet") {
    return {
      status: 200,
      body: {
        nodes: [
          {
            id: "local",
            displayName: "Local Workbench",
            connected: true,
            connectedAt: new Date(now - 120_000).toISOString(),
            inFlight: 1,
            agents: ["gallery-agent", "voice-edge"],
          },
          {
            id: "staging-iad",
            displayName: "Staging Node (iad)",
            connected: false,
            lastDisconnectAt: new Date(now - 3600_000).toISOString(),
            lastDisconnectReason: "idle",
          },
        ],
      },
    };
  }
  if (apiRel === "chat/new") {
    return { status: 200, body: { ok: true, conversationId: "conv-2" } };
  }
  return { status: 200, body: { ok: true } };
}

function galleryIndexHtml(): string {
  const presetsJson = JSON.stringify(Object.keys(THEME_PRESETS));
  const densitiesJson = JSON.stringify(Object.keys(DENSITY_PRESETS));
  const layoutContractJson = JSON.stringify(SHELL_LAYOUT_CONTRACT);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Substrate Gallery — @umwelten/substrate</title>
<link rel="stylesheet" href="/preview/tokens-specimen/shell/theme.css">
<style>
  html, body { height: 100%; margin: 0; overflow: hidden; }
  .gal-app {
    display: grid;
    grid-template-columns: 270px 1fr;
    grid-template-rows: 52px 1fr auto;
    height: 100vh;
    background: var(--bg);
    color: var(--ink);
  }
  .gal-top {
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 0 14px;
    border-bottom: var(--border-w) solid var(--border);
    background: var(--surface);
  }
  .gal-brand {
    display: flex;
    align-items: center;
    gap: 8px;
    font-family: var(--font-display);
    font-weight: 600;
    font-size: var(--text-base);
  }
  .gal-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .gal-side {
    grid-row: 2 / 4;
    border-right: var(--border-w) solid var(--border);
    background: var(--surface);
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .gal-side-search {
    padding: 10px;
    border-bottom: 1px solid var(--border);
  }
  .gal-side-list {
    flex: 1;
    overflow-y: auto;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .gal-cat-title {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--ink-3);
    text-transform: var(--label-transform);
    letter-spacing: var(--label-tracking);
    margin-bottom: 4px;
  }
  .gal-nav-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    width: 100%;
    padding: 6px 9px;
    border: var(--border-w) solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: var(--text-sm);
    cursor: pointer;
    text-align: left;
  }
  .gal-nav-item:hover { background: var(--bg-subtle); border-color: var(--border); }
  .gal-nav-item[aria-current="true"] {
    background: var(--action);
    color: var(--on-action);
    border-color: var(--action);
  }
  .gal-stage {
    min-height: 0;
    background: var(--bg-subtle);
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: stretch;
    padding: 12px;
    overflow: hidden;
  }
  .gal-frame-wrap {
    width: 100%;
    height: 100%;
    border: var(--border-w) solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg);
    overflow: hidden;
    transition: width 160ms ease;
    box-shadow: var(--shadow-sm);
  }
  .gal-frame {
    width: 100%;
    height: 100%;
    border: 0;
    display: block;
    background: var(--bg);
  }
  .gal-drawer {
    border-top: var(--border-w) solid var(--border);
    background: var(--surface);
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .gal-drawer-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .gal-drawer-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 220px;
    overflow-y: auto;
  }
  .gal-textarea {
    width: 100%;
    min-height: 120px;
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    padding: 8px 10px;
    border: var(--border-w) solid var(--border);
    border-radius: var(--r-md);
    background: var(--bg-subtle);
    color: var(--ink);
  }
</style>
</head>
<body>
<div class="gal-app">
  <header class="gal-top">
    <div class="gal-brand">
      <span>Substrate Gallery</span>
      <span id="gal-count" class="tag live">loading</span>
    </div>
    <div class="gal-controls">
      <select id="gal-theme" class="input" style="height:30px;padding:2px 8px;width:auto;" aria-label="Theme preset"></select>
      <select id="gal-density" class="input" style="height:30px;padding:2px 8px;width:auto;" aria-label="Density preset"></select>
      <div class="umw-pill-row" id="gal-widths">
        <button type="button" class="btn secondary sm umw-theme-pill" data-w="375px">375px</button>
        <button type="button" class="btn secondary sm umw-theme-pill" data-w="640px">640px</button>
        <button type="button" class="btn secondary sm umw-theme-pill" data-w="960px">960px</button>
        <button type="button" class="btn secondary sm umw-theme-pill" data-w="100%" aria-pressed="true">100%</button>
      </div>
      <a id="gal-open-solo" class="btn secondary sm" target="_blank" rel="noopener">Open Solo ↗</a>
    </div>
  </header>

  <aside class="gal-side">
    <div class="gal-side-search">
      <input id="gal-search" class="input" type="search" placeholder="Filter 25+ panels & demos..." aria-label="Filter gallery items">
    </div>
    <nav id="gal-nav" class="gal-side-list"></nav>
  </aside>

  <main class="gal-stage">
    <div id="gal-frame-wrap" class="gal-frame-wrap" style="width:100%;">
      <iframe id="gal-frame" class="gal-frame" title="Substrate component preview"></iframe>
    </div>
  </main>

  <section class="gal-drawer">
    <div class="gal-drawer-bar">
      <div style="display:flex;align-items:center;gap:8px;min-width:0;">
        <strong id="gal-active-title"></strong>
        <span id="gal-active-zone" class="tag info"></span>
        <span id="gal-active-valid" class="tag live">contract ok</span>
      </div>
      <div class="umw-pill-row">
        <button type="button" class="btn secondary sm umw-theme-pill" data-tab="config" aria-pressed="true">Config Playground</button>
        <button type="button" class="btn secondary sm umw-theme-pill" data-tab="snippet" aria-pressed="false">Manifest Snippet</button>
        <button type="button" class="btn secondary sm umw-theme-pill" data-tab="contract" aria-pressed="false">Contract & Events</button>
        <button type="button" id="gal-toggle-drawer" class="btn ghost sm">Collapse</button>
      </div>
    </div>
    <div id="gal-drawer-body" class="gal-drawer-body"></div>
  </section>
</div>
<script type="module">
  const THEMES = ${presetsJson};
  const DENSITIES = ${densitiesJson};
  const LAYOUT_CONTRACT = ${layoutContractJson};

  const state = {
    items: [],
    validations: {},
    selectedId: new URLSearchParams(location.search).get("id") || "tokens-specimen",
    theme: "habitats-light",
    density: "comfortable",
    width: "100%",
    query: "",
    tab: "config",
    drawerOpen: true,
    cfgText: "{}",
    cfgToken: "_",
  };

  const themeSelect = document.getElementById("gal-theme");
  const densitySelect = document.getElementById("gal-density");
  for (const t of THEMES) {
    const opt = document.createElement("option");
    opt.value = t;
    opt.textContent = "theme: " + t;
    themeSelect.append(opt);
  }
  for (const d of DENSITIES) {
    const opt = document.createElement("option");
    opt.value = d;
    opt.textContent = "density: " + d;
    densitySelect.append(opt);
  }

  function encodeB64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  }

  function activeItem() {
    return state.items.find((x) => x.id === state.selectedId) || state.items[0];
  }

  function previewUrl() {
    const item = activeItem();
    if (!item) return "about:blank";
    if (item.kind === "demo") {
      return "/demos/" + encodeURIComponent(item.id) + "/" + encodeURIComponent(state.theme) + "/shell/";
    }
    return "/preview/" + encodeURIComponent(item.id) + "/" + encodeURIComponent(state.theme) + "/" + state.cfgToken + "/shell/solo/" + encodeURIComponent(item.id) + "/";
  }

  function applyDensityToFrame() {
    const frame = document.getElementById("gal-frame");
    try {
      const doc = frame.contentDocument;
      if (doc && doc.documentElement) {
        doc.documentElement.dataset.density = state.density;
        doc.documentElement.dataset.theme = state.theme;
      }
    } catch {}
  }

  document.getElementById("gal-frame").addEventListener("load", applyDensityToFrame);

  function renderNav() {
    const nav = document.getElementById("gal-nav");
    nav.textContent = "";
    const q = state.query.trim().toLowerCase();
    const groups = new Map();
    for (const item of state.items) {
      if (q && !(item.id + " " + item.title + " " + item.description + " " + item.category).toLowerCase().includes(q)) continue;
      if (!groups.has(item.category)) groups.set(item.category, []);
      groups.get(item.category).push(item);
    }
    for (const [cat, list] of groups) {
      const sec = document.createElement("div");
      const h = document.createElement("div");
      h.className = "gal-cat-title";
      h.textContent = cat + " (" + list.length + ")";
      sec.append(h);
      for (const item of list) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "gal-nav-item";
        if (item.id === state.selectedId) btn.setAttribute("aria-current", "true");
        const span = document.createElement("span");
        span.textContent = item.title;
        const zone = document.createElement("span");
        zone.className = "tag mono";
        zone.textContent = item.zone;
        btn.append(span, zone);
        btn.onclick = () => selectItem(item.id);
        sec.append(btn);
      }
      nav.append(sec);
    }
  }

  function renderDrawer() {
    const item = activeItem();
    if (!item) return;
    document.getElementById("gal-active-title").textContent = item.title + " (" + item.id + ")";
    document.getElementById("gal-active-zone").textContent = "zone: " + item.zone;
    const valid = state.validations[item.id];
    const vEl = document.getElementById("gal-active-valid");
    if (valid && !valid.ok) {
      vEl.className = "tag danger";
      vEl.textContent = "contract errors: " + valid.errors.length;
    } else {
      vEl.className = "tag live";
      vEl.textContent = item.kind === "demo" ? "demo scene" : "contract ok";
    }

    const body = document.getElementById("gal-drawer-body");
    body.hidden = !state.drawerOpen;
    body.textContent = "";
    if (!state.drawerOpen) return;

    if (state.tab === "config") {
      const ta = document.createElement("textarea");
      ta.className = "gal-textarea";
      ta.value = state.cfgText;
      const errNote = document.createElement("div");
      errNote.className = "note";
      errNote.textContent = item.description;
      const row = document.createElement("div");
      row.className = "umw-pill-row";
      const applyBtn = document.createElement("button");
      applyBtn.type = "button";
      applyBtn.className = "btn primary sm";
      applyBtn.textContent = "Apply Config";
      applyBtn.onclick = () => {
        try {
          JSON.parse(ta.value);
          state.cfgText = ta.value;
          state.cfgToken = encodeB64Url(ta.value);
          updateFrame();
        } catch (err) {
          errNote.textContent = "Invalid JSON: " + err.message;
        }
      };
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "btn secondary sm";
      resetBtn.textContent = "Reset Default";
      resetBtn.onclick = () => {
        state.cfgText = JSON.stringify(item.defaultConfig || {}, null, 2);
        state.cfgToken = "_";
        renderDrawer();
        updateFrame();
      };
      row.append(applyBtn, resetBtn, errNote);
      body.append(ta, row);
    } else if (state.tab === "snippet") {
      const pre = document.createElement("pre");
      pre.className = "umw-kv-json";
      const snippet = item.kind === "demo"
        ? "// Demo composition: " + item.id + "\\n// Layout & panels auto-assembled via createShellHandler()"
        : "serveAgent({\\n  shell: {\\n    theme: " + JSON.stringify(state.theme) + ",\\n    builtInComponents: [\\n      \\"workbench-layout\\",\\n      { id: " + JSON.stringify(item.id) + ", config: " + state.cfgText.replace(/\\n/g, "\\n      ") + " },\\n    ],\\n  },\\n});";
      pre.textContent = snippet;
      body.append(pre);
    } else {
      const dl = document.createElement("dl");
      dl.className = "umw-kv-grid";
      const rows = [
        ["Zone", item.zone],
        ["Emits", item.eventsEmitted.length ? item.eventsEmitted.join(", ") : "(none)"],
        ["Consumes", item.eventsConsumed.length ? item.eventsConsumed.join(", ") : "(none)"],
        ["Description", item.description],
      ];
      for (const [k, v] of rows) {
        const dt = document.createElement("dt");
        dt.textContent = k;
        const dd = document.createElement("dd");
        dd.className = "mono";
        dd.textContent = v;
        dl.append(dt, dd);
      }
      body.append(dl);
      if (item.kind === "demo") {
        const pre = document.createElement("pre");
        pre.className = "umw-kv-json";
        pre.textContent = LAYOUT_CONTRACT;
        body.append(pre);
      }
    }
  }

  function updateFrame() {
    const url = previewUrl();
    document.getElementById("gal-frame").src = url;
    document.getElementById("gal-open-solo").href = url;
  }

  function selectItem(id) {
    state.selectedId = id;
    const item = activeItem();
    state.cfgText = JSON.stringify(item?.defaultConfig || {}, null, 2);
    state.cfgToken = "_";
    const u = new URL(location.href);
    u.searchParams.set("id", id);
    history.replaceState(null, "", u);
    renderNav();
    renderDrawer();
    updateFrame();
  }

  themeSelect.onchange = () => {
    state.theme = themeSelect.value;
    document.documentElement.dataset.theme = state.theme;
    const link = document.querySelector('link[rel="stylesheet"]');
    if (link) link.href = "/preview/tokens-specimen/" + encodeURIComponent(state.theme) + "/_/shell/theme.css";
    updateFrame();
  };
  densitySelect.onchange = () => {
    state.density = densitySelect.value;
    document.documentElement.dataset.density = state.density;
    applyDensityToFrame();
  };
  document.getElementById("gal-search").oninput = (ev) => {
    state.query = ev.target.value;
    renderNav();
  };
  document.getElementById("gal-widths").onclick = (ev) => {
    const btn = ev.target.closest("button[data-w]");
    if (!btn) return;
    state.width = btn.dataset.w;
    document.getElementById("gal-frame-wrap").style.width = state.width;
    for (const b of document.querySelectorAll("#gal-widths button")) {
      b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    }
  };
  document.querySelector(".gal-drawer").onclick = (ev) => {
    const btn = ev.target.closest("button[data-tab]");
    if (!btn) return;
    state.tab = btn.dataset.tab;
    for (const b of document.querySelectorAll("button[data-tab]")) {
      b.setAttribute("aria-pressed", b === btn ? "true" : "false");
    }
    renderDrawer();
  };
  document.getElementById("gal-toggle-drawer").onclick = (ev) => {
    state.drawerOpen = !state.drawerOpen;
    ev.target.textContent = state.drawerOpen ? "Collapse" : "Expand";
    renderDrawer();
  };

  const res = await fetch("/api/catalog");
  const data = await res.json();
  state.items = data.items || [];
  state.validations = data.validations || {};
  document.getElementById("gal-count").textContent = state.items.length + " entries";
  selectItem(state.selectedId);
</script>
</body>
</html>`;
}

export interface GalleryOptions {
  transpile: TranspileFn;
  substrateRoot?: string;
}

export function createGalleryHandler(
  options: GalleryOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<boolean> {
  const substrateRoot = options.substrateRoot ?? defaultSubstrateRoot();
  const shellDir = join(substrateRoot, "shell");

  async function validateAll(): Promise<
    Record<string, ShellComponentValidationResult>
  > {
    const out: Record<string, ShellComponentValidationResult> = {};
    out["tokens-specimen"] = validateShellComponentSource(
      "custom:tokens-specimen",
      TOKENS_SPECIMEN_SOURCE,
    );
    try {
      const files = (await readdir(join(shellDir, "components"))).filter((f) =>
        f.endsWith(".js"),
      );
      for (const file of files) {
        const id = file.replace(/\.js$/, "");
        const src = await readFile(join(shellDir, "components", file), "utf8");
        out[id] = validateShellComponentSource(id, src);
      }
    } catch {
      // ignore missing dir
    }
    return out;
  }

  return async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = reqUrl.pathname;

    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(galleryIndexHtml());
      return true;
    }

    if (pathname === "/api/catalog") {
      const validations = await validateAll();
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(
        JSON.stringify(
          {
            items: GALLERY_CATALOG,
            themes: Object.keys(THEME_PRESETS),
            densities: Object.keys(DENSITY_PRESETS),
            validations,
          },
          null,
          2,
        ),
      );
      return true;
    }

    // Check `/.../api/*` fixture requests anywhere under `/preview/*` or `/demos/*`
    const apiIdx = pathname.indexOf("/api/");
    if (
      apiIdx !== -1 &&
      (pathname.startsWith("/preview/") || pathname.startsWith("/demos/"))
    ) {
      const apiRel = pathname.slice(apiIdx + 5);
      const mock = mockApiResponse(apiRel, reqUrl);
      res.writeHead(mock.status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(mock.body));
      return true;
    }

    // Serve custom tokens-specimen module at `./custom/tokens-specimen.js`
    if (
      pathname.endsWith("/shell/custom/tokens-specimen.js") ||
      pathname.endsWith("/shell/components/tokens-specimen.js")
    ) {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(TOKENS_SPECIMEN_SOURCE);
      return true;
    }

    // `/preview/<id>/<theme>/<cfg>/shell/*` OR `/preview/<id>/shell/*`
    if (pathname.startsWith("/preview/")) {
      const parts = pathname.split("/").filter(Boolean); // ["preview", id, ...]
      const shellIdx = parts.indexOf("shell");
      if (shellIdx >= 2) {
        const id = decodeURIComponent(parts[1]);
        const theme =
          shellIdx >= 3
            ? decodeURIComponent(parts[2])
            : reqUrl.searchParams.get("theme") || "habitats-light";
        const cfgToken =
          shellIdx >= 4 ? decodeURIComponent(parts[3]) : reqUrl.searchParams.get("cfg") || undefined;
        const prefix = "/" + parts.slice(0, shellIdx + 1).join("/");
        const override = decodeConfigToken(cfgToken);
        const mergedCfg = buildConfigFor(id, override);

        const extraEntries: ShellManifestEntry[] =
          id === "tokens-specimen"
            ? [
                {
                  id: "tokens-specimen",
                  url: "./custom/tokens-specimen.js",
                  config: mergedCfg,
                },
              ]
            : [];

        const shellOpts: ShellServeOptions = {
          prefix,
          substrateRoot,
          transpile: options.transpile,
          theme,
          ...(id === "tokens-specimen"
            ? { entries: extraEntries }
            : { builtInComponents: [{ id, config: mergedCfg }] }),
        };

        const answer = await resolveShellRequest(pathname, shellOpts);
        if (answer) {
          res.writeHead(answer.status, {
            "Content-Type": answer.contentType,
            "Cache-Control": "no-store",
            ...(answer.location ? { Location: answer.location } : {}),
          });
          res.end(answer.body);
          return true;
        }
      }
    }

    // `/demos/<demo>/<theme>/shell/*` OR `/demos/<demo>/shell/*`
    if (pathname.startsWith("/demos/")) {
      const parts = pathname.split("/").filter(Boolean); // ["demos", demo, ...]
      const shellIdx = parts.indexOf("shell");
      if (shellIdx >= 2) {
        const demoId = decodeURIComponent(parts[1]);
        const theme =
          shellIdx >= 3
            ? decodeURIComponent(parts[2])
            : reqUrl.searchParams.get("theme") || "habitats-light";
        const prefix = "/" + parts.slice(0, shellIdx + 1).join("/");
        const builtIns = buildDemoBuiltIns(demoId);
        const includeTokens = demoId === "all-components";

        const shellOpts: ShellServeOptions = {
          prefix,
          substrateRoot,
          transpile: options.transpile,
          theme,
          builtInComponents: builtIns.filter((b) =>
            typeof b === "string" ? b !== "tokens-specimen" : b.id !== "tokens-specimen",
          ),
          ...(includeTokens
            ? {
                extraEntries: [
                  {
                    id: "tokens-specimen",
                    url: "./custom/tokens-specimen.js",
                    config: buildConfigFor("tokens-specimen"),
                  },
                ],
              }
            : {}),
        };

        const handler = createShellHandler(shellOpts);
        const handled = await handler(req, res);
        if (handled) return true;
      }
    }

    return false;
  };
}

export async function startSubstrateGallery(
  options: GalleryOptions & { port?: number; host?: string },
): Promise<{
  url: string;
  port: number;
  close: () => Promise<void>;
}> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 7491;
  const handler = createGalleryHandler(options);

  const server = createServer(async (req, res) => {
    try {
      const handled = await handler(req, res);
      if (!handled) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Not found", url: req.url }));
      }
    } catch (err) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(err instanceof Error ? err.message : String(err));
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });

  const addr = server.address();
  const boundPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => (err ? rejectClose(err) : resolveClose()));
      }),
  };
}

export { listShellComponents };
