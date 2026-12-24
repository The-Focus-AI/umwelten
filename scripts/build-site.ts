#!/usr/bin/env node
/**
 * Static site builder for `umwelten.thefocus.ai` (`build/site/`).
 *
 * Reads ONLY committed machine-generated benchmark & example outputs under
 * `reports/data/*.json` (produced by `pnpm run site:bench` and
 * `pnpm run site:extract-archives`), live TypeScript sources in `examples/`,
 * and canonical theme tokens from `design.md` / `@umwelten/substrate`.
 */

import fs from "node:fs";
import path from "node:path";
import { formatModelSpecString } from "@umwelten/pi";
import { THEME_PRESETS } from "../packages/substrate/src/theme.js";
import {
  hydrateEntryWithCatalog,
  loadModelMatrix,
  type MatrixModelEntry,
} from "../examples/_shared/model-matrix.js";
import {
  ARCHITECTURE_PACKAGES,
  loadSiteDatasets,
  type CodingBenchArtifact,
  type ExamplePick,
  type HistoricalArchivesArtifact,
  type JevLiveArtifact,
  type LiveWatchArtifact,
  type LiveWatchModel,
  type LocalLabMachineSnapshot,
  type LocalModelLabsArtifact,
} from "./site-data.js";
import { LAB_TRACKS, loadLabs, type LoadedLab } from "./site-labs.js";
import { LABS_CSS } from "./site-styles.js";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "build", "site");

function esc(str: string | number | undefined | null): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shortModelId(id: string): string {
  return id.replace(
    /^(anthropic|openai|qwen|deepseek|x-ai|moonshotai|mistralai|meta-llama|z-ai|nvidia|google|inception|minimax)\//,
    "",
  );
}

function fmtUsd(c: number): string {
  if (c === 0) return "$0";
  if (c < 0.01) return "$" + c.toFixed(4);
  if (c < 1) return "$" + c.toFixed(3);
  return "$" + c.toFixed(2);
}

function summarizeLiveWatch(liveWatch: LiveWatchArtifact) {
  const liveRunDate = liveWatch.generatedAt.slice(0, 10);
  const liveTotalTasks = liveWatch.dimensions.reduce((s, d) => s + d.tasks, 0);
  const liveMaxScore = liveWatch.dimensions.reduce((s, d) => s + d.maxScore, 0);
  const models = liveWatch.models;
  const liveOpenCount = models.filter((m) => m.weights === "open").length;
  const liveClosedCount = models.filter((m) => m.weights === "closed").length;
  const liveLocalCount = models.filter((m) => m.tier === "local").length;
  const liveProviderCount = new Set(models.map((m) => m.provider)).size;
  const unavailable = liveWatch.unavailableCatalogueModels ?? [];
  const liveOfflineCount = unavailable.length;

  const liveJudgeTotalCost = (liveWatch.judgeCostUsd ?? 0) + (liveWatch.eloJudgeCostUsd ?? 0);
  const liveTotalRunCost =
    liveWatch.totalRunCostUsd ?? liveWatch.totalSuiteCostUsd + liveJudgeTotalCost;

  const topCombined = models.length > 0 ? Math.max(...models.map((m) => m.combined)) : 0;
  const topTier = models.filter((m) => Math.abs(m.combined - topCombined) < 0.05);

  const byCostAsc = (a: LiveWatchModel, b: LiveWatchModel) =>
    a.cost - b.cost || a.timeSec - b.timeSec;
  const byTimeAsc = (a: LiveWatchModel, b: LiveWatchModel) =>
    a.timeSec - b.timeSec || a.cost - b.cost;

  const costTopWinner = [...topTier].sort(byCostAsc)[0] ?? models[0];
  const speedTopWinner = [...topTier].sort(byTimeAsc)[0] ?? models[0];
  const priciestTop = [...topTier].sort((a, b) => b.cost - a.cost || a.timeSec - b.timeSec)[0] ?? models[0];

  const paidModels = models.filter((m) => m.cost > 0);
  const cheapestOverall = [...(paidModels.length > 0 ? paidModels : models)].sort(byCostAsc)[0] ?? models[0];
  const fastestOverall = [...models].sort(byTimeAsc)[0] ?? models[0];
  const topEloModel =
    [...models].sort(
      (a, b) =>
        (b.elo ?? -Infinity) - (a.elo ?? -Infinity) ||
        b.combined - a.combined ||
        a.cost - b.cost,
    )[0] ?? models[0];
  const slowestOrLoopModel =
    [...models].sort(
      (a, b) =>
        (b.tokens?.reasoning ?? 0) - (a.tokens?.reasoning ?? 0) || b.timeSec - a.timeSec,
    )[0] ?? models[0];

  const carWashEntries = models
    .map((m) => ({
      m,
      task: m.taskBreakdown?.reasoning?.find((t) => t.taskId === "car-wash"),
    }))
    .filter(
      (x): x is { m: LiveWatchModel; task: NonNullable<typeof x.task> } => Boolean(x.task),
    );
  const carWashPerfect = carWashEntries.filter((x) => x.task.score >= x.task.maxScore);
  const carWash3 = carWashEntries.filter((x) => x.task.score === 3);
  const carWashFail = carWashEntries.filter((x) => x.task.score <= 1);

  return {
    liveRunDate,
    liveTotalTasks,
    liveMaxScore,
    liveOpenCount,
    liveClosedCount,
    liveLocalCount,
    liveProviderCount,
    unavailable,
    liveOfflineCount,
    liveJudgeTotalCost,
    liveTotalRunCost,
    topCombined,
    topTier,
    costTopWinner,
    speedTopWinner,
    priciestTop,
    cheapestOverall,
    fastestOverall,
    topEloModel,
    slowestOrLoopModel,
    carWashStats: {
      total: carWashEntries.length,
      count5: carWashPerfect.length,
      count3: carWash3.length,
      countLow: carWashFail.length,
      perfectModels: carWashPerfect.map((x) => x.m.id),
      failModels: carWashFail.map((x) => x.m.id),
    },
  };
}

function liveModelKey(m: {
  id: string;
  provider: string;
  reasoningEffort?: string | null;
}): string {
  const eff =
    m.reasoningEffort && m.reasoningEffort !== "default"
      ? "::" + m.reasoningEffort
      : "";
  return `${m.id}::${m.provider}${eff}`;
}

function inferLabLabel(name: string, provider: string): string {
  const s = `${provider}:${name}`.toLowerCase();
  if (s.includes("anthropic") || name.startsWith("claude-")) return "Anthropic";
  if (name.startsWith("openai/") || name.startsWith("gpt-")) return "OpenAI";
  if (s.includes("gemini-") || s.includes("gemma")) return "Google";
  if (name.startsWith("meta/") || name.includes("muse-")) return "Meta";
  if (name.startsWith("qwen/") || name.startsWith("qwen")) return "Alibaba";
  if (name.startsWith("x-ai/") || name.startsWith("grok-")) return "xAI";
  if (name.includes("inkling")) return "Thinking Machines";
  if (name.includes("deepseek")) return "DeepSeek";
  if (name.includes("glm-")) return "Z.AI";
  if (name.includes("kimi-")) return "Moonshot";
  if (name.includes("minimax")) return "MiniMax";
  if (name.includes("clef-")) return "Clef";
  return provider;
}

function inferRuntimeLabel(
  provider: string,
  baseUrl?: string,
): string {
  if (provider === "openrouter") return "OpenRouter";
  if (provider === "google") return "Google API";
  if (provider === "anthropic") return "Anthropic API";
  if (provider === "mlx") return "MLX Lab";
  if (provider === "ollama") return baseUrl ? "Ollama Lab" : "Ollama Local";
  return provider;
}

interface ExplorerTargetView {
  spec: string;
  provider: string;
  name: string;
  group: string;
  tier: "cloud" | "local";
  runtimeLabel: string;
  baseUrl: string | null;
  priceLabel: string;
  promptCost: number | null;
  completionCost: number | null;
  liveMatches: Array<{
    rowKey: string;
    combined: number;
    cost: number;
    timeSec: number;
    effort: string;
    elo: number | null;
    tokPerSec: number | null;
  }>;
}

interface ExplorerModelView {
  canonicalId: string;
  title: string;
  lab: string;
  weights: "open" | "closed";
  laptopFit: boolean;
  lane: "laptop" | "cluster" | "fable" | "workhorse";
  params: string;
  footprint: string;
  contextLength: number | null;
  minPromptCost: number | null;
  minCompletionCost: number | null;
  tagline: string;
  defaultEfforts: string[];
  thinkingLevels: string[];
  groups: string[];
  targets: ExplorerTargetView[];
  bestLive: {
    rowKey: string;
    combined: number;
    cost: number;
    timeSec: number;
    provider: string;
    spec: string;
  } | null;
}

function buildExplorerCatalog(liveWatch: LiveWatchArtifact) {
  const manifest = loadModelMatrix();
  const groupOrder = Object.keys(manifest.groups);
  const byCanonical = new Map<string, ExplorerModelView>();
  let totalEndpoints = 0;

  for (const groupName of groupOrder) {
    const grp = manifest.groups[groupName];
    const grpEfforts = grp.defaultEfforts ?? [];
    for (const raw of grp.models) {
      if (raw.enabled === false) continue;
      totalEndpoints++;
      const hydrated: MatrixModelEntry = hydrateEntryWithCatalog({
        ...raw,
        enabled: true,
        group: groupName,
      });
      const cid = raw.canonicalId ?? shortModelId(raw.name);
      const laptopFit =
        raw.laptopFit === "yes" ||
        (raw.laptopFit !== "no" && hydrated.tier === "local");
      const lane: ExplorerModelView["lane"] =
        hydrated.weights === "open"
          ? laptopFit
            ? "laptop"
            : "cluster"
          : groupName === "frontier-fable"
            ? "fable"
            : "workhorse";

      const spec = formatModelSpecString(hydrated);
      const promptCost =
        hydrated.tier === "local" ? 0 : (hydrated.costs?.promptTokens ?? null);
      const completionCost =
        hydrated.tier === "local"
          ? 0
          : (hydrated.costs?.completionTokens ?? null);
      const priceLabel =
        hydrated.tier === "local"
          ? "$0 local"
          : promptCost !== null && completionCost !== null
            ? `$${promptCost}/$${completionCost} /M`
            : "unlisted";

      const matchingLive = liveWatch.models
        .filter((lm) => lm.provider === hydrated.provider && lm.id === hydrated.name)
        .map((lm) => ({
          rowKey: liveModelKey(lm),
          combined: lm.combined,
          cost: lm.cost,
          timeSec: lm.timeSec,
          effort: lm.reasoningEffort ?? "default",
          elo: lm.elo,
          tokPerSec: lm.tokPerSec ?? null,
        }))
        .sort((a, b) => b.combined - a.combined || a.cost - b.cost);

      const target: ExplorerTargetView = {
        spec,
        provider: hydrated.provider,
        name: hydrated.name,
        group: groupName,
        tier: hydrated.tier,
        runtimeLabel: inferRuntimeLabel(hydrated.provider, hydrated.baseUrl),
        baseUrl: hydrated.baseUrl ?? null,
        priceLabel,
        promptCost,
        completionCost,
        liveMatches: matchingLive,
      };

      const existing = byCanonical.get(cid);
      const bestForTarget = matchingLive[0]
        ? {
            rowKey: matchingLive[0].rowKey,
            combined: matchingLive[0].combined,
            cost: matchingLive[0].cost,
            timeSec: matchingLive[0].timeSec,
            provider: hydrated.provider,
            spec,
          }
        : null;

      if (!existing) {
        byCanonical.set(cid, {
          canonicalId: cid,
          title: raw.canonicalId ?? shortModelId(raw.name).replace(/:latest$/, ""),
          lab: inferLabLabel(raw.name, hydrated.provider),
          weights: hydrated.weights,
          laptopFit,
          lane,
          params: raw.params ?? (hydrated.weights === "closed" ? "Undisclosed" : "MoE / Dense"),
          footprint: raw.footprint ?? (laptopFit ? "Fits <=32 GiB" : "Cluster / API"),
          contextLength: hydrated.contextLength ?? null,
          minPromptCost: hydrated.tier === "cloud" ? promptCost : null,
          minCompletionCost: hydrated.tier === "cloud" ? completionCost : null,
          tagline: raw.tagline ?? "",
          defaultEfforts: [...grpEfforts],
          thinkingLevels: hydrated.supportedThinkingLevels ?? [],
          groups: [groupName],
          targets: [target],
          bestLive: bestForTarget,
        });
      } else {
        existing.targets.push(target);
        if (!existing.groups.includes(groupName)) existing.groups.push(groupName);
        if (raw.params && existing.params === "MoE / Dense") existing.params = raw.params;
        if (raw.footprint && existing.footprint === "Cluster / API") existing.footprint = raw.footprint;
        if (!existing.contextLength && hydrated.contextLength) {
          existing.contextLength = hydrated.contextLength;
        }
        if (
          hydrated.tier === "cloud" &&
          promptCost !== null &&
          (existing.minPromptCost === null || promptCost < existing.minPromptCost)
        ) {
          existing.minPromptCost = promptCost;
          existing.minCompletionCost = completionCost;
        }
        if (
          hydrated.supportedThinkingLevels &&
          hydrated.supportedThinkingLevels.length > existing.thinkingLevels.length
        ) {
          existing.thinkingLevels = hydrated.supportedThinkingLevels;
        }
        if (
          bestForTarget &&
          (!existing.bestLive ||
            bestForTarget.combined > existing.bestLive.combined ||
            (bestForTarget.combined === existing.bestLive.combined &&
              bestForTarget.cost < existing.bestLive.cost))
        ) {
          existing.bestLive = bestForTarget;
        }
      }
    }
  }

  const laneOrder: Record<ExplorerModelView["lane"], number> = {
    laptop: 0,
    cluster: 1,
    fable: 2,
    workhorse: 3,
  };
  const models = Array.from(byCanonical.values()).sort(
    (a, b) =>
      laneOrder[a.lane] - laneOrder[b.lane] ||
      (b.bestLive?.combined ?? -1) - (a.bestLive?.combined ?? -1) ||
      a.title.localeCompare(b.title),
  );

  const laptopCount = models.filter((m) => m.laptopFit).length;
  const clusterCount = models.filter((m) => m.lane === "cluster").length;
  const fableCount = models.filter((m) => m.lane === "fable").length;
  const workhorseCount = models.filter((m) => m.lane === "workhorse").length;
  const openCount = models.filter((m) => m.weights === "open").length;
  const closedCount = models.filter((m) => m.weights === "closed").length;
  const pairedLocalCount = models.filter(
    (m) =>
      m.targets.some((t) => t.tier === "cloud") &&
      m.targets.some((t) => t.tier === "local"),
  ).length;
  const measuredCanonicalCount = models.filter((m) => m.bestLive !== null).length;

  return {
    models,
    totalEndpoints,
    openCount,
    closedCount,
    laptopCount,
    pairedLocalCount,
    clusterCount,
    fableCount,
    workhorseCount,
    measuredCanonicalCount,
  };
}

const TS_KEYWORDS = new Set([
  "import",
  "from",
  "export",
  "const",
  "let",
  "var",
  "function",
  "async",
  "await",
  "return",
  "if",
  "else",
  "for",
  "of",
  "in",
  "new",
  "try",
  "catch",
  "finally",
  "throw",
  "type",
  "interface",
  "as",
  "void",
  "true",
  "false",
  "null",
  "undefined",
]);

function highlightTs(source: string): string {
  const tokenRe =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^`])*`|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*")|\b(\d+(?:_\d+)*(?:\.\d+)?)\b|\b([A-Za-z_$][\w$]*)\b/g;

  const full = source.replace(/\r\n/g, "\n").trimEnd();
  let out = "";
  let last = 0;
  for (const match of full.matchAll(tokenRe)) {
    const idx = match.index ?? 0;
    out += esc(full.slice(last, idx));
    const [raw, comment, str, num, ident] = match;
    if (comment !== undefined) {
      out += `<span class="tok-cmt">${esc(raw)}</span>`;
    } else if (str !== undefined) {
      out += `<span class="tok-str">${esc(raw)}</span>`;
    } else if (num !== undefined) {
      out += `<span class="tok-num">${esc(raw)}</span>`;
    } else if (ident !== undefined && TS_KEYWORDS.has(ident)) {
      out += `<span class="tok-kw">${esc(raw)}</span>`;
    } else {
      out += esc(raw);
    }
    last = idx + raw.length;
  }
  out += esc(full.slice(last));

  return out
    .split("\n")
    .map((line, i) => `<span class="code-ln">${i + 1}</span>${line}`)
    .join("\n");
}

type NavKey = "overview" | "components" | "labs" | "models" | "local" | "architecture";

function renderShell(opts: {
  title: string;
  description: string;
  activeNav: NavKey;
  prefix: "." | "..";
  labCount?: number;
  storylineHtml?: string;
  bodyHtml: string;
  scriptHtml?: string;
}): string {
  const p = opts.prefix;
  const navItems: Array<{ key: NavKey; href: string; label: string }> = [
    { key: "overview", href: `${p}/index.html`, label: "Overview" },
    { key: "components", href: `${p}/components.html`, label: "Components" },
    { key: "labs", href: `${p}/labs.html`, label: `Labs (${opts.labCount ?? 23})` },
    { key: "models", href: `${p}/models.html`, label: "Model Watch" },
    { key: "local", href: `${p}/local.html`, label: "Local Models" },
    { key: "architecture", href: `${p}/architecture.html`, label: "Architecture" },
  ];

  return `<!DOCTYPE html>
<html lang="en" data-theme="dark-amber">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(opts.title)}</title>
  <meta name="description" content="${esc(opts.description)}" />
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' fill='%230E1014'/%3E%3Crect x='4' y='4' width='24' height='24' fill='none' stroke='%23F2B33D' stroke-width='3'/%3E%3Crect x='11' y='11' width='10' height='10' fill='%23F2B33D'/%3E%3C/svg%3E" />
  <script>
    (() => {
      try {
        const saved = localStorage.getItem("umwelten-site-theme");
        if (saved === "cream" || saved === "dark-amber") {
          document.documentElement.setAttribute("data-theme", saved);
        }
      } catch {}
    })();
  </script>
  <link rel="stylesheet" href="${p}/styles/labs.css" />
</head>
<body>
  <div class="scroll-progress-rule" aria-hidden="true"></div>

  <header class="site-header">
    <div class="site-header-inner">
      <div class="masthead-brand">
        <a href="${p}/index.html" class="wordmark" aria-label="TheFocus.AI Umwelten">
          <span class="wordmark-glyph" aria-hidden="true"></span>
          <span class="wordmark-text">TheFocus.AI</span>
          <span class="wordmark-divider">/</span>
          <span class="wordmark-sub">Umwelten</span>
        </a>
        <a href="${p}/architecture.html" class="masthead-issue-pill" title="Pi + Pi-Durable Architecture & Specs">
          <span class="masthead-issue-dot" aria-hidden="true"></span>
          <span>Pi + Pi-Durable</span>
        </a>
      </div>

      <nav class="site-nav" aria-label="Primary">
        ${navItems
          .map((item) => {
            const active = item.key === opts.activeNav;
            return `<a href="${item.href}"${active ? ' aria-current="page"' : ""}>
          <span>${esc(item.label)}</span>
          ${active ? '<span class="nav-active-underline"></span>' : ""}
        </a>`;
          })
          .join("\n        ")}
        <a href="${p}/presentations/durable-agents-architecture/index.html" class="site-nav-deck">
          <span>Deck</span>
        </a>
        <a href="https://github.com/The-Focus-AI/umwelten" class="site-nav-gh" target="_blank" rel="noopener">
          <span>GitHub &nearr;</span>
        </a>
        <button type="button" id="site-theme-toggle" class="theme-toggle-btn" title="Switch Dark & Amber / Cream">
          <span class="theme-toggle-swatch" aria-hidden="true"></span>
          <span id="site-theme-label">Cream</span>
        </button>
      </nav>
    </div>
  </header>

  ${opts.storylineHtml ?? ""}

  <main>
    ${opts.bodyHtml}
  </main>

  <footer class="site-footer">
    <div class="site-footer-inner">
      <span>Published by <a href="https://thefocus.ai">TheFocus.AI</a> &middot; Built on Pi &amp; Pi-Durable &middot; Styled via <code>design.md</code></span>
      <span>
        <a href="${p}/index.html">Overview</a>
        &middot;
        <a href="${p}/components.html">Components</a>
        &middot;
        <a href="${p}/labs.html">Labs</a>
        &middot;
        <a href="${p}/models.html">Model Watch</a>
        &middot;
        <a href="${p}/architecture.html">Architecture</a>
        &middot;
        <a href="https://github.com/The-Focus-AI/umwelten">GitHub</a>
      </span>
    </div>
  </footer>

  <script>
    function copyTextWithFeedback(btn, text, doneLabel) {
      const orig = btn.getAttribute("data-orig-label") || btn.textContent;
      btn.setAttribute("data-orig-label", orig);
      navigator.clipboard.writeText(text).then(() => {
        btn.textContent = doneLabel || "Copied ✓";
        setTimeout(() => { btn.textContent = orig; }, 1600);
      });
    }
    (() => {
      const btn = document.getElementById("site-theme-toggle");
      const label = document.getElementById("site-theme-label");
      const syncLabel = () => {
        const cur = document.documentElement.getAttribute("data-theme") || "dark-amber";
        if (label) label.textContent = cur === "dark-amber" ? "Cream" : "Dark";
      };
      syncLabel();
      btn?.addEventListener("click", () => {
        const cur = document.documentElement.getAttribute("data-theme") || "dark-amber";
        const next = cur === "dark-amber" ? "cream" : "dark-amber";
        document.documentElement.setAttribute("data-theme", next);
        try { localStorage.setItem("umwelten-site-theme", next); } catch {}
        syncLabel();
        window.dispatchEvent(new CustomEvent("umwelten:themechange", { detail: { theme: next } }));
      });
    })();
  </script>
  ${opts.scriptHtml ?? ""}
</body>
</html>
`;
}

function renderModelPicks(
  picks: ExamplePick[],
  provenanceLabel: string,
  label = "Model picks",
): string {
  return `<aside class="model-picks">
    <div class="model-picks-head">
      <span class="model-picks-label">${esc(label)}</span>
      <span class="model-picks-date">${esc(provenanceLabel)}</span>
    </div>
    <ul>
      ${picks
        .map(
          (m) => `<li>
        <span class="pick-role">${esc(m.role)}</span>
        <span class="pick-name">${esc(m.name)}</span>
        <span class="pick-note">${esc(m.note)}</span>
      </li>`,
        )
        .join("\n      ")}
    </ul>
  </aside>`;
}

function renderCodingBenchSection(codingBench: CodingBenchArtifact | null): string {
  if (!codingBench) {
    return `
    <!-- 02 — Isolated Coding-Session Benchmark -->
    <section class="report-section" id="coding-bench">
      <div class="section-num">02 &mdash; Isolated Git-Checkout Coding-Session Benchmark</div>
      <h2 class="section-title">Multi-file debugging on real isolated checkouts (<code>pnpm run bench:code</code>)</h2>
      <div class="pareto-frame">
        <p class="body-text" style="margin:0">
          No coding benchmark artifact found yet. Generate mock preview data with
          <code>pnpm run bench:code -- --mock --fresh</code> or run live with
          <code>pnpm run bench:code -- --live</code>.
        </p>
      </div>
    </section>`;
  }

  const tsCount = codingBench.tasks.filter((t) => t.language === "typescript").length;
  const pyCount = codingBench.tasks.filter((t) => t.language === "python").length;
  const diffCounts = {
    easy: codingBench.tasks.filter((t) => t.difficulty === "easy").length,
    medium: codingBench.tasks.filter((t) => t.difficulty === "medium").length,
    hard: codingBench.tasks.filter((t) => t.difficulty === "hard").length,
  };
  const badgeHtml = codingBench.isMockPreview
    ? `<span class="badge badge-mock">MOCK PREVIEW (fauxProvider + Real Grading)</span>`
    : `<span class="badge badge-live">LIVE MEASURED</span>`;
  const profiles = Array.from(
    new Set(codingBench.models.map((m) => m.extensionProfile || codingBench.extensionProfile || "pi-default")),
  );

  const taskHeaders = codingBench.tasks
    .map(
      (t) =>
        `<th title="${esc(`${t.id}: ${t.title} (${t.difficulty}, ${t.language})`)}">${esc(t.id.slice(0, 2))}</th>`,
    )
    .join("");

  return `
    <!-- 02 — Isolated Coding-Session Benchmark -->
    <section class="report-section" id="coding-bench">
      <div class="section-num">02 &mdash; Isolated Git-Checkout Coding-Session Benchmark &nbsp;${badgeHtml}</div>
      <h2 class="section-title">Multi-file bug-fix sessions with held-out grading (${codingBench.tasks.length} tasks)</h2>
      <p class="body-text">
        Unlike saturated 1-turn trivia checks, <code>pnpm run bench:code</code> spawns an isolated git checkout per task
        on <code>@earendil-works/pi-durable</code> (<code>read</code>, <code>write</code>, <code>edit</code>, <code>bash</code>
        + optional extensions), lets the model debug autonomously, restores protected tests, overlays held-out regression
        tests, and grades deterministically. Track: <strong>${tsCount} TypeScript</strong> &middot;
        <strong>${pyCount} Python</strong> (<strong>${diffCounts.easy} Easy</strong>, <strong>${diffCounts.medium} Medium</strong>,
        <strong>${diffCounts.hard} Hard</strong>) &middot; Default extension profile:
        <code>${esc(codingBench.extensionProfile)}</code>.
      </p>

      <div class="coding-task-strip">
        ${codingBench.tasks
          .map(
            (t) => `<div class="coding-task-pill">
          <div class="coding-task-pill-id">${esc(t.id)}</div>
          <div class="coding-task-pill-title">${esc(t.title)}</div>
          <div class="coding-task-pill-meta">
            <span class="diff-pill diff-${esc(t.difficulty)}">${esc(t.difficulty)}</span>
            <span class="diff-pill">${t.language === "typescript" ? "TS" : "Py"}</span>
          </div>
        </div>`,
          )
          .join("\n        ")}
      </div>

      <div class="pareto-frame">
        <div class="pareto-toolbar" style="margin-bottom:0.65rem">
          <div class="pareto-toolbar-left" id="coding-ext-buttons">
            <span class="pareto-toolbar-label">Extension:</span>
            <button type="button" class="filter-btn active" data-ext="all">All (${codingBench.models.length})</button>
            ${profiles
              .map(
                (p) =>
                  `<button type="button" class="filter-btn" data-ext="${esc(p)}">${esc(p)}</button>`,
              )
              .join("\n            ")}
          </div>
          <div class="pareto-toolbar-left" id="coding-xaxis-buttons">
            <span class="pareto-toolbar-label">X-Axis:</span>
            <button type="button" class="filter-btn active" data-cx="totalCostUsd">Cost (USD)</button>
            <button type="button" class="filter-btn" data-cx="totalTimeSec">Time (sec)</button>
          </div>
        </div>

        <div class="filter-summary" id="coding-provenance" style="margin-bottom:0.5rem">
          ${codingBench.isMockPreview ? "[MOCK PREVIEW via fauxProvider + Real Pi Durable CodingTools + Real node --test / unittest grading]" : "[LIVE MEASURED]"}
          Generated ${esc(codingBench.generatedAt.slice(0, 19).replace("T", " "))}Z &middot;
          Total run cost: $${codingBench.totalRunCostUsd.toFixed(4)} &middot;
          Reproduce: <code>${esc(codingBench.reproduceCommand)}</code>
        </div>
        <div class="pareto-svg-wrap" id="coding-pareto-mount"></div>
        <div class="pareto-inspector" id="coding-inspector" aria-live="polite"></div>
      </div>

      <h3 class="sub-title">Coding Session Task Matrix &amp; Telemetry</h3>
      <div class="table-controls">
        <input type="text" id="coding-search" placeholder="Search model, provider, or extension..." />
        <span class="pareto-toolbar-left" id="coding-filter-buttons">
          <button type="button" class="filter-btn active" data-cf="all">All</button>
          <button type="button" class="filter-btn" data-cf="cloud">Cloud</button>
          <button type="button" class="filter-btn" data-cf="local">Local ($0)</button>
          <button type="button" class="filter-btn" data-cf="open">Open Weights</button>
          <button type="button" class="filter-btn" data-cf="closed">Closed</button>
        </span>
      </div>
      <div class="filter-summary" id="coding-summary"></div>

      <div class="results-table-wrap">
        <table class="labs-table" id="coding-bench-table">
          <thead>
            <tr>
              <th data-csort="rank">#</th>
              <th data-csort="id">Model</th>
              <th data-csort="provider">Provider</th>
              <th data-csort="reasoningEffort">Effort</th>
              <th data-csort="extensionProfile">Ext</th>
              <th data-csort="passRate">Pass@1 &darr;</th>
              <th data-csort="avgScore">Score</th>
              ${taskHeaders}
              <th data-csort="avgTurns">Turns</th>
              <th data-csort="toolErrorRate">Tools (Err%)</th>
              <th data-csort="reasoningTok">Think Tok</th>
              <th data-csort="totalCostUsd">Cost</th>
              <th data-csort="totalTimeSec">Time</th>
            </tr>
          </thead>
          <tbody id="coding-tbody"></tbody>
        </table>
      </div>
    </section>`;
}

function buildLandingPage(
  liveWatch: LiveWatchArtifact,
  codingBench: CodingBenchArtifact | null,
  labs: LoadedLab[],
  localLabs: LocalModelLabsArtifact | null,
): string {
  const live = summarizeLiveWatch(liveWatch);
  const explorer = buildExplorerCatalog(liveWatch);
  const builtLabs = labs.filter((l) => l.status !== "proposed").length;
  const codingCount = codingBench?.models.length ?? 0;
  const topCoding = codingBench && codingBench.models.length > 0
    ? [...codingBench.models].sort((a, b) => b.passRate - a.passRate || a.totalCostUsd - b.totalCostUsd)[0]
    : null;
  const localRecipeCount = localLabs ? localLabs.machines.reduce((acc, m) => acc + m.recipes.length, 0) : 0;

  const pillars = [
    {
      num: "01 // Measure",
      title: "Model Watch & Evals",
      desc: "Compare open-weight laptop models and Frontier APIs across reasoning, coding, calibration (Jev), and real multi-turn coding sessions.",
      pkg: "@umwelten/evaluation",
      href: "./models.html",
      cta: "Explore Model Watch",
    },
    {
      num: "02 // Persist",
      title: "Durable Ledger",
      desc: "Append-only SQLite/Postgres conversation journals, copy-nothing forks for beat lenses, idle-eviction cron timers, and repo guards on pi-durable.",
      pkg: "@umwelten/agent",
      href: "./labs.html#track-durable-runtime",
      cta: "Durable Runtime Labs",
    },
    {
      num: "03 // Connect",
      title: "MCP & A2A Protocols",
      desc: "Serve agents over A2A 1.0, coordinate subagents with per-agent bearer tokens, bridge A2A to MCP, and project cross-harness sessions.",
      pkg: "@umwelten/protocols · @umwelten/sessions",
      href: "./labs.html#track-protocols",
      cta: "Protocol Labs",
    },
    {
      num: "04 // Surface",
      title: "Substrate UI & Voice",
      desc: "Zero-build ESM workbench panels, single-file design.md theming, interactive ui:// MCP Apps, and full-duplex streaming voice.",
      pkg: "@umwelten/substrate",
      href: "./components.html",
      cta: "Components & Themes",
    },
  ];

  const featuredShowcases = [
    {
      kicker: "Surfaces · design.md",
      title: "15-Component Dark & Amber Workbench",
      desc: "3-rail zero-reload workbench with swappable ADR 0034 layouts, live terminal, fleet connections, and Dark & Amber design.md branding.",
      img: "./labs/32-substrate-layout-stress-test/preview.png",
      href: "./components.html",
    },
    {
      kicker: "Voice · Dual-Brain Live",
      title: "Dual-Brain Live Audio + SQLite Memory",
      desc: "Fast S2S Talker handles chitchat directly and delegates heavy work via NON_BLOCKING tools while both brains stay synced to SQLite.",
      img: "./labs/31-voice-live-dual-brain/preview.png",
      href: "./labs/31-voice-live-dual-brain.html",
    },
    {
      kicker: "Voice · Cascaded Streaming",
      title: "Full-Duplex Cascaded Voice + Voice Selector",
      desc: "AudioWorklet PCM capture, SpeakabilityChunker delta synthesis, runtime voice dropdown, self-updatable set_voice tool, and instant barge-in.",
      img: "./labs/29-voice-cascaded-stream/preview.png",
      href: "./labs/29-voice-cascaded-stream.html",
    },
  ];

  const bodyHtml = `<div class="container">
    <section class="landing-hero">
      <div class="landing-hero-grid">
        <div>
          <div class="landing-eyebrow">TheFocus.AI // Agent Craft, Surfaces &amp; Evaluation Toolkit</div>
          <h1>One Durable Ledger,<br><span>Many Surfaces.</span></h1>
          <p class="landing-lead">
            <strong>Umwelten</strong> extends <code>@earendil-works/pi-ai</code> and <code>pi-durable</code> into a cohesive toolkit for building
            observable, crash-safe agents: measure models honestly, persist every turn in SQLite, expose clean A2A &amp; MCP contracts,
            and render crisp <code>design.md</code> UIs and full-duplex voice without frontend build pipelines.
          </p>
          <div class="landing-cta-row">
            <a class="btn-primary" href="./components.html">Explore 15 Components &amp; design.md &rarr;</a>
            <a class="btn-secondary" href="./labs.html">Browse ${labs.length} Labs (${builtLabs} Runnable)</a>
            <a class="btn-secondary" href="./models.html">Model Watch (${explorer.models.length} Models)</a>
          </div>
        </div>

        <aside class="recipe-box" aria-label="Quickstart pnpm recipes">
          <div class="recipe-box-head">
            <span>Quickstart Recipes (pnpm)</span>
            <span>Offline &amp; Zero-Build</span>
          </div>
          <div class="recipe-step">
            <div class="recipe-step-label">1 · Launch 15-Component Branded Workbench</div>
            <div class="recipe-cmd-row">
              <code>pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts</code>
              <button type="button" class="copy-btn-sm" data-copy-cmd="pnpm exec tsx examples/32-substrate-layout-stress-test/run.ts">Copy</button>
            </div>
          </div>
          <div class="recipe-step">
            <div class="recipe-step-label">2 · Run Dual-Brain Live Voice Agent</div>
            <div class="recipe-cmd-row">
              <code>pnpm exec tsx examples/31-voice-live-dual-brain/run.ts</code>
              <button type="button" class="copy-btn-sm" data-copy-cmd="pnpm exec tsx examples/31-voice-live-dual-brain/run.ts">Copy</button>
            </div>
          </div>
          <div class="recipe-step">
            <div class="recipe-step-label">3 · Verify Offline Spec &amp; Smoke Contracts</div>
            <div class="recipe-cmd-row">
              <code>pnpm run specs:check</code>
              <button type="button" class="copy-btn-sm" data-copy-cmd="pnpm run specs:check">Copy</button>
            </div>
          </div>
        </aside>
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">01 &mdash; How The Toolkit Fits Together</div>
      <h2 class="section-title">Four layers over Pi &amp; Pi-Durable</h2>
      <p class="body-text">
        Every capability lives in a small, acyclic TypeScript package backed by prompt-first labs that verify one claim each offline before folding fixes back into core.
      </p>
      <div class="pillar-grid">
        ${pillars
          .map(
            (p) => `<article class="pillar-card">
          <div class="pillar-num">${esc(p.num)}</div>
          <h3>${esc(p.title)}</h3>
          <p>${esc(p.desc)}</p>
          <div class="pillar-pkg">
            <a href="${esc(p.href)}">${esc(p.cta)} &rarr;</a><br />
            <code>${esc(p.pkg)}</code>
          </div>
        </article>`,
          )
          .join("\n        ")}
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">02 &mdash; Surfaces, Components &amp; Voice</div>
      <h2 class="section-title">Live workbench views compiled straight from ESM + <code>design.md</code></h2>
      <p class="body-text">
        <code>serveAgent()</code> and <code>createShellHandler()</code> mount 15 built-in <code>@umwelten/substrate</code> components plus custom voice/lens panels directly over HTTP with zero bundler step.
      </p>
      <div class="showcase-grid">
        ${featuredShowcases
          .map(
            (s) => `<a class="showcase-card" href="${esc(s.href)}">
          <div class="showcase-img-wrap">
            <img src="${esc(s.img)}" alt="${esc(s.title)}" />
          </div>
          <div class="showcase-body">
            <div class="showcase-kicker">${esc(s.kicker)}</div>
            <h3>${esc(s.title)}</h3>
            <p>${esc(s.desc)}</p>
          </div>
        </a>`,
          )
          .join("\n        ")}
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">03 &mdash; ${labs.length} Labs Across 5 Capability Tracks</div>
      <h2 class="section-title">Prompt &rarr; Build &rarr; Offline Smoke &rarr; Fold Back</h2>
      <p class="body-text">
        Every lab tests one isolated capability offline against deterministic fakes cleanly, then optionally runs against real providers. Click any track to jump straight to its visual labs.
      </p>
      <div class="track-overview-grid">
        ${LAB_TRACKS.map((t) => {
          const count = labs.filter((l) => l.track === t.id).length;
          return `<a class="track-overview-card" href="./labs.html#track-${t.id}">
          <div class="track-overview-count">${esc(t.eyebrow)} &middot; ${count} Labs</div>
          <h3>${esc(t.label)}</h3>
          <p>${esc(t.description)}</p>
        </a>`;
        }).join("\n        ")}
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">04 &mdash; Empirical Model Watch &amp; Hardware Benchmarks</div>
      <h2 class="section-title">Live data across cloud frontier, coding sessions &amp; local GPUs</h2>
      <div class="stats-row" style="margin-top:1.25rem">
        <div class="stat-card s-accent">
          <div class="stat-num">${explorer.models.length}</div>
          <div class="stat-label">Roster Models</div>
          <div class="stat-sub">${liveWatch.models.length} live run ${esc(live.liveRunDate)}</div>
        </div>
        <div class="stat-card s-green">
          <div class="stat-num">${topCoding ? `${topCoding.passRate.toFixed(0)}%` : "—"}</div>
          <div class="stat-label">Top Coding Pass@1</div>
          <div class="stat-sub">${topCoding ? esc(shortModelId(topCoding.id)) : `${codingCount} sessions`}</div>
        </div>
        <div class="stat-card s-local">
          <div class="stat-num">${localRecipeCount || explorer.laptopCount}</div>
          <div class="stat-label">Local Recipes</div>
          <div class="stat-sub">M4 Max + Jetson AGX Thor</div>
        </div>
        <div class="stat-card s-yellow">
          <div class="stat-num">${builtLabs}/${labs.length}</div>
          <div class="stat-label">Verified Labs</div>
          <div class="stat-sub">offline smoke PASS</div>
        </div>
      </div>
      <div class="landing-cta-row">
        <a class="btn-primary" href="./models.html">Open Model Explorer &amp; Pareto Frontier &rarr;</a>
        <a class="btn-secondary" href="./local.html">Local Hardware Benchmarks &rarr;</a>
        <a class="btn-secondary" href="./architecture.html">Architecture &amp; Spec Verdicts &rarr;</a>
      </div>
    </section>
  </div>`;

  const scriptHtml = `<script>
    document.querySelectorAll("[data-copy-cmd]").forEach((btn) => {
      btn.addEventListener("click", function () {
        copyTextWithFeedback(this, this.getAttribute("data-copy-cmd") || "", "Copied ✓");
      });
    });
  </script>`;

  return renderShell({
    title: "Umwelten · TheFocus.AI Agent Craft, Surfaces & Evaluation Toolkit",
    description:
      "One Durable Ledger, Many Surfaces: @umwelten/agent, @umwelten/substrate design.md workbench, full-duplex streaming Voice, MCP/A2A protocols, and Model Watch.",
    activeNav: "overview",
    prefix: ".",
    labCount: labs.length,
    bodyHtml,
    scriptHtml,
  });
}

function buildComponentsPage(labs: LoadedLab[]): string {
  const componentZones: Array<{
    zone: string;
    subtitle: string;
    items: Array<{ name: string; slot: string; file: string; desc: string; labSlug: string; labLabel: string }>;
  }> = [
    {
      zone: "Layout, Chrome & Theming (3 Built-Ins)",
      subtitle: "Swappable shells (ADR 0034), single-file design.md runtime tokens, and live metric strips.",
      items: [
        {
          name: "workbench-layout",
          slot: "shell",
          file: "packages/substrate/shell/components/workbench-layout.js",
          desc: "3-rail desktop workbench with zero DOM re-parenting, collapsible rails, dynamic closeable tabs, and WAI-ARIA tablists.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "theme-switcher",
          slot: "panels",
          file: "packages/substrate/shell/components/theme-switcher.js",
          desc: "Runtime preset picker + compact/comfortable/spacious density selector + live design.md CSS inspection.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "kpi-strip",
          slot: "main",
          file: "packages/substrate/shell/components/kpi-strip.js",
          desc: "Responsive metric cards with sparklines, delta chips, and semantic live/warn/danger status colors.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
      ],
    },
    {
      zone: "Left Navigation Rail (3 Built-Ins)",
      subtitle: "Persistent navigation targets for local threads, remote A2A agents, and sandbox files.",
      items: [
        {
          name: "connections",
          slot: "nav",
          file: "packages/substrate/shell/components/connections.js",
          desc: "Lists connected MCP servers, remote URLs, and bearer auth health indicators.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "fleet-connections",
          slot: "nav",
          file: "packages/substrate/shell/components/fleet-connections.js",
          desc: "Multi-node Habitat & A2A agent fleet roster showing live online/idle/in-flight status.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "workspace",
          slot: "nav",
          file: "packages/substrate/shell/components/workspace.js",
          desc: "Navigates git working files, recent commits, and sandboxed artifact previews.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
      ],
    },
    {
      zone: "Center Workspace Views (5 Built-Ins)",
      subtitle: "Primary human collaboration views, forms, tabular drill-downs, and documentation.",
      items: [
        {
          name: "chat",
          slot: "main",
          file: "packages/substrate/shell/components/chat.js",
          desc: "Streaming thread chat with conversation switcher, tool call cards, inline ui:// iframes, and interrupt handling.",
          labSlug: "31-voice-live-dual-brain",
          labLabel: "Dual-Brain Voice",
        },
        {
          name: "beats",
          slot: "panels",
          file: "packages/substrate/shell/components/beats.js",
          desc: "Semantic Beat Lens panel running tool-less side questions & spec checks on forked SQLite entries.",
          labSlug: "28-beat-lens-in-chat",
          labLabel: "Beat Lens",
        },
        {
          name: "data-table",
          slot: "main",
          file: "packages/substrate/shell/components/data-table.js",
          desc: "Sortable tabular inspector wired into cross-component row selection events.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "form-panel",
          slot: "panels",
          file: "packages/substrate/shell/components/form-panel.js",
          desc: "Declarative schema-driven action forms submitting structured parameters back to host endpoints.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "markdown-doc",
          slot: "main",
          file: "packages/substrate/shell/components/markdown-doc.js",
          desc: "Clean typographic Markdown viewer for design.md specs, runbooks, and agent findings.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
      ],
    },
    {
      zone: "Right Inspector & Telemetry (4 Built-Ins)",
      subtitle: "Deep introspection of selected objects, live execution traces, logs, and interactive WebSocket terminals.",
      items: [
        {
          name: "detail-inspector",
          slot: "panels",
          file: "packages/substrate/shell/components/detail-inspector.js",
          desc: "Reactive key/value & Raw JSON inspector synchronized with row/object selections across rails.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "activity-log",
          slot: "panels",
          file: "packages/substrate/shell/components/activity-log.js",
          desc: "Filterable chronological stream of host lifecycle events, errors, and state mutations.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "traces",
          slot: "panels",
          file: "packages/substrate/shell/components/traces.js",
          desc: "Hierarchical execution span timeline showing LLM latency, tool timings, and fork ancestry.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
        {
          name: "terminal",
          slot: "panels",
          file: "packages/substrate/shell/components/terminal.js",
          desc: "Zero-dependency live WebSocket terminal viewer bound to agent sandbox shell streams.",
          labSlug: "32-substrate-layout-stress-test",
          labLabel: "Workbench Gallery",
        },
      ],
    },
    {
      zone: "Custom Drop-In Voice Extensions (3 Panels)",
      subtitle: "Plain ESM plugins auto-mounted from shell.customDir with full bidirectional audio & SQLite sync.",
      items: [
        {
          name: "voice-cascaded",
          slot: "panels (custom)",
          file: "examples/29-voice-cascaded-stream/components/voice-cascaded.js",
          desc: "AudioWorklet mic capture, Multi-Context TTS streaming waveform/log, runtime voice selector dropdown, and instant barge-in.",
          labSlug: "29-voice-cascaded-stream",
          labLabel: "Cascaded Voice",
        },
        {
          name: "voice-byo-edge",
          slot: "panels (custom)",
          file: "examples/30-voice-byo-llm-bridge/components/voice-byo-edge.js",
          desc: "SSE wire telemetry, ElevenLabs / Deepgram / Vapi config generator, HTTP disconnect barge-in test, and mic tester.",
          labSlug: "30-voice-byo-llm-bridge",
          labLabel: "BYO-LLM Edge",
        },
        {
          name: "voice-dual-brain",
          slot: "panels (custom)",
          file: "examples/31-voice-live-dual-brain/components/voice-dual-brain.js",
          desc: "Separate Fast Talker (Gemini 3.8 Live) + Durable Thinker (DurableAgent) lanes, SQLite voice persistence, and GoAway resumption.",
          labSlug: "31-voice-live-dual-brain",
          labLabel: "Dual-Brain Voice",
        },
      ],
    },
  ];

  const presetList = Object.values(THEME_PRESETS).map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description ?? "",
    mode: t.mode,
    bg: t.colors.bg,
    subtle: t.colors.bgSubtle,
    surface: t.colors.surface,
    border: t.colors.border,
    borderStrong: t.colors.borderStrong,
    ink: t.colors.ink,
    ink2: t.colors.ink2,
    action: t.colors.action,
    onAction: t.colors.onAction,
    accent: t.colors.accent,
    radius: t.shape.rMd,
    borderW: t.shape.borderW,
    sans: t.fonts.sans,
    mono: t.fonts.mono,
  }));

  const presetsJson = JSON.stringify(presetList).replace(/<\//g, "<\\/");
  const rootDesignMd = fs.existsSync(path.join(ROOT, "design.md"))
    ? fs.readFileSync(path.join(ROOT, "design.md"), "utf8").trim()
    : "";

  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">@umwelten/substrate &middot; Zero-Build ESM Shell &amp; design.md System</div>
      <h1>15 Workbench Components,<br><em>One design.md</em></h1>
      <p class="hero-subtitle">
        No Webpack, Vite, or React runtime. <code>serveAgent()</code> and <code>createShellHandler()</code> serve semantic HTML + plain ESM modules
        directly into <code>nav</code>, <code>main</code>, and <code>panels</code> slots, restyled at load time from any Markdown <code>design.md</code> file.
      </p>
      <div class="hero-meta">
        <span><strong>0</strong> npm runtime dependencies</span>
        <span><strong>15</strong> built-in shell components</span>
        <span><strong>3</strong> custom voice extensions</span>
        <span><strong>5</strong> built-in presets in <code>theme.ts</code></span>
      </div>
    </div>

    <section class="report-section" id="theme-playground">
      <div class="section-num">01 &mdash; Interactive Live design.md Theme Playground</div>
      <h2 class="section-title">Click any preset from <code>packages/substrate/src/theme.ts</code></h2>
      <p class="body-text">
        Every token below updates the mini 3-rail Substrate workbench instantaneously using the exact palette, border weights, typography, and corner radii returned by <code>parseDesignMd()</code>.
      </p>

      <div class="comp-playground">
        <div class="comp-preset-bar">
          <div class="comp-preset-buttons" id="comp-preset-buttons">
            ${presetList
              .map(
                (p, i) => `<button type="button" class="comp-preset-btn${i === 1 ? " is-active" : ""}" data-preset-id="${esc(p.id)}">${esc(p.name)}</button>`,
              )
              .join("\n            ")}
          </div>
          <span class="cost-cell" id="comp-preset-mode">DARK · 0PX SQUARE · 2PX BORDER</span>
        </div>

        <div class="comp-preview-shell">
          <div class="comp-preview-frame" id="comp-preview-frame">
            <div class="comp-preview-top">
              <span>Shell // Branded Workbench (Live Tokens)</span>
              <span class="comp-preview-badge" id="comp-preview-badge">thefocus-dark-amber</span>
            </div>
            <div class="comp-preview-cols">
              <div class="comp-preview-rail">
                <div class="comp-preview-kicker">Nav Rail [slot="nav"]</div>
                <div class="comp-preview-item is-on">Ontology Metrics</div>
                <div class="comp-preview-item">Company Objects</div>
                <div class="comp-preview-item">Fleet Connections</div>
                <div class="comp-preview-item">Workspace Files</div>
              </div>
              <div class="comp-preview-stage">
                <div class="comp-preview-kicker">Center Stage [slot="main"]</div>
                <div class="comp-preview-item is-on"><strong>KPI Strip:</strong> 42 Active Feeds · 98.4% Pass Rate · 284ms Latency</div>
                <div class="comp-preview-item"><strong>Chat:</strong> User asked about Overdue A/R &rarr; Agent returned split <code>ui://</code> table view cleanly.</div>
              </div>
              <div class="comp-preview-inspector">
                <div class="comp-preview-kicker">Inspector [slot="panels"]</div>
                <div class="comp-preview-item is-on"><strong>Detail Inspector:</strong> feed-02 · Roku · status ok</div>
                <div class="comp-preview-item"><strong>Voice / Beats:</strong> Tool-less fork ready · SQLite synced</div>
              </div>
            </div>
          </div>
        </div>

        <div class="comp-token-strip" id="comp-token-strip"></div>
      </div>
    </section>

    <section class="report-section" id="catalog">
      <div class="section-num">02 &mdash; Complete Component Catalog</div>
      <h2 class="section-title">Built-in panels &amp; custom voice extensions by slot zone</h2>
      ${componentZones
        .map(
          (z) => `<div style="margin-top:2rem">
        <h3 class="sub-title" style="margin-top:0">${esc(z.zone)}</h3>
        <p class="body-text" style="margin-bottom:0.85rem">${esc(z.subtitle)}</p>
        <div class="comp-zone-grid">
          ${z.items
            .map(
              (item) => `<article class="comp-card">
            <div class="comp-card-head">
              <span class="comp-card-name">${esc(item.name)}</span>
              <span class="comp-card-slot">${esc(item.slot)}</span>
            </div>
            <p>${esc(item.desc)}</p>
            <div class="comp-card-foot">
              <span><code>${esc(item.file.split("/").slice(-1)[0])}</code></span>
              <a href="./labs/${esc(item.labSlug)}.html">${esc(item.labLabel)} &rarr;</a>
            </div>
          </article>`,
            )
            .join("\n          ")}
        </div>
      </div>`,
        )
        .join("\n      ")}
    </section>

    <section class="report-section" id="visual-proof">
      <div class="section-num">03 &mdash; Live Screenshots &amp; Usage Recipe</div>
      <h2 class="section-title">Same components, switched via single-file <code>design.md</code></h2>
      <div class="showcase-grid">
        <a class="showcase-card" href="./labs/32-substrate-layout-stress-test.html">
          <div class="showcase-img-wrap">
            <img src="./labs/32-substrate-layout-stress-test/preview.png" alt="Lab 32 Dark and Amber branded shell" />
          </div>
          <div class="showcase-body">
            <div class="showcase-kicker">/branded/shell/ · thefocus-dark-amber</div>
            <h3>TheFocus.AI Dark &amp; Amber</h3>
            <p>Compiled directly from <code>design.md</code> with 0px square corners and 2px borders.</p>
          </div>
        </a>
        <a class="showcase-card" href="./labs/32-substrate-layout-stress-test.html">
          <div class="showcase-img-wrap">
            <img src="./labs/32-substrate-layout-stress-test/habitats-light.png" alt="Lab 32 Habitats Light 15-component catalog" />
          </div>
          <div class="showcase-body">
            <div class="showcase-kicker">/catalog/shell/ · habitats-light</div>
            <h3>Habitats Light (15 Components)</h3>
            <p>Default v0.2 Shell palette without any external stylesheet overrides.</p>
          </div>
        </a>
        <a class="showcase-card" href="./labs/32-substrate-layout-stress-test.html">
          <div class="showcase-img-wrap">
            <img src="./labs/32-substrate-layout-stress-test/gallery.png" alt="Lab 32 live scenario index" />
          </div>
          <div class="showcase-body">
            <div class="showcase-kicker">/ · 6 Live Gallery Routes</div>
            <h3>ADR 0034 Layout Stress Gallery</h3>
            <p>Interactive launcher for 14-tab overflow, Gaia replica, and live layout swaps.</p>
          </div>
        </a>
      </div>

      ${
        rootDesignMd
          ? `<div class="code-sheet" style="margin-top:2rem">
        <div class="code-sheet-head">
          <span class="code-sheet-path">design.md (Canonical Root Theme Spec)</span>
          <button type="button" class="copy-btn-sm" id="copy-design-md-btn">Copy design.md</button>
        </div>
        <pre><code>${esc(rootDesignMd)}</code></pre>
      </div>`
          : ""
      }
    </section>
  </div>`;

  const designMdJson = JSON.stringify(rootDesignMd).replace(/<\//g, "<\\/");
  const scriptHtml = `<script>
  (() => {
    const PRESETS = ${presetsJson};
    const DESIGN_MD_TEXT = ${designMdJson};
    const frame = document.getElementById("comp-preview-frame");
    const badge = document.getElementById("comp-preview-badge");
    const modeEl = document.getElementById("comp-preset-mode");
    const stripEl = document.getElementById("comp-token-strip");
    const buttons = Array.from(document.querySelectorAll("[data-preset-id]"));

    function applyPreset(id) {
      const p = PRESETS.find((x) => x.id === id) || PRESETS[0];
      if (!p || !frame) return;
      frame.style.setProperty("--pv-bg", p.bg);
      frame.style.setProperty("--pv-subtle", p.subtle);
      frame.style.setProperty("--pv-surface", p.surface);
      frame.style.setProperty("--pv-border", p.border);
      frame.style.setProperty("--pv-border-strong", p.borderStrong);
      frame.style.setProperty("--pv-ink", p.ink);
      frame.style.setProperty("--pv-ink2", p.ink2);
      frame.style.setProperty("--pv-action", p.action);
      frame.style.setProperty("--pv-on-action", p.onAction);
      frame.style.setProperty("--pv-accent", p.accent);
      frame.style.setProperty("--pv-radius", p.radius);
      frame.style.setProperty("--pv-border-w", p.borderW);
      frame.style.setProperty("--pv-sans", p.sans);
      frame.style.setProperty("--pv-mono", p.mono);
      if (badge) badge.textContent = p.id;
      if (modeEl) modeEl.textContent = p.mode.toUpperCase() + " · " + p.radius + " RADIUS · " + p.borderW + " BORDER";
      if (stripEl) {
        stripEl.innerHTML = [
          "bg: <code>" + p.bg + "</code>",
          "surface: <code>" + p.surface + "</code>",
          "ink: <code>" + p.ink + "</code>",
          "action: <code>" + p.action + "</code>",
          "border: <code>" + p.borderStrong + "</code>",
        ].join("");
      }
      buttons.forEach((b) => b.classList.toggle("is-active", b.getAttribute("data-preset-id") === p.id));
    }

    buttons.forEach((b) => {
      b.addEventListener("click", () => applyPreset(b.getAttribute("data-preset-id")));
    });
    applyPreset("thefocus-dark-amber");

    document.getElementById("copy-design-md-btn")?.addEventListener("click", function () {
      copyTextWithFeedback(this, DESIGN_MD_TEXT, "Copied design.md ✓");
    });
  })();
  </script>`;

  return renderShell({
    title: "Components & design.md Playground · Umwelten",
    description:
      "Explore all 15 built-in @umwelten/substrate components, 3 Voice extensions, and the interactive design.md theme preset compiler.",
    activeNav: "components",
    prefix: ".",
    labCount: labs.length,
    bodyHtml,
    scriptHtml,
  });
}

function buildModelsPage(
  mockWatch: LiveWatchArtifact,
  liveWatch: LiveWatchArtifact,
  archives: HistoricalArchivesArtifact,
  jevLive: JevLiveArtifact,
  codingBench: CodingBenchArtifact | null,
  labs: LoadedLab[],
  localLabs: LocalModelLabsArtifact | null,
): string {
  const live = summarizeLiveWatch(liveWatch);
  const liveRunDate = live.liveRunDate;
  const costSpreadX =
    live.costTopWinner && live.costTopWinner.cost > 0
      ? Math.round(live.priciestTop.cost / live.costTopWinner.cost)
      : 0;

  const frontDeskPicks: ExamplePick[] = liveWatch.models.length > 0
    ? [
        {
          role: `Cost Pareto (${live.topCombined.toFixed(0)}%)`,
          name: `${live.costTopWinner.provider}:${live.costTopWinner.id}`,
          note: `${live.topCombined.toFixed(1)}% (${live.costTopWinner.reasoningRaw} R, ${live.costTopWinner.codingRaw} C) for ${fmtUsd(live.costTopWinner.cost)} in ${live.costTopWinner.timeSec.toFixed(1)}s (${(live.costTopWinner.tokens?.total ?? 0).toLocaleString()} tok @ ${live.costTopWinner.tokPerSec ?? "—"} tok/s).`,
        },
        {
          role: "Speed Sweet Spot",
          name: `${live.speedTopWinner.provider}:${live.speedTopWinner.id}`,
          note: `${live.speedTopWinner.combined.toFixed(1)}% in ${live.speedTopWinner.timeSec.toFixed(1)}s for ${fmtUsd(live.speedTopWinner.cost)} (${live.speedTopWinner.tokPerSec ?? "—"} tok/s, Elo ${live.speedTopWinner.elo ?? "—"}).`,
        },
        {
          role: "Cheapest Overall",
          name: `${live.cheapestOverall.provider}:${live.cheapestOverall.id}`,
          note: `${live.cheapestOverall.combined.toFixed(1)}% for ${fmtUsd(live.cheapestOverall.cost)} in ${live.cheapestOverall.timeSec.toFixed(1)}s (${(live.cheapestOverall.tokens?.total ?? 0).toLocaleString()} total tokens).`,
        },
        {
          role: "Fastest Overall",
          name: `${live.fastestOverall.provider}:${live.fastestOverall.id}`,
          note: `${live.fastestOverall.combined.toFixed(1)}% in ${live.fastestOverall.timeSec.toFixed(1)}s for ${fmtUsd(live.fastestOverall.cost)} (Elo ${live.fastestOverall.elo ?? "—"}).`,
        },
        {
          role: "Price Spread",
          name: `${live.topTier.length}-way tie at ${live.topCombined.toFixed(1)}%`,
          note: `From ${fmtUsd(live.costTopWinner.cost)} (${shortModelId(live.costTopWinner.id)}) to ${fmtUsd(live.priciestTop.cost)} (${shortModelId(live.priciestTop.id)}) — ${costSpreadX}× cost spread for identical benchmark scores.`,
        },
        {
          role: "Judge & Local",
          name: liveWatch.judgeModel,
          note: `Rubric $${(liveWatch.judgeCostUsd ?? 0).toFixed(3)} + Elo $${(liveWatch.eloJudgeCostUsd ?? 0).toFixed(3)}; ${live.liveOfflineCount} offline local targets skipped. Inspect roster with pnpm run bench:models list or run --group local-ollama.`,
        },
      ]
    : [];

  function mapWatchRows(artifact: LiveWatchArtifact) {
    const totalTasks = artifact.dimensions.reduce((s, d) => s + d.tasks, 0);
    const maxScore = artifact.dimensions.reduce((s, d) => s + d.maxScore, 0);
    return artifact.models.map((m) => {
      const tasks = Object.entries(m.taskBreakdown).flatMap(([dim, items]) =>
        items.map((t) => ({
          dim,
          taskId: t.taskId,
          score: t.score,
          maxScore: t.maxScore,
          costUsd: t.costUsd,
          durationMs: t.durationMs,
          details: t.details,
          reasoningTokens: t.tokens?.reasoning ?? 0,
        })),
      );
      const failedTasks = tasks.filter((t) => t.score < t.maxScore);
      const note =
        failedTasks.length === 0
          ? `${maxScore}/${maxScore} across all ${totalTasks} tasks (${m.reasoningRaw} R, ${m.knowledgeRaw} K, ${m.instructionRaw} I, ${m.codingRaw} C, ${m.toolsRaw} T; Elo ${m.elo ?? "—"}).`
          : `Missed ${failedTasks.map((t) => `${t.taskId}: ${t.score}/${t.maxScore} (${t.details})`).join("; ")}.`;
      return {
        id: m.id,
        provider: m.provider,
        tier: m.tier,
        weights: m.weights,
        reasoningEffort: m.reasoningEffort ?? null,
        effectiveThinkingLevel: m.effectiveThinkingLevel ?? null,
        combined: m.combined,
        reasoning: m.reasoning,
        reasoningRaw: m.reasoningRaw,
        knowledge: m.knowledge,
        knowledgeRaw: m.knowledgeRaw,
        instruction: m.instruction,
        instructionRaw: m.instructionRaw,
        coding: m.coding,
        codingRaw: m.codingRaw,
        tools: m.tools,
        toolsRaw: m.toolsRaw,
        elo: m.elo,
        cost: m.cost,
        timeSec: m.timeSec,
        tokens: m.tokens ?? null,
        tokPerSec: m.tokPerSec ?? null,
        tasks,
        note,
      };
    });
  }

  const offlineProvenanceNote =
    live.liveOfflineCount > 0
      ? ` · ${live.liveOfflineCount} offline local targets skipped (${live.unavailable.map((u) => `${u.provider}:${u.name}`).join(", ")})`
      : "";

  const clientDatasets = {
    roster: {
      label: `${mockWatch.models.length}-Model Matrix · Mock Wiring (${mockWatch.models.length} models · fauxProvider)`,
      provenance: `[MOCK PREVIEW via @earendil-works/pi-ai fauxProvider + real builtinModels() pricing] Recreate offline in 4s with \`pnpm run site:bench\`, or run on device with \`pnpm run site:bench -- --live\`.`,
      hasTools: true,
      rows: mapWatchRows(mockWatch),
    },
    live: {
      label: `Measured Live Run (${liveRunDate} · ${liveWatch.models.length} models · $${liveWatch.totalSuiteCostUsd.toFixed(3)} models / $${live.liveTotalRunCost.toFixed(3)} total)`,
      provenance: `[LIVE MEASURED] Generated ${liveWatch.generatedAt} via \`pnpm run site:bench -- --live\` → reports/data/model-watch-live.json (judge: ${liveWatch.judgeModel} · $${(liveWatch.judgeCostUsd ?? 0).toFixed(3)} rubric + $${(liveWatch.eloJudgeCostUsd ?? 0).toFixed(3)} Elo${offlineProvenanceNote})`,
      hasTools: true,
      rows: mapWatchRows(liveWatch),
    },
    archive: {
      label: `Archived ${archives.showdown.modelCount}-Model Showdown (${archives.showdown.runDate} · ${archives.showdown.modelCount} models · $${archives.showdown.totalCostUsd})`,
      provenance: `[ARCHIVED MEASURED] Extracted verbatim via \`pnpm run site:extract-archives\` from ${archives.showdown.sourceReport}`,
      hasTools: false,
      rows: archives.showdown.rows.map((r) => ({
        id: r.id,
        provider: r.provider,
        tier: r.tier,
        weights: r.weights,
        reasoningEffort: null,
        effectiveThinkingLevel: null,
        combined: r.combined,
        reasoning: r.reasoning,
        reasoningRaw: r.reasoningRaw,
        knowledge: r.knowledge,
        knowledgeRaw: r.knowledgeRaw,
        instruction: r.instruction,
        instructionRaw: r.instructionRaw,
        coding: r.coding,
        codingRaw: r.codingRaw,
        tools: null,
        toolsRaw: "—",
        elo: null,
        cost: r.cost,
        timeSec: r.timeSec,
        tokens: null,
        tokPerSec: null,
        tasks: [],
        note: `Archived Run #${r.rank}: ${r.reasoningRaw} Reason, ${r.knowledgeRaw} Know, ${r.instructionRaw} Instr, ${r.codingRaw} Coding (${r.costRaw}, ${r.timeRaw}).`,
      })),
    },
  };

  const explorer = buildExplorerCatalog(liveWatch);
  const explorerJson = JSON.stringify(explorer.models).replace(/<\//g, "<\\/");
  const datasetsJson = JSON.stringify(clientDatasets).replace(/<\//g, "<\\/");
  const codingBenchJson = JSON.stringify(codingBench).replace(/<\//g, "<\\/");
  const batchRows = archives.headroom.rows.filter((r) => r.aggC1 !== null).slice(0, 6);

  const jevDate = jevLive.executedAt.slice(0, 10);
  const jevNativeP50 = Math.round(jevLive.nativeJev.summary.successfulCallLatencyMs.p50);
  const jevLlmP50 = Math.round(jevLive.llmBaseline.summary.successfulCallLatencyMs.p50);
  const jevSpeedup = (
    jevLive.llmBaseline.summary.successfulCallLatencyMs.p50 /
    Math.max(jevLive.nativeJev.summary.successfulCallLatencyMs.p50, 1)
  ).toFixed(1);
  const jevGroup0 = jevLive.nativeJev.summary.groups[0];
  const jevBrierStr = jevGroup0?.meanBrier != null ? jevGroup0.meanBrier.toFixed(4) : "—";

  const loopModelReasoningTok = live.slowestOrLoopModel?.tokens?.reasoning ?? 0;
  const loopModelTotalTok = live.slowestOrLoopModel?.tokens?.total ?? 0;

  const carWashCardHtml =
    live.carWashStats.count3 > 0
      ? `<h4>${live.carWashStats.count3} of ${live.carWashStats.total} Models Scored 3/5 on <code>car-wash</code> Under ${esc(shortModelId(liveWatch.judgeModel))}</h4>
          <p>
            Judge transcripts praised those ${live.carWashStats.count3} answers as completely correct (&ldquo;the car must physically be at
            the car wash&rdquo;), while only <code>${esc(live.carWashStats.perfectModels.map(shortModelId).join(", ") || "none")}</code> got 5/5 and
            <code>${esc(live.carWashStats.failModels.map(shortModelId).join(", ") || "none")}</code> got 1/5 for recommending walking. Because
            the task rubric defined 1 and 2 without an explicit 5-point anchor, <code>${esc(shortModelId(liveWatch.judgeModel))}</code> inferred a
            1&ndash;3 scale &mdash; a clear rubric calibration bug surfaced immediately by switching judges.
          </p>`
      : `<h4>Judge Split Under ${esc(liveWatch.judgeModel)} Across ${live.carWashStats.total} Models</h4>
          <p>
            On <code>car-wash</code>, <strong>${live.carWashStats.count5}/${live.carWashStats.total}</strong> models scored 5/5 while
            <code>${esc(live.carWashStats.failModels.map(shortModelId).join(", ") || "none")}</code> fell for the 50m walk trap (&le;1/5).
          </p>`;

  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">Umwelten Model Watch &middot; Open vs. Closed &amp; Laptop vs. Cloud Explorer</div>
      <h1>Model Explorer &amp;<br><em>Cost&ndash;Capability Frontier</em></h1>
      <p class="hero-subtitle">
        Browse all <strong>${explorer.models.length}</strong> models in our active roster &mdash; split cleanly across
        <strong>open-weight vs. closed</strong>, <strong>laptop-runnable (&le;31B on Ollama / MLX)</strong> vs. cluster/cloud APIs,
        and <strong>Fable-class vs. workhorse</strong> tiers. Click any model to copy exact <code>pnpm</code> run recipes or jump
        into its measured scores from <a href="https://github.com/The-Focus-AI/umwelten/blob/main/examples/_model-watch/run.ts"><code>examples/_model-watch/run.ts</code></a>.
      </p>
      <div class="hero-meta">
        <span><a href="#explorer">Model Explorer (${explorer.models.length}) &darr;</a></span>
        <span><a href="#coding-bench">Coding Benchmark (${codingBench ? codingBench.tasks.length : 6}) &darr;</a></span>
        <span><a href="#pareto">Legacy 18-Task Watch (${liveWatch.models.length} live) &darr;</a></span>
        <span><a href="./labs.html">Prototyping Labs (${labs.length}) &rarr;</a></span>
        <span><a href="./presentations/durable-agents-architecture/index.html">Architecture Deck (12 slides) &rarr;</a></span>
        <span>Live run: <strong>${esc(liveRunDate)}</strong> &middot; Judge: <code>${esc(liveWatch.judgeModel)}</code></span>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-card s-accent">
        <div class="stat-num">${explorer.models.length}</div>
        <div class="stat-label">Models Tracked</div>
        <div class="stat-sub">${explorer.closedCount} Closed &middot; ${explorer.openCount} Open-Weight (${explorer.totalEndpoints} endpoints)</div>
      </div>
      <div class="stat-card s-local">
        <div class="stat-num">${explorer.laptopCount}</div>
        <div class="stat-label">Fits on Laptop</div>
        <div class="stat-sub">Ollama / M4 Max MLX &middot; ${explorer.pairedLocalCount} paired w/ cloud</div>
      </div>
      <div class="stat-card s-green">
        <div class="stat-num">${explorer.clusterCount}</div>
        <div class="stat-label">Open &middot; Cluster Scale</div>
        <div class="stat-sub">Hosted open weights (OpenRouter)</div>
      </div>
      <div class="stat-card s-yellow">
        <div class="stat-num">${liveWatch.models.length}</div>
        <div class="stat-label">Measured Live (${esc(liveRunDate)})</div>
        <div class="stat-sub">$${live.liveTotalRunCost.toFixed(2)} run incl. ${esc(shortModelId(liveWatch.judgeModel))}</div>
      </div>
    </div>

    <div class="portal-strip" aria-label="Architecture, Prototyping Labs, and Examples">
      <a class="portal-card" href="./labs.html">
        <div>
          <div class="portal-kicker">${labs.length} Labs &middot; Prompt, Build, Learn</div>
          <h3>Build on Pi &amp; Pi Durable, One Thing per Lab</h3>
          <p>Run models locally and through Mycel, durable agents, tools and <code>ui://</code> views, and the coding bench. Each lab is a prompt, the code it produced, and what we learned.</p>
        </div>
        <span class="portal-cta">Browse All ${labs.length} Labs &rarr;</span>
      </a>
      <a class="portal-card is-void" href="./presentations/durable-agents-architecture/index.html">
        <div>
          <div class="portal-kicker">12-Slide Interactive Deck</div>
          <h3>Building &amp; Shipping Durable Client Agents</h3>
          <p>Walks through the Client Environment rethink (Decision D-11), hand-tuned QuickBooks ontology, zero-secret GCP runtime, and A2A 1.0 exposure.</p>
        </div>
        <span class="portal-cta">Launch Slide Deck &rarr;</span>
      </a>
      <a class="portal-card" href="./local.html">
        <div>
          <div class="portal-kicker">M4 Max &middot; Jetson Thor</div>
          <h3>Local Models &amp; Hardware</h3>
          <p>How fast open-weight models run on our own machines, and how they behave under concurrent load.</p>
        </div>
        <span class="portal-cta">Local Models &rarr;</span>
      </a>
    </div>

    <!-- 01 — Front-Door Model Explorer -->
    <section class="report-section" id="explorer">
      <div class="section-num">01 &mdash; Model Landscape &amp; Drill-Down Explorer</div>
      <h2 class="section-title">What is in the suite: Open vs. Closed, Laptop vs. Cloud</h2>
      <p class="body-text">
        Click any bucket below to filter by deployment class, then click a model card to inspect its parameter size,
        local memory footprint, API pricing, live status, and copyable <code>pnpm</code> commands to test it at different thinking levels.
      </p>

      <div class="explorer-buckets" id="explorer-buckets">
        <button type="button" class="explorer-bucket bucket-laptop" data-lane="laptop">
          <span class="bucket-kicker">Open Weight &middot; Local</span>
          <span class="bucket-count">${explorer.laptopCount}</span>
          <span class="bucket-desc">Fits on laptop (&le;31B via Ollama / M4 Max MLX, ${explorer.pairedLocalCount} with cloud parity)</span>
        </button>
        <button type="button" class="explorer-bucket bucket-cluster" data-lane="cluster">
          <span class="bucket-kicker">Open Weight &middot; Cluster</span>
          <span class="bucket-count">${explorer.clusterCount}</span>
          <span class="bucket-desc">Large MoE &amp; flash open weights (Inkling 2 Small, DeepSeek V4 Pro, GLM 5.3, Kimi K3.1)</span>
        </button>
        <button type="button" class="explorer-bucket bucket-fable" data-lane="fable">
          <span class="bucket-kicker">Closed &middot; Fable-Class</span>
          <span class="bucket-count">${explorer.fableCount}</span>
          <span class="bucket-desc">Top-ceiling closed flagships (Claude Fable 5.2, GPT-6.2 Astra, Gemini 4 Carbon/Neon, Wonder, Qwen4 Max)</span>
        </button>
        <button type="button" class="explorer-bucket bucket-workhorse" data-lane="workhorse">
          <span class="bucket-kicker">Closed &middot; Workhorse</span>
          <span class="bucket-count">${explorer.workhorseCount}</span>
          <span class="bucket-desc">Fast &amp; mid-tier API baselines (Gemini 4 Hydrogen, Opus/Sonnet/Haiku 5.5, GPT-6.2 Sol/Luna, Muse Ember)</span>
        </button>
      </div>

      <div class="pareto-frame" style="padding:1.15rem 1.25rem">
        <div class="pareto-toolbar" style="margin-bottom:0.65rem">
          <div class="pareto-toolbar-left" id="explorer-lane-buttons">
            <span class="pareto-toolbar-label">Tier:</span>
            <button type="button" class="filter-btn active" data-lane="all">All Tiers</button>
            <button type="button" class="filter-btn" data-lane="laptop">Fits on Laptop</button>
            <button type="button" class="filter-btn" data-lane="cluster">Open &middot; Cluster</button>
            <button type="button" class="filter-btn" data-lane="fable">Fable-Class</button>
            <button type="button" class="filter-btn" data-lane="workhorse">Workhorse</button>
          </div>
          <div class="pareto-toolbar-left" id="explorer-view-buttons">
            <span class="pareto-toolbar-label">View:</span>
            <button type="button" class="filter-btn active" data-view="cards">Cards by Lane</button>
            <button type="button" class="filter-btn" data-view="table">Matrix Table</button>
          </div>
        </div>

        <div class="table-controls" style="margin-bottom:0.65rem">
          <input type="text" id="explorer-search" placeholder="Search model, lab, provider, or param size..." />
          <span class="pareto-toolbar-left" id="explorer-weights-buttons">
            <button type="button" class="filter-btn active" data-w="all">All Weights</button>
            <button type="button" class="filter-btn" data-w="open">Open Weight</button>
            <button type="button" class="filter-btn" data-w="closed">Closed</button>
          </span>
          <span class="filter-sep">|</span>
          <span class="pareto-toolbar-left" id="explorer-status-buttons">
            <button type="button" class="filter-btn active" data-st="all">All Status</button>
            <button type="button" class="filter-btn" data-st="live">Measured Live</button>
            <button type="button" class="filter-btn" data-st="untested">Not Yet Run</button>
          </span>
        </div>

        <div class="filter-summary" id="explorer-summary" style="margin-bottom:0.85rem"></div>
        <div class="explorer-detail" id="explorer-detail" aria-live="polite"></div>
        <div id="explorer-mount"></div>
      </div>
    </section>

    ${renderCodingBenchSection(codingBench)}

    <!-- 03 — Legacy 18-Task Quick Eval (Saturated on 2026 Models) -->
    <section class="report-section" id="pareto">
      <div class="section-num">03 &mdash; Legacy 18-Task Quick Eval (Saturated on 2026 Models &mdash; Reference &amp; Smoke Baseline)</div>
      <h2 class="section-title">Quick 18-task baseline (${liveWatch.models.length}-model live + ${mockWatch.models.length}-model mock &amp; ${archives.showdown.modelCount}-model archive)</h2>
      <p class="body-text">
        Reference view across our earlier 18 single-turn tasks (${live.liveTotalTasks} tasks / ${live.liveMaxScore} pts, scored by <code>${esc(liveWatch.judgeModel)}</code>).
        Because late-2026 frontier and local models now saturate 95&ndash;100% on most of these single-turn puzzles, capability
        evaluation has shifted to <a href="#coding-bench">Section 02 (Isolated Coding-Session Benchmark)</a>; a 3-task slice remains
        available as a fast connectivity/tok-s check via <code>pnpm run site:bench -- --live --suite smoke</code>.
      </p>

      ${renderModelPicks(
        frontDeskPicks,
        `live measured ${liveRunDate} · judge: ${liveWatch.judgeModel}`,
        "Live Run Highlights",
      )}

      <div class="pareto-frame">
        <div class="pareto-toolbar" style="margin-bottom:0.65rem">
          <div class="pareto-toolbar-left" id="dataset-buttons">
            <span class="pareto-toolbar-label">Dataset:</span>
            <button type="button" class="filter-btn active" data-ds="live">Measured Live Run (${liveWatch.models.length})</button>
            <button type="button" class="filter-btn" data-ds="roster">${mockWatch.models.length}-Model Matrix (Mock)</button>
            <button type="button" class="filter-btn" data-ds="archive">Archived ${archives.showdown.modelCount}-Model Baseline</button>
          </div>
          <div class="pareto-toolbar-left" id="scope-buttons">
            <span class="pareto-toolbar-label">Scope:</span>
            <button type="button" class="filter-btn active" data-scope="all">All</button>
            <button type="button" class="filter-btn" data-scope="cloud">Cloud Only</button>
          </div>
          <div class="pareto-toolbar-left" id="xaxis-buttons">
            <span class="pareto-toolbar-label">X-Axis:</span>
            <button type="button" class="filter-btn active" data-x="cost">Cost (USD)</button>
            <button type="button" class="filter-btn" data-x="timeSec">Time (sec)</button>
          </div>
        </div>

        <div class="pareto-toolbar">
          <div class="pareto-toolbar-left" id="metric-buttons">
            <span class="pareto-toolbar-label">Y-Axis:</span>
            <button type="button" class="filter-btn active" data-metric="combined">Combined</button>
            <button type="button" class="filter-btn" data-metric="coding">Coding</button>
            <button type="button" class="filter-btn" data-metric="instruction">Instruction</button>
            <button type="button" class="filter-btn" data-metric="reasoning">Reasoning</button>
            <button type="button" class="filter-btn" data-metric="knowledge">Knowledge</button>
          </div>
          <div class="pareto-legend">
            <span class="legend-item">
              <span class="legend-swatch" style="border:2px solid var(--signal);background:var(--paper)"></span>
              <span>Pareto Frontier</span>
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="border:2px solid var(--local);background:var(--local-bg)"></span>
              <span>Local $0</span>
            </span>
            <span class="legend-item">
              <span class="legend-swatch" style="background:var(--muted);border-radius:999px;width:8px;height:8px"></span>
              <span>Dominated</span>
            </span>
          </div>
        </div>

        <div class="filter-summary" id="pareto-provenance" style="margin-bottom:0.5rem"></div>
        <div class="pareto-svg-wrap" id="pareto-svg-mount"></div>
        <div class="pareto-inspector" id="pareto-inspector" aria-live="polite"></div>
      </div>

      <h3 class="sub-title">Sortable Leaderboard (<span id="table-ds-title">Measured Live Run</span>)</h3>
      <div class="table-controls">
        <input type="text" id="watch-search" placeholder="Search model or provider..." />
        <button type="button" class="filter-btn active" data-f="all">All</button>
        <button type="button" class="filter-btn" data-f="pareto">Pareto Only</button>
        <button type="button" class="filter-btn" data-f="local">Local ($0)</button>
        <span class="filter-sep">|</span>
        <button type="button" class="filter-btn" data-f="open">Open Weights</button>
        <button type="button" class="filter-btn" data-f="closed">Closed</button>
      </div>
      <div class="filter-summary" id="watch-summary"></div>

      <div class="results-table-wrap">
        <table class="labs-table" id="watch-table">
          <thead>
            <tr>
              <th data-sort="rank">#</th>
              <th data-sort="id">Model</th>
              <th data-sort="provider">Provider</th>
              <th data-sort="effort">Effort</th>
              <th>Status</th>
              <th data-sort="combined">Combined &darr;</th>
              <th data-sort="reasoning">Reason</th>
              <th data-sort="knowledge">Know</th>
              <th data-sort="instruction">Instr</th>
              <th data-sort="coding">Coding</th>
              <th data-sort="tools">Tools</th>
              <th data-sort="elo">Elo</th>
              <th data-sort="totalTokens">Tokens</th>
              <th data-sort="tokPerSec">tok/s</th>
              <th data-sort="cost">Cost</th>
              <th data-sort="timeSec">Time</th>
            </tr>
          </thead>
          <tbody id="watch-tbody"></tbody>
        </table>
      </div>
    </section>

    <!-- 04 — Empirical Findings from This Run -->
    <section class="report-section" id="dispatches">
      <div class="section-num">04 &mdash; Verified Findings From Real Runs</div>
      <h2 class="section-title">What actually happened when we ran the scripts</h2>

      <div class="finding-grid">
        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#01 &middot; Live Cost vs. Speed</span>
            <span class="f-date">${esc(liveRunDate)}</span>
          </div>
          <h4>${live.topTier.length}-Way Tie at ${live.topCombined.toFixed(1)}%: ${esc(shortModelId(live.costTopWinner.id))} (${esc(fmtUsd(live.costTopWinner.cost))}) &amp; ${esc(shortModelId(live.speedTopWinner.id))} (${live.speedTopWinner.timeSec.toFixed(1)}s)</h4>
          <p>
            Open-weight <code>${esc(live.costTopWinner.id)}</code> matched frontier closed models at
            <strong>${live.topCombined.toFixed(1)}%</strong> while costing <strong>${costSpreadX}&times; less</strong> than
            <code>${esc(shortModelId(live.priciestTop.id))}</code> (${esc(fmtUsd(live.priciestTop.cost))}).
            <code>${esc(shortModelId(live.speedTopWinner.id))}</code> hit the same ${live.topCombined.toFixed(1)}% tier in
            <strong>${live.speedTopWinner.timeSec.toFixed(1)}s</strong> (${esc(fmtUsd(live.speedTopWinner.cost))}, Elo ${live.speedTopWinner.elo ?? "—"}).
          </p>
        </article>

        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#02 &middot; Reasoning Token Blowup</span>
            <span class="f-date">${esc(liveRunDate)}</span>
          </div>
          <h4>${esc(shortModelId(live.slowestOrLoopModel.id))} Burned ${loopModelReasoningTok > 0 ? `${loopModelReasoningTok.toLocaleString()} Think Tokens` : `${live.slowestOrLoopModel.timeSec.toFixed(1)}s`} &amp; Scored ${live.slowestOrLoopModel.combined.toFixed(1)}%</h4>
          <p>
            <code>${esc(live.slowestOrLoopModel.id)}</code> spent
            ${loopModelReasoningTok > 0 ? `<strong>${loopModelReasoningTok.toLocaleString()}</strong> reasoning tokens (<strong>${loopModelTotalTok.toLocaleString()}</strong> total) over ` : ""}<strong>${live.slowestOrLoopModel.timeSec.toFixed(1)}s</strong>
            yet scored <strong>${live.slowestOrLoopModel.combined.toFixed(1)}%</strong> (${esc(live.slowestOrLoopModel.codingRaw)} coding,
            ${esc(live.slowestOrLoopModel.reasoningRaw)} reasoning) &mdash; showing why explicit token accounting and <code>--effort</code> sweeps matter.
          </p>
        </article>

        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#03 &middot; Judge Rubric Calibration</span>
            <span class="f-date">${esc(liveRunDate)}</span>
          </div>
          ${carWashCardHtml}
        </article>

        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#04 &middot; Sub-Cent Open Weights &amp; Total Cost</span>
            <span class="f-date">${esc(liveRunDate)}</span>
          </div>
          <h4>${esc(shortModelId(live.cheapestOverall.id))} Hit ${live.cheapestOverall.combined.toFixed(1)}% for ${esc(fmtUsd(live.cheapestOverall.cost))}; Full Run Cost $${live.liveTotalRunCost.toFixed(3)}</h4>
          <p>
            <code>${esc(live.cheapestOverall.id)}</code> completed all ${live.liveTotalTasks} tasks in <strong>${live.cheapestOverall.timeSec.toFixed(1)}s</strong> for
            <strong>${esc(fmtUsd(live.cheapestOverall.cost))}</strong>. Across all ${liveWatch.models.length} live models + <code>${esc(shortModelId(liveWatch.judgeModel))}</code>
            rubric ($${(liveWatch.judgeCostUsd ?? 0).toFixed(3)}) and Elo ($${(liveWatch.eloJudgeCostUsd ?? 0).toFixed(3)}), total spend was
            <strong>$${live.liveTotalRunCost.toFixed(3)}</strong>${live.liveOfflineCount > 0 ? ` (${live.liveOfflineCount} offline <code>llamaswap</code> aliases logged honestly)` : ""}.
          </p>
        </article>

        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#05 &middot; Native Jev Latency</span>
            <span class="f-date">${esc(jevDate)}</span>
          </div>
          <h4>typesafe/jev-1.13 Cut Median Judgment Latency ${esc(jevSpeedup)}&times; (${jevNativeP50}ms vs. ${jevLlmP50}ms)</h4>
          <p>
            Across ${jevLive.caseCount} live cases (and 80 calls in <code>reports/2026-09-20-jev-development-pilot.md</code> for $0.000486 total Mycel debit),
            native Jev hit <code>Brier ${esc(jevBrierStr)}</code> on <code>${esc(jevGroup0?.key ?? "support/binary")}</code> and <code>100%</code> valid accuracy.
          </p>
        </article>

        <article class="finding-card">
          <div class="finding-head">
            <span class="f-num">#06 &middot; M4 Max Serving Physics</span>
            <span class="f-date">${esc(archives.headroom.runDate)}</span>
          </div>
          <h4>Ollama Serializes at c=1; llama-swap Scales Aggregate tok/s 2.9&times;&ndash;6.8&times;</h4>
          <p>
            In <code>${esc(archives.headroom.sourceReport)}</code>, all 9 Ollama models held flat aggregate tok/s
            (0.96&ndash;1.04&times;) with 9&times;&ndash;63&times; TTFT spikes at <code>c=4</code>, while <code>llama-server</code> batched
            <code>gemma-4-E2B</code> to <strong>1,014.3 tok/s</strong>.
          </p>
        </article>
      </div>
    </section>

    <!-- 05 — Local Preview -->
    <section class="report-section" id="local-preview">
      <div class="section-num">05 &mdash; Local Hardware Labs &amp; Concurrency Headroom</div>
      <h2 class="section-title">Apple M4 Max (64 GB), Jetson AGX Thor (122.8 GB) &amp; <code>c=1</code> vs. <code>c=4</code></h2>
      <p class="body-text">
        ${
          localLabs
            ? (() => {
                const totalRecipes = localLabs.machines.reduce(
                  (s, m) => s + m.recipes.length,
                  0,
                );
                const m4Recipes =
                  localLabs.machines.find((m) => m.id === "m4-max")?.recipes ?? [];
                const thorRecipes =
                  localLabs.machines.find((m) => m.id === "thor")?.recipes ?? [];
                const m4BestDec = Math.max(
                  0,
                  ...m4Recipes.map((r) => r.decodePrimary ?? 0),
                );
                const thorBestPre = Math.max(
                  0,
                  ...thorRecipes.map((r) =>
                    Math.max(r.prefill4k ?? 0, r.prefill32k ?? 0),
                  ),
                );
                return `Includes <strong>${totalRecipes}</strong> live local hardware recipes synced from <code>local-model-labs-m4-max</code> (up to <strong>${m4BestDec.toFixed(1)} tok/s</strong> decode) and <code>local-model-labs-thor</code> (up to <strong>${thorBestPre.toLocaleString()} tok/s</strong> prefill), alongside our M4 Max concurrency benchmarks.`;
              })()
            : "Extracted directly by <code>scripts/extract-historical-reports.ts</code>."
        }
        Explore the full matrix on <a href="./local.html#hardware-labs">Local Models &amp; Hardware Labs &rarr;</a>
      </p>

      <div class="results-table-wrap">
        <table class="labs-table">
          <thead>
            <tr>
              <th>Model</th>
              <th>Runtime</th>
              <th>Mode</th>
              <th>agg c=1</th>
              <th>agg c=4</th>
              <th>Scaling</th>
              <th>TTFT (c=1 &rarr; c=4)</th>
            </tr>
          </thead>
          <tbody>
            ${batchRows
              .map(
                (r) => `<tr class="${r.mode === "batching" ? "tier-1" : "tier-4"}">
              <td class="model-cell">${esc(r.model)}</td>
              <td class="cost-cell">${esc(r.runtimeGroup)}</td>
              <td><span class="badge ${r.mode === "batching" ? "badge-green" : "badge-closed"}">${r.mode}</span></td>
              <td class="score-cell">${r.aggC1 === null ? "&mdash;" : r.aggC1.toFixed(1)}</td>
              <td class="combined-cell">${r.aggC4 === null ? "&mdash;" : r.aggC4.toFixed(1)}</td>
              <td class="score-cell ${r.mode === "batching" ? "score-perfect" : "score-low"}">${esc(r.scaling)}</td>
              <td class="time-cell">${esc(r.ttftC1)} &rarr; ${esc(r.ttftC4)}</td>
            </tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>

    <!-- 06 — Labs -->
    <section class="report-section" id="labs">
      <div class="section-num">06 &mdash; Labs (${labs.length})</div>
      <h2 class="section-title">Each lab tests one thing: a prompt, the code it built, and what we learned</h2>
      ${renderLabsByTrack(labs, ".")}
    </section>
  </div>`;

  const scriptHtml = `<script>
  (() => {
    const EXPLORER = ${explorerJson};
    const DATASETS = ${datasetsJson};
    const CODING_BENCH = ${codingBenchJson};
    let expLane = "all";
    let expWeights = "all";
    let expStatus = "all";
    let expView = "cards";
    let expSelectedId = EXPLORER.some((m) => m.canonicalId === "inkling-2-mini")
      ? "inkling-2-mini"
      : (EXPLORER[0]?.canonicalId || "");
    let expSortKey = "lane";
    let expSortAsc = true;

    let currentDs = DATASETS.live.rows.length > 0 ? "live" : "roster";
    let currentScope = "all";
    let currentX = "cost";
    let currentMetric = "combined";
    let selectedKey = "";
    let activeFilter = "all";
    let sortKey = "combined";
    let sortAsc = false;

    function escHtml(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    function fmtCost(c) {
      if (c === 0) return "$0 local";
      if (c < 0.01) return "$" + c.toFixed(4);
      return "$" + c.toFixed(3);
    }

    function fmtTime(s) {
      if (s < 60) return s.toFixed(1) + "s";
      return (s / 60).toFixed(1) + "m";
    }

    function fmtCtx(ctx) {
      if (!ctx) return "&mdash;";
      if (ctx >= 1000000) return (ctx / 1000000).toFixed(ctx % 1000000 === 0 ? 0 : 1) + "M";
      return Math.round(ctx / 1024) + "K";
    }

    function fmtApiPrice(m) {
      if (m.minPromptCost == null) return m.laptopFit ? "$0 local" : "unlisted";
      return "$" + m.minPromptCost + "/$" + m.minCompletionCost + " /M";
    }

    const LANE_META = [
      {
        id: "laptop",
        title: "Open Weights &mdash; Fits on Laptop (Ollama / M4 Max)",
        group: "local-ollama",
        badgeCls: "badge-local",
      },
      {
        id: "cluster",
        title: "Open Weights &mdash; Cluster / Cloud Scale",
        group: "open-weight-cloud",
        badgeCls: "badge-cluster",
      },
      {
        id: "fable",
        title: "Closed Frontier &mdash; Fable-Class Flagships",
        group: "frontier-fable",
        badgeCls: "badge-pareto",
      },
      {
        id: "workhorse",
        title: "Closed Frontier &mdash; Workhorse APIs",
        group: "frontier-workhorse",
        badgeCls: "badge-neutral",
      },
    ];

    function filteredExplorer() {
      const q = (document.getElementById("explorer-search")?.value || "").trim().toLowerCase();
      return EXPLORER.filter((m) => {
        if (expLane !== "all" && m.lane !== expLane) return false;
        if (expWeights !== "all" && m.weights !== expWeights) return false;
        if (expStatus === "live" && !m.bestLive) return false;
        if (expStatus === "untested" && m.bestLive) return false;
        if (q) {
          const hay = [
            m.canonicalId,
            m.title,
            m.lab,
            m.params,
            m.footprint,
            m.tagline,
            ...m.targets.map((t) => t.spec + " " + t.runtimeLabel + " " + t.group),
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    function wireCopyButtons(rootEl) {
      if (!rootEl) return;
      rootEl.querySelectorAll("[data-copy-cmd]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const cmd = btn.getAttribute("data-copy-cmd") || "";
          if (typeof copyTextWithFeedback === "function") {
            copyTextWithFeedback(btn, cmd, "Copied ✓");
          }
        });
      });
    }

    function renderExplorerDetail(m) {
      const el = document.getElementById("explorer-detail");
      if (!el) return;
      if (!m) {
        el.innerHTML = '<div class="inspector-note">No models match the current filter. Clear search or reset tier filters above.</div>';
        return;
      }

      const weightsBadge =
        m.weights === "open"
          ? '<span class="badge badge-open">Open Weight</span>'
          : '<span class="badge badge-closed">Closed API</span>';
      const deployBadge = m.laptopFit
        ? '<span class="badge badge-local">Laptop-Ready &middot; ' + escHtml(m.footprint) + "</span>"
        : m.weights === "open"
          ? '<span class="badge badge-cluster">Cluster Open Weight</span>'
          : '<span class="badge badge-neutral">Cloud API Only</span>';
      const statusBadge = m.bestLive
        ? '<span class="badge badge-green">' + m.bestLive.combined.toFixed(1) + "% Measured Live</span>"
        : '<span class="badge badge-pending">Not Yet Run Live</span>';

      const primaryTarget = m.targets.find((t) => t.tier === "cloud") || m.targets[0];
      const ollamaTarget = m.targets.find((t) => t.group === "local-ollama");
      const labTarget = m.targets.find((t) => t.group === "local-lab");
      const localTarget = ollamaTarget || labTarget;

      const cmds = [];
      if (primaryTarget) {
        const effArg = m.defaultEfforts.length > 0 ? " --effort " + m.defaultEfforts.join(",") : "";
        cmds.push({
          label: "Coding Bench (6 git-checkout tasks · " + primaryTarget.runtimeLabel + ")",
          cmd: "pnpm run bench:code -- --live --merge --models \\"" + primaryTarget.spec + "\\"" + effArg,
        });
        cmds.push({
          label: "Coding Bench w/ verify-on-yield extension",
          cmd: "pnpm run bench:code -- --live --merge --models \\"" + primaryTarget.spec + "\\"" + effArg + " --extensions pi-default,verify-on-yield",
        });
      }
      if (ollamaTarget) {
        cmds.push({
          label: "Local Ollama Coding Bench (off, low, high)",
          cmd: "pnpm run bench:code -- --live --merge --models \\"" + ollamaTarget.spec + "\\" --effort off,low,high",
        });
      }
      if (labTarget) {
        cmds.push({
          label: "M4 Max Lab Coding Bench (local-lab)",
          cmd: "pnpm run bench:code -- --live --merge --group local-lab",
        });
      }
      if (primaryTarget) {
        cmds.push({
          label: "3-Task Smoke Check (fast tok/s & tool sanity)",
          cmd: "pnpm run site:bench -- --live --suite smoke --models \\"" + primaryTarget.spec + "\\"",
        });
      }

      const targetsHtml = m.targets
        .map((t) => {
          const liveHtml =
            t.liveMatches.length > 0
              ? t.liveMatches
                  .map(
                    (lm) =>
                      '<span class="badge badge-green">' +
                      lm.combined.toFixed(1) +
                      "% (" +
                      escHtml(lm.effort) +
                      " &middot; " +
                      fmtCost(lm.cost) +
                      " &middot; " +
                      fmtTime(lm.timeSec) +
                      ")</span>" +
                      ' <button type="button" class="storyline-btn jump-pareto-btn" data-row-key="' +
                      escHtml(lm.rowKey) +
                      '">Pareto &darr;</button>',
                  )
                  .join(" ")
              : '<span class="badge badge-pending">Not run</span>';
          const metaLine = t.baseUrl ? escHtml(t.baseUrl) + " &middot; " + escHtml(t.priceLabel) : escHtml(t.priceLabel);
          return (
            '<div class="explorer-target-row">' +
            '<div>' +
            '<div><span class="runtime-chip">' +
            escHtml(t.runtimeLabel) +
            '</span> <span class="explorer-target-spec">' +
            escHtml(t.spec) +
            "</span></div>" +
            '<div class="explorer-target-meta">' +
            escHtml(t.group) +
            " &middot; " +
            metaLine +
            "</div>" +
            "</div>" +
            '<div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap">' +
            liveHtml +
            "</div>" +
            "</div>"
          );
        })
        .join("");

      const cmdsHtml = cmds
        .map(
          (c) =>
            '<div class="cmd-row">' +
            '<div class="cmd-row-head">' +
            '<span class="cmd-row-label">' +
            escHtml(c.label) +
            "</span>" +
            '<button type="button" class="storyline-btn" data-copy-cmd="' +
            escHtml(c.cmd) +
            '">Copy Cmd</button>' +
            "</div>" +
            "<code>" +
            escHtml(c.cmd) +
            "</code>" +
            "</div>",
        )
        .join("");

      const jumpAllBtn = m.bestLive
        ? '<button type="button" class="storyline-btn storyline-btn--primary jump-pareto-btn" data-row-key="' +
          escHtml(m.bestLive.rowKey) +
          '">Inspect ' +
          escHtml(m.bestLive.combined.toFixed(1) + "%") +
          " in Pareto &darr;</button>"
        : "";

      el.innerHTML =
        '<div class="explorer-detail-head">' +
        "<div>" +
        '<div class="explorer-detail-title">' +
        escHtml(m.title) +
        ' <span style="font-weight:500;color:var(--muted);font-size:0.86rem">&middot; ' +
        escHtml(m.lab) +
        "</span></div>" +
        '<div class="explorer-detail-sub">' +
        escHtml(m.tagline) +
        "</div>" +
        "</div>" +
        '<div style="display:flex;gap:0.4rem;align-items:center;flex-wrap:wrap">' +
        weightsBadge +
        deployBadge +
        statusBadge +
        jumpAllBtn +
        "</div>" +
        "</div>" +
        '<div class="explorer-detail-specs">' +
        '<div class="explorer-spec-cell"><span>Parameters</span><strong>' +
        escHtml(m.params) +
        "</strong></div>" +
        '<div class="explorer-spec-cell"><span>Laptop Fit</span><strong>' +
        (m.laptopFit ? "Yes (" + escHtml(m.footprint) + ")" : "No (" + escHtml(m.footprint) + ")") +
        "</strong></div>" +
        '<div class="explorer-spec-cell"><span>Context</span><strong>' +
        fmtCtx(m.contextLength) +
        "</strong></div>" +
        '<div class="explorer-spec-cell"><span>API Price</span><strong>' +
        escHtml(fmtApiPrice(m)) +
        "</strong></div>" +
        '<div class="explorer-spec-cell"><span>Default Efforts</span><strong>' +
        escHtml(m.defaultEfforts.join(", ") || "default") +
        "</strong></div>" +
        "</div>" +
        '<div class="explorer-detail-body">' +
        '<div><div class="cmd-row-label" style="margin-bottom:0.45rem">Configured Runtimes &amp; Measured Runs</div><div class="explorer-targets-list">' +
        targetsHtml +
        "</div></div>" +
        '<div><div class="cmd-row-label" style="margin-bottom:0.45rem">Recipes to Run / Merge This Model</div><div class="cmd-list">' +
        cmdsHtml +
        "</div></div>" +
        "</div>";

      wireCopyButtons(el);
      el.querySelectorAll(".jump-pareto-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          jumpToParetoModel(btn.getAttribute("data-row-key") || "");
        });
      });
    }

    function renderExplorer() {
      const mount = document.getElementById("explorer-mount");
      const summaryEl = document.getElementById("explorer-summary");
      if (!mount) return;

      const filtered = filteredExplorer();
      if (filtered.length > 0 && !filtered.some((m) => m.canonicalId === expSelectedId)) {
        expSelectedId = filtered[0].canonicalId;
      }

      document.querySelectorAll("#explorer-buckets .explorer-bucket").forEach((b) => {
        b.classList.toggle("is-active", b.getAttribute("data-lane") === expLane);
      });
      document.querySelectorAll("#explorer-lane-buttons button[data-lane]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-lane") === expLane);
      });

      const lapCount = filtered.filter((m) => m.laptopFit).length;
      const openCount = filtered.filter((m) => m.weights === "open").length;
      const liveCount = filtered.filter((m) => Boolean(m.bestLive)).length;
      if (summaryEl) {
        summaryEl.textContent =
          "Showing " +
          filtered.length +
          " of " +
          EXPLORER.length +
          " canonical models (" +
          lapCount +
          " laptop-runnable · " +
          openCount +
          " open-weight · " +
          liveCount +
          " measured live)";
      }

      const selectedModel =
        filtered.find((m) => m.canonicalId === expSelectedId) ||
        EXPLORER.find((m) => m.canonicalId === expSelectedId) ||
        filtered[0] ||
        null;
      renderExplorerDetail(selectedModel);

      if (filtered.length === 0) {
        mount.innerHTML = '<div class="inspector-note" style="padding:1rem 0">No matching models in the explorer.</div>';
        return;
      }

      if (expView === "cards") {
        mount.innerHTML = LANE_META.map((lane) => {
          const items = filtered.filter((m) => m.lane === lane.id);
          if (items.length === 0) return "";
          const grpCmd = "pnpm run site:bench -- --live --merge --group " + lane.group;
          const cardsHtml = items
            .map((m) => {
              const selCls = m.canonicalId === expSelectedId ? " is-selected" : "";
              const weightsB =
                m.weights === "open"
                  ? '<span class="badge badge-open">Open</span>'
                  : '<span class="badge badge-closed">Closed</span>';
              const lapB = m.laptopFit
                ? '<span class="badge badge-local">Laptop</span>'
                : m.weights === "open"
                  ? '<span class="badge badge-cluster">Cluster</span>'
                  : '<span class="badge badge-neutral">Cloud</span>';
              const liveB = m.bestLive
                ? '<span class="badge badge-green">' + m.bestLive.combined.toFixed(1) + "% LIVE</span>"
                : '<span class="badge badge-pending">Not run</span>';
              const runtimes = [...new Set(m.targets.map((t) => t.runtimeLabel))]
                .map((r) => '<span class="runtime-chip">' + escHtml(r) + "</span>")
                .join("");
              return (
                '<button type="button" class="explorer-card lane-' +
                escHtml(m.lane) +
                selCls +
                '" data-exp-id="' +
                escHtml(m.canonicalId) +
                '">' +
                '<div class="explorer-card-top">' +
                '<span class="explorer-card-lab">' +
                escHtml(m.lab) +
                "</span>" +
                liveB +
                "</div>" +
                '<div class="explorer-card-name">' +
                escHtml(m.title) +
                "</div>" +
                '<div class="explorer-card-badges">' +
                weightsB +
                lapB +
                "</div>" +
                '<div class="explorer-card-specs">' +
                escHtml(m.params) +
                " &middot; " +
                fmtCtx(m.contextLength) +
                " &middot; " +
                escHtml(fmtApiPrice(m)) +
                "</div>" +
                '<div class="explorer-card-runtimes">' +
                runtimes +
                "</div>" +
                '<div class="explorer-card-tagline">' +
                escHtml(m.tagline) +
                "</div>" +
                "</button>"
              );
            })
            .join("");

          return (
            '<div class="explorer-lane">' +
            '<div class="explorer-lane-head">' +
            '<div class="explorer-lane-title">' +
            '<span>' +
            lane.title +
            "</span>" +
            '<span class="badge ' +
            lane.badgeCls +
            '">' +
            items.length +
            "</span>" +
            "</div>" +
            '<button type="button" class="storyline-btn" data-copy-cmd="' +
            escHtml(grpCmd) +
            '">Copy Group Cmd (' +
            escHtml(lane.group) +
            ")</button>" +
            "</div>" +
            '<div class="explorer-grid">' +
            cardsHtml +
            "</div>" +
            "</div>"
          );
        }).join("");

        wireCopyButtons(mount);
        mount.querySelectorAll(".explorer-card[data-exp-id]").forEach((card) => {
          card.addEventListener("click", () => {
            expSelectedId = card.getAttribute("data-exp-id") || expSelectedId;
            renderExplorer();
            document.getElementById("explorer-detail")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          });
        });
      } else {
        const laneRank = { laptop: 0, cluster: 1, fable: 2, workhorse: 3 };
        const sorted = [...filtered].sort((a, b) => {
          const valOf = (x) => {
            if (expSortKey === "lane") return laneRank[x.lane] ?? 9;
            if (expSortKey === "price") return x.minCompletionCost ?? 0;
            if (expSortKey === "live") return x.bestLive ? x.bestLive.combined : null;
            if (expSortKey === "ctx") return x.contextLength ?? null;
            return x[expSortKey] ?? "";
          };
          const av = valOf(a);
          const bv = valOf(b);
          if (av === null && bv === null) return 0;
          if (av === null) return 1;
          if (bv === null) return -1;
          if (typeof av === "boolean") return expSortAsc ? Number(bv) - Number(av) : Number(av) - Number(bv);
          if (typeof av === "string") return expSortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          return expSortAsc ? av - bv : bv - av;
        });

        mount.innerHTML =
          '<div class="results-table-wrap"><table class="labs-table" id="explorer-table"><thead><tr>' +
          '<th data-exp-sort="title">Model</th>' +
          '<th data-exp-sort="lab">Lab</th>' +
          '<th data-exp-sort="weights">Weights</th>' +
          '<th data-exp-sort="laptopFit">Laptop</th>' +
          '<th data-exp-sort="lane">Tier</th>' +
          '<th data-exp-sort="params">Params / Mem</th>' +
          "<th>Runtimes</th>" +
          '<th data-exp-sort="price">API Price</th>' +
          '<th data-exp-sort="ctx">Ctx</th>' +
          '<th data-exp-sort="live">Live</th>' +
          "</tr></thead><tbody>" +
          sorted
            .map((m) => {
              const rowCls =
                m.canonicalId === expSelectedId
                  ? "tier-2"
                  : m.laptopFit
                    ? "tier-local"
                    : m.lane === "fable"
                      ? "tier-1"
                      : "";
              const runtimes = [...new Set(m.targets.map((t) => t.runtimeLabel))].join(", ");
              const liveCell = m.bestLive
                ? '<span class="badge badge-green">' + m.bestLive.combined.toFixed(1) + "%</span>"
                : '<span class="badge badge-pending">&mdash;</span>';
              return (
                '<tr class="' +
                rowCls +
                '" style="cursor:pointer" data-exp-id="' +
                escHtml(m.canonicalId) +
                '">' +
                '<td class="model-cell">' +
                escHtml(m.title) +
                "</td>" +
                '<td class="cost-cell">' +
                escHtml(m.lab) +
                "</td>" +
                '<td><span class="badge ' +
                (m.weights === "open" ? "badge-open" : "badge-closed") +
                '">' +
                escHtml(m.weights) +
                "</span></td>" +
                "<td>" +
                (m.laptopFit ? '<span class="badge badge-local">Yes</span>' : '<span class="cost-cell">No</span>') +
                "</td>" +
                '<td class="cost-cell">' +
                escHtml(m.lane) +
                "</td>" +
                '<td class="cost-cell">' +
                escHtml(m.params + (m.laptopFit ? " · " + m.footprint : "")) +
                "</td>" +
                '<td class="cost-cell">' +
                escHtml(runtimes) +
                "</td>" +
                '<td class="cost-cell">' +
                escHtml(fmtApiPrice(m)) +
                "</td>" +
                '<td class="cost-cell">' +
                fmtCtx(m.contextLength) +
                "</td>" +
                "<td>" +
                liveCell +
                "</td>" +
                "</tr>"
              );
            })
            .join("") +
          "</tbody></table></div>";

        mount.querySelectorAll("th[data-exp-sort]").forEach((th) => {
          th.style.cursor = "pointer";
          th.addEventListener("click", () => {
            const k = th.getAttribute("data-exp-sort") || "lane";
            if (expSortKey === k) expSortAsc = !expSortAsc;
            else {
              expSortKey = k;
              expSortAsc = k !== "live" && k !== "ctx";
            }
            renderExplorer();
          });
        });
        mount.querySelectorAll("tr[data-exp-id]").forEach((tr) => {
          tr.addEventListener("click", () => {
            expSelectedId = tr.getAttribute("data-exp-id") || expSelectedId;
            renderExplorer();
            document.getElementById("explorer-detail")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
          });
        });
      }
    }

    function rows() {
      return DATASETS[currentDs].rows;
    }

    function scopedRows() {
      const all = rows();
      if (currentScope === "cloud") {
        const cloud = all.filter((m) => m.tier !== "local");
        return cloud.length > 0 ? cloud : all;
      }
      return all;
    }

    function keyOf(m) {
      const eff = m.reasoningEffort && m.reasoningEffort !== "default" ? "::" + m.reasoningEffort : "";
      return m.id + "::" + m.provider + eff;
    }

    function computeParetoIds(list, xKey, yKey) {
      const sorted = [...list].sort((a, b) => {
        if (a[xKey] !== b[xKey]) return a[xKey] - b[xKey];
        return b[yKey] - a[yKey];
      });
      const pareto = new Set();
      let best = -Infinity;
      let bestX = -Infinity;
      for (const m of sorted) {
        const val = m[yKey];
        if (val > best) {
          pareto.add(keyOf(m));
          best = val;
          bestX = m[xKey];
        } else if (val === best && m[xKey] === bestX) {
          pareto.add(keyOf(m));
        }
      }
      return pareto;
    }

    function shortLabel(m) {
      const base = m.id.replace(/^(anthropic|openai|qwen|deepseek|x-ai|moonshotai|mistralai|meta-llama|z-ai|nvidia|google|inception|minimax)\\//, "");
      return m.reasoningEffort && m.reasoningEffort !== "default"
        ? base + "@" + m.reasoningEffort
        : base;
    }

    function updateInspector(m, paretoSet) {
      const el = document.getElementById("pareto-inspector");
      if (!el || !m) return;
      const isP = paretoSet.has(keyOf(m));
      const badge = m.cost === 0 && currentX === "cost"
        ? (isP
            ? '<span class="badge badge-local">Local $0 Pareto</span>'
            : '<span class="badge badge-neutral">Local $0 (Dominated)</span>')
        : isP
          ? '<span class="badge badge-pareto">Pareto Frontier</span>'
          : '<span class="badge badge-neutral">Dominated</span>';
      const effMeta = m.reasoningEffort
        ? " &middot; effort: " + escHtml(m.reasoningEffort) + (m.effectiveThinkingLevel && m.effectiveThinkingLevel !== m.reasoningEffort ? " (" + escHtml(m.effectiveThinkingLevel) + ")" : "")
        : "";
      const tokMeta = m.tokens
        ? " &middot; " + m.tokens.total.toLocaleString() + " tok" + (m.tokens.reasoning ? " (" + m.tokens.reasoning.toLocaleString() + " think)" : "") + (m.tokPerSec ? " &middot; " + m.tokPerSec + " tok/s" : "")
        : "";
      const eloMeta = m.elo != null ? " &middot; Elo " + m.elo : "";
      const taskChips = Array.isArray(m.tasks) && m.tasks.length > 0
        ? '<div class="pareto-inspector-tasks">' + m.tasks.map((t) => {
            const cls = t.score >= t.maxScore ? "is-pass" : t.score > 0 ? "is-partial" : "is-fail";
            const tip = escHtml(t.dim + "/" + t.taskId + ": " + t.score + "/" + t.maxScore + " · " + fmtCost(t.costUsd) + " · " + (t.durationMs / 1000).toFixed(1) + "s — " + t.details);
            return '<span class="task-chip ' + cls + '" title="' + tip + '">' + escHtml(t.taskId) + " " + t.score + "/" + t.maxScore + "</span>";
          }).join("") + "</div>"
        : "";
      el.innerHTML = \`
        <div>
          <div class="inspector-name">\${escHtml(m.id)}\${m.reasoningEffort && m.reasoningEffort !== "default" ? " @" + escHtml(m.reasoningEffort) : ""}</div>
          <div class="inspector-meta">\${escHtml(m.provider)} &middot; \${escHtml(m.weights)} weights &middot; \${fmtCost(m.cost)} &middot; \${fmtTime(m.timeSec)}\${eloMeta}\${effMeta}\${tokMeta} &nbsp;\${badge}</div>
        </div>
        <div class="inspector-bars">
          <div class="inspector-dim">Comb<strong>\${m.combined.toFixed(1)}%</strong></div>
          <div class="inspector-dim">Reason<strong>\${escHtml(m.reasoningRaw)}</strong></div>
          <div class="inspector-dim">Know<strong>\${escHtml(m.knowledgeRaw)}</strong></div>
          <div class="inspector-dim">Instr<strong>\${escHtml(m.instructionRaw)}</strong></div>
          <div class="inspector-dim">Coding<strong>\${escHtml(m.codingRaw)}</strong></div>
          <div class="inspector-dim">Tools<strong>\${m.tools == null ? "&mdash;" : escHtml(m.toolsRaw)}</strong></div>
        </div>
        <div class="inspector-note">\${escHtml(m.note)}</div>
        \${taskChips}
      \`;
    }

    function svgPal() {
      const s = getComputedStyle(document.documentElement);
      const get = (k, fb) => (s.getPropertyValue(k) || "").trim() || fb;
      return {
        ink: get("--ink", "#F3F1EA"),
        paper: get("--paper", "#1A1E26"),
        muted: get("--muted", "#8D929C"),
        signal: get("--signal", "#F2B33D"),
        local: get("--local", "#C084FC"),
        localBg: get("--local-bg", "rgba(192,132,252,0.14)"),
        danger: get("--red", "#F87171"),
        grid: get("--border", "rgba(255,255,255,0.12)"),
      };
    }

    function renderChart() {
      const pal = svgPal();
      const mount = document.getElementById("pareto-svg-mount");
      if (!mount) return;
      const list = scopedRows();
      document.getElementById("pareto-provenance").textContent = DATASETS[currentDs].provenance;
      document.getElementById("table-ds-title").textContent = DATASETS[currentDs].label + (currentScope === "cloud" ? " · Cloud Only" : "");

      const paretoSet = computeParetoIds(list, currentX, currentMetric);
      const W = 920, H = 415;
      const padL = 62, padR = 32, padT = 42, padB = 48;
      const hasZeroCost = currentX === "cost" && list.some((m) => m.cost === 0);
      const localLaneW = hasZeroCost ? 88 : 0;
      const apiLeft = padL + (hasZeroCost ? localLaneW + 26 : 18);
      const apiRight = W - padR;

      const vals = list.map((m) => m[currentMetric] ?? 0);
      const minVal = Math.min(...vals);
      const yMin = Math.max(0, Math.min(90, Math.floor(minVal / 5) * 5 - 3));
      const yMax = 102.2;

      const posX = list.map((m) => m[currentX]).filter((v) => v > 0);
      const minPos = posX.length > 0 ? Math.min(...posX) : 0.001;
      const maxPos = posX.length > 0 ? Math.max(...posX) : 0.1;
      const logMin = Math.log10(minPos * 0.72);
      const logMax = Math.log10(maxPos * 1.35);

      function xOf(val, idxInZero) {
        if (val === 0 && hasZeroCost) {
          return padL + 18 + Math.min(54, (idxInZero || 0) * 5);
        }
        const t = (Math.log10(Math.max(val, 1e-6)) - logMin) / Math.max(0.001, logMax - logMin);
        return apiLeft + Math.max(0, Math.min(1, t)) * (apiRight - apiLeft);
      }

      function yOf(v) {
        const t = (v - yMin) / (yMax - yMin);
        return (H - padB) - Math.max(0, Math.min(1, t)) * (H - padT - padB);
      }

      const zeros = list.filter((m) => m[currentX] === 0).sort((a, b) => b[currentMetric] - a[currentMetric]);
      const zeroIdx = new Map(zeros.map((m, i) => [keyOf(m), i]));
      const pts = list.map((m) => ({
        m,
        k: keyOf(m),
        x: xOf(m[currentX], zeroIdx.get(keyOf(m)) || 0),
        y: yOf(m[currentMetric] ?? 0),
        pareto: paretoSet.has(keyOf(m)),
      }));

      const frontierPts = pts
        .filter((p) => p.pareto)
        .sort((a, b) => a.m[currentX] - b.m[currentX] || b.m[currentMetric] - a.m[currentMetric]);

      let stepPath = "";
      for (let i = 0; i < frontierPts.length; i++) {
        const p = frontierPts[i];
        if (i === 0) stepPath += \`M \${p.x.toFixed(1)} \${p.y.toFixed(1)}\`;
        else {
          const prev = frontierPts[i - 1];
          stepPath += \` L \${p.x.toFixed(1)} \${prev.y.toFixed(1)} L \${p.x.toFixed(1)} \${p.y.toFixed(1)}\`;
        }
      }
      if (frontierPts.length > 0) {
        const last = frontierPts[frontierPts.length - 1];
        stepPath += \` L \${apiRight} \${last.y.toFixed(1)}\`;
      }

      const ySpan = 100 - yMin;
      const yStep = ySpan > 40 ? 20 : ySpan > 18 ? 10 : 2;
      let yGrid = "";
      for (let v = Math.ceil(yMin / yStep) * yStep; v <= 100; v += yStep) {
        const y = yOf(v);
        yGrid += \`<line x1="\${padL}" y1="\${y.toFixed(1)}" x2="\${apiRight}" y2="\${y.toFixed(1)}" stroke="\${pal.grid}" stroke-width="1"/>\`;
        yGrid += \`<text x="\${padL - 8}" y="\${(y + 4).toFixed(1)}" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="\${pal.muted}">\${v}%</text>\`;
      }

      const tickCandidates = currentX === "cost"
        ? [0.001, 0.002, 0.005, 0.01, 0.03, 0.10, 0.30, 1.00]
        : [15, 30, 60, 120, 300, 900, 3600];
      const xTicks = posX.length > 0 ? tickCandidates.filter((t) => t >= minPos * 0.7 && t <= maxPos * 1.35) : [];
      let xGrid = "";
      for (const tk of xTicks) {
        const x = xOf(tk, 0);
        const lbl = currentX === "cost" ? (tk < 0.01 ? "$" + tk.toFixed(3) : "$" + tk.toFixed(2)) : fmtTime(tk);
        xGrid += \`<line x1="\${x.toFixed(1)}" y1="\${padT - 12}" x2="\${x.toFixed(1)}" y2="\${H - padB}" stroke="\${pal.grid}" stroke-width="1"/>\`;
        xGrid += \`<text x="\${x.toFixed(1)}" y="\${H - padB + 18}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" fill="\${pal.muted}">\${lbl}</text>\`;
      }

      // Label Pareto models and (when <= 20 models) all points that fit without collision
      const labelCandidates = pts
        .filter(
          (p) =>
            p.pareto ||
            list.length <= 20 ||
            p.m.id === "gemini-3.8-flash" ||
            p.m.id === "gemini-4-hydrogen" ||
            p.m.id === "claude-sonnet-5-5",
        )
        .sort(
          (a, b) =>
            (b.pareto ? 1 : 0) - (a.pareto ? 1 : 0) ||
            (b.m[currentMetric] ?? 0) - (a.m[currentMetric] ?? 0) ||
            a.x - b.x,
        );

      const placed = [];
      for (const p of labelCandidates) {
        const text = shortLabel(p.m);
        const w = text.length * 6.5 + 6;
        const h = 14;
        const candidates = p.pareto
          ? [
              { dx: 0, dy: -13, anchor: "middle" },
              { dx: -10, dy: -11, anchor: "end" },
              { dx: 11, dy: -11, anchor: "start" },
              { dx: 12, dy: 16, anchor: "start" },
              { dx: -12, dy: 16, anchor: "end" },
            ]
          : [
              { dx: 10, dy: 16, anchor: "start" },
              { dx: -10, dy: 16, anchor: "end" },
              { dx: 0, dy: 18, anchor: "middle" },
              { dx: -10, dy: -12, anchor: "end" },
            ];
        for (const c of candidates) {
          let lx = p.x + c.dx;
          let ly = p.y + c.dy;
          let x1 = c.anchor === "end" ? lx - w : c.anchor === "middle" ? lx - w / 2 : lx;
          let x2 = x1 + w;
          if (x1 < padL + 4) { const s = (padL + 4) - x1; lx += s; x1 += s; x2 += s; }
          if (x2 > apiRight - 4) { const s = x2 - (apiRight - 4); lx -= s; x1 -= s; x2 -= s; }
          ly = Math.max(padT - 6, Math.min(H - padB - 6, ly));
          const y1 = ly - h + 3;
          const y2 = ly + 3;
          const overlapsLabel = placed.some((b) => !(x2 + 5 < b.x1 || x1 - 5 > b.x2 || y2 + 3 < b.y1 || y1 - 3 > b.y2));
          const overlapsNode = pts.some((o) => o.k !== p.k && o.x >= x1 - 4 && o.x <= x2 + 4 && o.y >= y1 - 3 && o.y <= y2 + 3);
          if (!overlapsLabel && !overlapsNode) {
            placed.push({ p, text, lx, ly, anchor: c.anchor, x1, x2, y1, y2 });
            break;
          }
        }
      }

      const nodesSvg = pts.map((p) => {
        const sel = p.k === selectedKey;
        const isLocal = p.m.tier === "local";
        const stroke = isLocal ? pal.local : pal.signal;
        const ek = escHtml(p.k);
        if (p.pareto) {
          const sz = sel ? 12 : 10;
          const half = sz / 2;
          return \`<g class="chart-pt" data-key="\${ek}" style="cursor:pointer">
            \${sel ? \`<rect x="\${(p.x - 9).toFixed(1)}" y="\${(p.y - 9).toFixed(1)}" width="18" height="18" fill="none" stroke="\${pal.danger}" stroke-width="1.5"/>\` : ""}
            <rect x="\${(p.x - half).toFixed(1)}" y="\${(p.y - half).toFixed(1)}" width="\${sz}" height="\${sz}" fill="\${pal.paper}" stroke="\${stroke}" stroke-width="2"/>
            <rect x="\${(p.x - 2).toFixed(1)}" y="\${(p.y - 2).toFixed(1)}" width="4" height="4" fill="\${stroke}"/>
          </g>\`;
        }
        const fill = isLocal ? pal.local : pal.muted;
        return \`<g class="chart-pt" data-key="\${ek}" style="cursor:pointer">
          \${sel ? \`<circle cx="\${p.x.toFixed(1)}" cy="\${p.y.toFixed(1)}" r="8" fill="none" stroke="\${pal.danger}" stroke-width="1.5"/>\` : ""}
          <circle cx="\${p.x.toFixed(1)}" cy="\${p.y.toFixed(1)}" r="4.8" fill="\${fill}" fill-opacity="0.82" stroke="\${pal.paper}" stroke-width="1"/>
        </g>\`;
      }).join("");

      const labelsSvg = placed.map((l) => {
        const color = l.p.pareto ? (l.p.m.tier === "local" ? pal.local : pal.ink) : pal.muted;
        const weight = l.p.pareto ? "600" : "500";
        const halo = pal.paper;
        const targetY = l.ly < l.p.y ? l.ly + 2 : l.ly - 9;
        const targetX = Math.max(l.x1 + 4, Math.min(l.x2 - 4, l.p.x));
        return \`
          <line x1="\${l.p.x.toFixed(1)}" y1="\${l.p.y.toFixed(1)}" x2="\${targetX.toFixed(1)}" y2="\${targetY.toFixed(1)}" stroke="\${pal.muted}" stroke-opacity="0.45" stroke-width="0.85"/>
          <text x="\${l.lx.toFixed(1)}" y="\${l.ly.toFixed(1)}" text-anchor="\${l.anchor}" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="\${weight}" fill="\${color}" stroke="\${halo}" stroke-width="4" stroke-linejoin="round" style="paint-order:stroke;cursor:pointer" data-key="\${escHtml(l.p.k)}" class="chart-pt">\${escHtml(l.text)}</text>
        \`;
      }).join("");

      const localLaneSvg = hasZeroCost ? \`
        <rect x="\${padL}" y="\${padT - 12}" width="\${localLaneW}" height="\${H - padT - padB + 12}" fill="\${pal.localBg}"/>
        <line x1="\${padL + localLaneW}" y1="\${padT - 12}" x2="\${padL + localLaneW}" y2="\${H - padB}" stroke="\${pal.local}" stroke-width="1" stroke-dasharray="4 3"/>
        <text x="\${padL + localLaneW / 2}" y="\${padT + 2}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="700" fill="\${pal.local}" letter-spacing="0.08em">LOCAL $0</text>
        <text x="\${padL + localLaneW / 2}" y="\${H - padB + 18}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" fill="\${pal.local}">$0.00</text>
      \` : "";

      const xAxisCaption = currentX === "cost"
        ? "SUITE RUN COST (LOG SCALE USD) → UPPER-LEFT IS PARETO OPTIMAL"
        : "TOTAL SUITE WALL-CLOCK TIME (LOG SCALE) → UPPER-LEFT IS PARETO OPTIMAL";

      mount.innerHTML = \`<svg viewBox="0 0 \${W} \${H}" role="img" aria-label="Pareto Frontier">
        \${localLaneSvg}
        \${yGrid}
        \${xGrid}
        <line x1="\${padL}" y1="\${H - padB}" x2="\${apiRight}" y2="\${H - padB}" stroke="\${pal.ink}" stroke-width="1.5"/>
        <line x1="\${padL}" y1="\${padT - 12}" x2="\${padL}" y2="\${H - padB}" stroke="\${pal.ink}" stroke-width="1.5"/>
        <path d="\${stepPath}" fill="none" stroke="\${pal.signal}" stroke-width="2.2"/>
        \${labelsSvg}
        \${nodesSvg}
        <text x="\${(apiLeft + apiRight) / 2}" y="\${H - 8}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="10.5" font-weight="700" fill="\${pal.muted}" letter-spacing="0.12em">\${xAxisCaption}</text>
      </svg>\`;

      mount.querySelectorAll(".chart-pt").forEach((node) => {
        node.addEventListener("click", () => {
          selectedKey = node.getAttribute("data-key") || selectedKey;
          renderChart();
        });
        node.addEventListener("mouseenter", () => {
          const k = node.getAttribute("data-key");
          const m = list.find((x) => keyOf(x) === k);
          if (m) updateInspector(m, paretoSet);
        });
      });

      const current = list.find((x) => keyOf(x) === selectedKey) || frontierPts[0]?.m || list[0];
      if (current) selectedKey = keyOf(current);
      updateInspector(current, paretoSet);
    }

    function scoreCls(v) {
      if (v >= 99) return "score-perfect";
      if (v >= 90) return "score-good";
      if (v >= 78) return "score-mid";
      return "score-low";
    }

    function renderTable() {
      const list = scopedRows();
      const paretoSet = computeParetoIds(list, currentX, currentMetric);
      const q = (document.getElementById("watch-search")?.value || "").trim().toLowerCase();

      const filtered = list.filter((m) => {
        if (q && !m.id.toLowerCase().includes(q) && !m.provider.toLowerCase().includes(q) && !(m.reasoningEffort || "").toLowerCase().includes(q)) return false;
        if (activeFilter === "pareto") return paretoSet.has(keyOf(m));
        if (activeFilter === "local") return m.tier === "local";
        if (activeFilter === "open") return m.weights === "open";
        if (activeFilter === "closed") return m.weights === "closed";
        return true;
      });

      filtered.sort((a, b) => {
        const valOf = (item) => {
          if (sortKey === "rank") return item.combined;
          if (sortKey === "effort") return item.reasoningEffort || "";
          if (sortKey === "totalTokens") return item.tokens ? item.tokens.total : null;
          return item[sortKey] ?? null;
        };
        const av = valOf(a);
        const bv = valOf(b);
        if (av === null && bv === null) return 0;
        if (av === null) return 1;
        if (bv === null) return -1;
        if (typeof av === "string") return sortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        return sortAsc ? av - bv : bv - av;
      });

      document.getElementById("watch-summary").textContent =
        \`Showing \${filtered.length} of \${list.length} models (\${paretoSet.size} on \${currentX === "cost" ? "Cost" : "Speed"}–\${currentMetric} Pareto frontier)\`;

      const tbody = document.getElementById("watch-tbody");
      tbody.innerHTML = filtered.map((m, idx) => {
        const isP = paretoSet.has(keyOf(m));
        const rowCls = m.tier === "local" ? "tier-local" : m.combined >= 98 ? "tier-1" : m.combined >= 90 ? "tier-2" : "tier-3";
        const statusBadge = m.tier === "local"
          ? (isP && currentX === "cost"
              ? '<span class="badge badge-local">Local $0</span>'
              : m.cost === 0 && currentX === "cost"
                ? '<span class="badge badge-neutral">Local</span>'
                : isP
                  ? '<span class="badge badge-pareto">Pareto</span>'
                  : '<span class="badge badge-local">Local</span>')
          : isP
            ? '<span class="badge badge-pareto">Pareto</span>'
            : \`<span class="badge badge-\${escHtml(m.weights)}">\${escHtml(m.weights)}</span>\`;
        const effortCell = m.reasoningEffort ? escHtml(m.reasoningEffort) : "&mdash;";
        const eloCell = m.elo == null ? "&mdash;" : String(m.elo);
        const tokensCell = m.tokens
          ? m.tokens.total.toLocaleString() + (m.tokens.reasoning ? " (" + m.tokens.reasoning.toLocaleString() + "R)" : "")
          : "&mdash;";
        const tokPerSecCell = m.tokPerSec == null ? "&mdash;" : m.tokPerSec.toFixed(1);
        return \`<tr class="\${rowCls}" style="cursor:pointer" data-row-key="\${escHtml(keyOf(m))}">
          <td class="cost-cell">\${idx + 1}</td>
          <td class="model-cell">\${escHtml(m.id)}</td>
          <td class="cost-cell">\${escHtml(m.provider)}</td>
          <td class="cost-cell">\${effortCell}</td>
          <td>\${statusBadge}</td>
          <td class="combined-cell \${scoreCls(m.combined)}">\${m.combined.toFixed(1)}%</td>
          <td class="score-cell \${scoreCls(m.reasoning)}">\${escHtml(m.reasoningRaw)}</td>
          <td class="score-cell \${scoreCls(m.knowledge)}">\${escHtml(m.knowledgeRaw)}</td>
          <td class="score-cell \${scoreCls(m.instruction)}">\${escHtml(m.instructionRaw)}</td>
          <td class="score-cell \${scoreCls(m.coding)}">\${escHtml(m.codingRaw)}</td>
          <td class="score-cell">\${m.tools === null ? "&mdash;" : escHtml(m.toolsRaw)}</td>
          <td class="cost-cell">\${eloCell}</td>
          <td class="cost-cell">\${tokensCell}</td>
          <td class="cost-cell">\${tokPerSecCell}</td>
          <td class="cost-cell">\${fmtCost(m.cost)}</td>
          <td class="time-cell">\${fmtTime(m.timeSec)}</td>
        </tr>\`;
      }).join("");

      tbody.querySelectorAll("tr[data-row-key]").forEach((tr) => {
        tr.addEventListener("click", () => {
          selectedKey = tr.getAttribute("data-row-key") || selectedKey;
          renderChart();
          document.getElementById("pareto")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
      });
    }

    function jumpToParetoModel(rk) {
      if (!rk) return;
      currentDs = "live";
      currentScope = "all";
      activeFilter = "all";
      selectedKey = rk;
      document.querySelectorAll("#dataset-buttons button[data-ds]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-ds") === "live");
      });
      document.querySelectorAll("#scope-buttons button[data-scope]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-scope") === "all");
      });
      document.querySelectorAll("#pareto .table-controls button[data-f]").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-f") === "all");
      });
      const ws = document.getElementById("watch-search");
      if (ws) ws.value = "";
      renderChart();
      renderTable();
      document.getElementById("pareto")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    document.querySelectorAll("#explorer-buckets .explorer-bucket").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lane = btn.getAttribute("data-lane") || "all";
        expLane = expLane === lane ? "all" : lane;
        renderExplorer();
      });
    });

    document.querySelectorAll("#explorer-lane-buttons button[data-lane]").forEach((btn) => {
      btn.addEventListener("click", () => {
        expLane = btn.getAttribute("data-lane") || "all";
        renderExplorer();
      });
    });

    document.querySelectorAll("#explorer-weights-buttons button[data-w]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#explorer-weights-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        expWeights = btn.getAttribute("data-w") || "all";
        renderExplorer();
      });
    });

    document.querySelectorAll("#explorer-status-buttons button[data-st]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#explorer-status-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        expStatus = btn.getAttribute("data-st") || "all";
        renderExplorer();
      });
    });

    document.querySelectorAll("#explorer-view-buttons button[data-view]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#explorer-view-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        expView = btn.getAttribute("data-view") || "cards";
        renderExplorer();
      });
    });

    document.getElementById("explorer-search")?.addEventListener("input", renderExplorer);

    document.querySelectorAll("#dataset-buttons button[data-ds]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#dataset-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentDs = btn.getAttribute("data-ds") || "live";
        selectedKey = "";
        renderChart();
        renderTable();
      });
    });

    document.querySelectorAll("#scope-buttons button[data-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#scope-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentScope = btn.getAttribute("data-scope") || "all";
        selectedKey = "";
        renderChart();
        renderTable();
      });
    });

    document.querySelectorAll("#xaxis-buttons button[data-x]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#xaxis-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentX = btn.getAttribute("data-x") || "cost";
        renderChart();
        renderTable();
      });
    });

    document.querySelectorAll("#metric-buttons button[data-metric]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#metric-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        currentMetric = btn.getAttribute("data-metric") || "combined";
        renderChart();
        renderTable();
      });
    });

    document.querySelectorAll("#pareto .table-controls button[data-f]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#pareto .table-controls button[data-f]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        activeFilter = btn.getAttribute("data-f") || "all";
        renderTable();
      });
    });

    document.getElementById("watch-search")?.addEventListener("input", renderTable);

    document.querySelectorAll("#watch-table th[data-sort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.getAttribute("data-sort") || "combined";
        if (sortKey === k) sortAsc = !sortAsc;
        else {
          sortKey = k;
          sortAsc = k === "cost" || k === "timeSec" || k === "id" || k === "provider" || k === "effort";
        }
        renderTable();
      });
    });

    function codingKeyOf(m) {
      return m.provider + "::" + m.id + "::" + (m.reasoningEffort || "default") + "::" + (m.extensionProfile || "pi-default");
    }

    let codingExtFilter = "all";
    let codingWeightFilter = "all";
    let codingXKey = "totalCostUsd";
    let codingSortKey = "passRate";
    let codingSortAsc = false;
    let codingSelectedKey = "";

    function codingScopedRows() {
      if (!CODING_BENCH || !Array.isArray(CODING_BENCH.models)) return [];
      const q = (document.getElementById("coding-search")?.value || "").trim().toLowerCase();
      return CODING_BENCH.models.filter((m) => {
        if (codingExtFilter !== "all" && (m.extensionProfile || "pi-default") !== codingExtFilter) return false;
        if (codingWeightFilter === "local" && m.tier !== "local") return false;
        if (codingWeightFilter === "cloud" && m.tier !== "cloud") return false;
        if (codingWeightFilter === "open" && m.weights !== "open") return false;
        if (codingWeightFilter === "closed" && m.weights !== "closed") return false;
        if (q) {
          const hay = (m.id + " " + m.provider + " " + m.extensionProfile + " " + m.reasoningEffort).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    }

    function updateCodingInspector(m, paretoSet) {
      const el = document.getElementById("coding-inspector");
      if (!el || !m) return;
      const isP = paretoSet.has(codingKeyOf(m));
      const badge = m.totalCostUsd === 0 && codingXKey === "totalCostUsd"
        ? (isP ? '<span class="badge badge-local">Local $0 Pareto</span>' : '<span class="badge badge-neutral">Local $0</span>')
        : isP
          ? '<span class="badge badge-pareto">Pareto Frontier</span>'
          : '<span class="badge badge-neutral">Dominated</span>';
      const thinkTok = m.tokens?.reasoning || 0;
      const chips = (m.taskResults || []).map((t) => {
        const cls = t.passed ? "is-pass" : t.score > 0 ? "is-partial" : "is-fail";
        const diffNote = t.gitDiffStat ? " · " + t.gitDiffStat.replace(/\\n/g, ", ") : "";
        const tip = escHtml(
          t.taskId + " (" + t.difficulty + " " + t.language + "): " +
          t.score + "/" + t.maxScore +
          " · visible " + t.visibleTests.passed + "/" + t.visibleTests.total +
          ", hidden " + t.hiddenTests.passed + "/" + t.hiddenTests.total +
          " · " + t.turns + " turns, " + t.toolCallsTotal + " tools (" + t.toolErrors + " err)" +
          " · " + fmtCost(t.costUsd) + " · " + (t.durationMs / 1000).toFixed(1) + "s" + diffNote
        );
        return '<span class="task-chip ' + cls + '" title="' + tip + '">' + escHtml(t.taskId) + " " + t.score + "/10 (" + t.hiddenTests.passed + "/" + t.hiddenTests.total + ")</span>";
      }).join("");
      el.innerHTML =
        "<div>" +
        '<div class="inspector-name">' + escHtml(m.id) + (m.reasoningEffort && m.reasoningEffort !== "default" ? " @" + escHtml(m.reasoningEffort) : "") + "</div>" +
        '<div class="inspector-meta">' + escHtml(m.provider) + " &middot; ext: " + escHtml(m.extensionProfile) + " &middot; " + fmtCost(m.totalCostUsd) + " &middot; " + fmtTime(m.totalTimeSec) + " &nbsp;" + badge + "</div>" +
        "</div>" +
        '<div class="inspector-bars">' +
        '<div class="inspector-dim">Pass@1<strong>' + m.passedTasks + "/" + m.totalTasks + " (" + m.passRate.toFixed(0) + "%)</strong></div>" +
        '<div class="inspector-dim">Score<strong>' + m.avgScore.toFixed(1) + "/10</strong></div>" +
        '<div class="inspector-dim">Turns<strong>' + m.avgTurns.toFixed(1) + "</strong></div>" +
        '<div class="inspector-dim">Tools<strong>' + m.totalToolCalls + " (" + m.toolErrors + "e)</strong></div>" +
        '<div class="inspector-dim">Think<strong>' + (thinkTok > 0 ? thinkTok.toLocaleString() : "&mdash;") + "</strong></div>" +
        '<div class="inspector-dim">tok/s<strong>' + (m.tokPerSec ?? "&mdash;") + "</strong></div>" +
        "</div>" +
        '<div class="inspector-note">Hover any task chip below for visible/hidden test counts &amp; git diff stats.</div>' +
        '<div class="pareto-inspector-tasks">' + chips + "</div>";
    }

    function renderCodingSection() {
      const mount = document.getElementById("coding-pareto-mount");
      const tbody = document.getElementById("coding-tbody");
      const summary = document.getElementById("coding-summary");
      if (!mount || !tbody || !CODING_BENCH) return;

      const list = codingScopedRows();
      const sorted = [...list].sort((a, b) => {
        if (codingXKey === "totalTimeSec") {
          return a.totalTimeSec !== b.totalTimeSec ? a.totalTimeSec - b.totalTimeSec : b.passRate - a.passRate;
        }
        return a.totalCostUsd !== b.totalCostUsd ? a.totalCostUsd - b.totalCostUsd : b.passRate - a.passRate;
      });
      const paretoSet = new Set();
      let bestPass = -Infinity;
      let bestX = -Infinity;
      for (const m of sorted) {
        if (m.passRate > bestPass) {
          paretoSet.add(codingKeyOf(m));
          bestPass = m.passRate;
          bestX = m[codingXKey];
        } else if (m.passRate === bestPass && m[codingXKey] === bestX) {
          paretoSet.add(codingKeyOf(m));
        }
      }

      const W = 920, H = 310, padL = 56, padR = 30, padT = 32, padB = 40;
      const hasZero = codingXKey === "totalCostUsd" && list.some((m) => m.totalCostUsd === 0);
      const apiLeft = padL + (hasZero ? 96 : 16);
      const apiRight = W - padR;
      const posX = list.map((m) => m[codingXKey]).filter((v) => v > 0);
      const minPos = posX.length > 0 ? Math.min(...posX) : 0.001;
      const maxPos = posX.length > 0 ? Math.max(...posX) : 1;
      const logMin = Math.log10(minPos * 0.7);
      const logMax = Math.log10(maxPos * 1.4);

      function cxOf(v, idx0) {
        if (v === 0 && hasZero) return padL + 22 + Math.min(52, (idx0 || 0) * 14);
        const t = (Math.log10(Math.max(v, 1e-6)) - logMin) / Math.max(0.001, logMax - logMin);
        return apiLeft + Math.max(0, Math.min(1, t)) * (apiRight - apiLeft);
      }
      function cyOf(pct) {
        const t = Math.max(0, Math.min(100, pct)) / 100;
        return (H - padB) - t * (H - padT - padB);
      }

      const zeros = list.filter((m) => m[codingXKey] === 0);
      const zeroMap = new Map(zeros.map((m, i) => [codingKeyOf(m), i]));
      const pts = list.map((m) => ({
        m,
        k: codingKeyOf(m),
        x: cxOf(m[codingXKey], zeroMap.get(codingKeyOf(m)) || 0),
        y: cyOf(m.passRate),
        pareto: paretoSet.has(codingKeyOf(m)),
      }));

      if (!codingSelectedKey && pts.length > 0) {
        const firstP = pts.find((p) => p.pareto) || pts[0];
        codingSelectedKey = firstP.k;
      }

      const pal = svgPal();
      let grid = "";
      for (const yv of [0, 25, 50, 75, 100]) {
        const y = cyOf(yv);
        grid += '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + apiRight + '" y2="' + y.toFixed(1) + '" stroke="' + pal.grid + '" stroke-width="1"/>';
        grid += '<text x="' + (padL - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-family="JetBrains Mono, monospace" font-size="10.5" fill="' + pal.muted + '">' + yv + "%</text>";
      }

      const fPts = pts.filter((p) => p.pareto).sort((a, b) => a.x - b.x || b.y - a.y);
      let stepPath = "";
      fPts.forEach((p, idx) => {
        if (idx === 0) stepPath += "M " + p.x.toFixed(1) + " " + p.y.toFixed(1);
        else {
          const prev = fPts[idx - 1];
          stepPath += " L " + p.x.toFixed(1) + " " + prev.y.toFixed(1) + " L " + p.x.toFixed(1) + " " + p.y.toFixed(1);
        }
      });
      if (fPts.length > 0) {
        stepPath += " L " + apiRight + " " + fPts[fPts.length - 1].y.toFixed(1);
      }

      const xAxisLabel = codingXKey === "totalCostUsd" ? "Total Session Cost (USD · log)" : "Total Session Time (sec · log)";
      const localLane = hasZero
        ? '<rect x="' + (padL - 2) + '" y="' + (padT - 8) + '" width="78" height="' + (H - padT - padB + 14) + '" fill="' + pal.localBg + '" stroke="' + pal.local + '" stroke-dasharray="3 3"/><text x="' + (padL + 37) + '" y="' + (padT + 8) + '" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9.5" font-weight="700" fill="' + pal.local + '">LOCAL $0</text>'
        : "";

      const nodesSvg = pts.map((p) => {
        const isSel = p.k === codingSelectedKey;
        const fill = p.m.totalCostUsd === 0 && codingXKey === "totalCostUsd" ? pal.localBg : p.pareto ? pal.paper : pal.muted;
        const stroke = p.m.totalCostUsd === 0 && codingXKey === "totalCostUsd" ? pal.local : p.pareto ? pal.signal : pal.paper;
        const lbl = shortLabel(p.m);
        return '<g class="coding-pt" data-ck="' + escHtml(p.k) + '" style="cursor:pointer">' +
          (isSel ? '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="12" fill="none" stroke="' + pal.danger + '" stroke-width="2" stroke-dasharray="3 2"/>' : "") +
          '<circle cx="' + p.x.toFixed(1) + '" cy="' + p.y.toFixed(1) + '" r="' + (p.pareto ? 7 : 5.5) + '" fill="' + fill + '" stroke="' + stroke + '" stroke-width="2"/>' +
          '<text x="' + (p.x + 10).toFixed(1) + '" y="' + (p.y + 3).toFixed(1) + '" font-family="JetBrains Mono, monospace" font-size="10.5" fill="' + pal.ink + '">' + escHtml(lbl) + " (" + p.m.passedTasks + "/" + p.m.totalTasks + ")</text>" +
          "</g>";
      }).join("");

      mount.innerHTML =
        '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Coding benchmark Pass@1 vs cost/time Pareto scatter">' +
        grid + localLane +
        (stepPath ? '<path d="' + stepPath + '" fill="none" stroke="' + pal.signal + '" stroke-width="1.8" stroke-dasharray="5 4"/>' : "") +
        nodesSvg +
        '<text x="' + ((apiLeft + apiRight) / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="11" font-weight="600" fill="' + pal.muted + '">' + xAxisLabel + "</text>" +
        "</svg>";

      mount.querySelectorAll(".coding-pt").forEach((g) => {
        g.addEventListener("click", () => {
          codingSelectedKey = g.getAttribute("data-ck") || "";
          renderCodingSection();
        });
      });

      const activePt = pts.find((p) => p.k === codingSelectedKey) || pts[0];
      if (activePt) updateCodingInspector(activePt.m, paretoSet);

      const tblSorted = [...list].sort((a, b) => {
        const av = codingSortKey === "reasoningTok" ? (a.tokens?.reasoning || 0) : a[codingSortKey];
        const bv = codingSortKey === "reasoningTok" ? (b.tokens?.reasoning || 0) : b[codingSortKey];
        if (typeof av === "string") return codingSortAsc ? av.localeCompare(bv) : bv.localeCompare(av);
        return codingSortAsc ? av - bv : bv - av;
      });

      if (summary) {
        summary.textContent = "Showing " + tblSorted.length + " of " + CODING_BENCH.models.length + " coding-session runs (" + paretoSet.size + " Pareto-optimal). Click a row to inspect per-task diffs.";
      }

      tbody.innerHTML = tblSorted.map((m, idx) => {
        const k = codingKeyOf(m);
        const taskMap = new Map((m.taskResults || []).map((t) => [t.taskId, t]));
        const cells = CODING_BENCH.tasks.map((tMeta) => {
          const t = taskMap.get(tMeta.id);
          if (!t) return '<td class="cost-cell">&mdash;</td>';
          const cls = t.passed ? "is-pass" : t.score > 0 ? "is-partial" : "is-fail";
          const tip = escHtml(t.taskId + ": " + t.score + "/" + t.maxScore + " · hidden " + t.hiddenTests.passed + "/" + t.hiddenTests.total + " · " + t.turns + " turns");
          return '<td><span class="coding-cell-chip ' + cls + '" title="' + tip + '">' + t.score + "/10</span></td>";
        }).join("");

        return '<tr data-ck="' + escHtml(k) + '" style="cursor:pointer" class="' + (k === codingSelectedKey ? "tier-2" : paretoSet.has(k) ? "tier-1" : m.tier === "local" ? "tier-local" : "") + '">' +
          '<td class="rank-cell">' + (idx + 1) + "</td>" +
          '<td class="model-cell">' + escHtml(m.id) + "</td>" +
          '<td class="cost-cell">' + escHtml(m.provider) + "</td>" +
          '<td class="cost-cell">' + escHtml(m.reasoningEffort || "default") + "</td>" +
          '<td class="cost-cell">' + escHtml(m.extensionProfile || "pi-default") + "</td>" +
          '<td class="combined-cell">' + m.passedTasks + "/" + m.totalTasks + " (" + m.passRate.toFixed(0) + "%)</td>" +
          '<td class="score-cell">' + m.avgScore.toFixed(2) + "</td>" +
          cells +
          '<td class="cost-cell">' + m.avgTurns.toFixed(1) + "</td>" +
          '<td class="cost-cell">' + m.totalToolCalls + " (" + m.toolErrorRate.toFixed(0) + "%)</td>" +
          '<td class="cost-cell">' + ((m.tokens?.reasoning || 0) > 0 ? m.tokens.reasoning.toLocaleString() : "&mdash;") + "</td>" +
          '<td class="cost-cell">' + fmtCost(m.totalCostUsd) + "</td>" +
          '<td class="time-cell">' + fmtTime(m.totalTimeSec) + "</td>" +
          "</tr>";
      }).join("");

      tbody.querySelectorAll("tr[data-ck]").forEach((tr) => {
        tr.addEventListener("click", () => {
          codingSelectedKey = tr.getAttribute("data-ck") || "";
          renderCodingSection();
        });
      });
    }

    document.querySelectorAll("#coding-ext-buttons button[data-ext]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#coding-ext-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        codingExtFilter = btn.getAttribute("data-ext") || "all";
        codingSelectedKey = "";
        renderCodingSection();
      });
    });

    document.querySelectorAll("#coding-xaxis-buttons button[data-cx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#coding-xaxis-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        codingXKey = btn.getAttribute("data-cx") || "totalCostUsd";
        renderCodingSection();
      });
    });

    document.querySelectorAll("#coding-filter-buttons button[data-cf]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#coding-filter-buttons button").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        codingWeightFilter = btn.getAttribute("data-cf") || "all";
        renderCodingSection();
      });
    });

    document.getElementById("coding-search")?.addEventListener("input", renderCodingSection);

    document.querySelectorAll("#coding-bench-table th[data-csort]").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.getAttribute("data-csort") || "passRate";
        if (codingSortKey === k) codingSortAsc = !codingSortAsc;
        else {
          codingSortKey = k;
          codingSortAsc = k === "totalCostUsd" || k === "totalTimeSec" || k === "id" || k === "provider";
        }
        renderCodingSection();
      });
    });

    renderExplorer();
    renderCodingSection();
    renderChart();
    renderTable();
    window.addEventListener("umwelten:themechange", () => {
      renderChart();
      renderCodingSection();
    });
  })();
  </script>`;

  return renderShell({
    title: "Model Watch & Benchmarks · Umwelten",
    description: `Reproducible Cost & Speed Pareto frontiers on @earendil-works/pi-ai, Apple M4 Max & NVIDIA Jetson AGX Thor local labs, and ${labs.length} prompt-first labs.`,
    activeNav: "models",
    prefix: ".",
    labCount: labs.length,
    bodyHtml,
    scriptHtml,
  });
}

function statusBadgeCls(status: string): string {
  const s = status.toLowerCase();
  if (s.startsWith("qualified")) return "badge-green";
  if (s.startsWith("tuned")) return "badge-pareto";
  if (s.startsWith("gated") || s.startsWith("new")) return "badge-cluster";
  return "badge-neutral";
}

function buildLocalPage(
  archives: HistoricalArchivesArtifact,
  localLabs: LocalModelLabsArtifact | null,
  labCount: number,
): string {
  const localShowdown = archives.showdown.rows.filter((r) => r.tier === "local");
  const headroomRows = archives.headroom.rows;

  const m4Machine: LocalLabMachineSnapshot | undefined = localLabs?.machines.find(
    (m) => m.id === "m4-max",
  );
  const thorMachine: LocalLabMachineSnapshot | undefined = localLabs?.machines.find(
    (m) => m.id === "thor",
  );
  const combinedRecipes = (localLabs?.machines ?? []).flatMap((m) =>
    m.recipes.map((r) => ({ machine: m, recipe: r })),
  );
  const m4Recipes = m4Machine?.recipes ?? [];
  const thorRecipes = thorMachine?.recipes ?? [];
  const bestBy = <T,>(items: T[], score: (item: T) => number): T | undefined =>
    items.reduce<T | undefined>(
      (best, cur) => (!best || score(cur) > score(best) ? cur : best),
      undefined,
    );

  const m4TopDecodeRecipe = bestBy(m4Recipes, (r) => r.decodePrimary ?? 0);
  const m4TopQualifiedRecipe = bestBy(
    m4Recipes.filter((r) => r.status.toLowerCase().startsWith("qualified")),
    (r) => r.decodePrimary ?? 0,
  );
  const thorTopPrefillRecipe = bestBy(thorRecipes, (r) =>
    Math.max(r.prefill4k ?? 0, r.prefill32k ?? 0),
  );
  const thorTopTunedRecipe = bestBy(
    thorRecipes.filter((r) => r.status.toLowerCase().startsWith("tuned")),
    (r) => r.decodePrimary ?? 0,
  );

  const m4TopDecode = m4TopDecodeRecipe?.decodePrimary ?? 0;
  const thorTopPrefill = thorTopPrefillRecipe
    ? Math.max(thorTopPrefillRecipe.prefill4k ?? 0, thorTopPrefillRecipe.prefill32k ?? 0)
    : 0;

  const fmtRecipeNote = (r: LocalLabMachineSnapshot["recipes"][number], label: string) =>
    `${r.decodeDisplay} tok/s decode, ${r.prefillDisplay} prefill, ${r.longRetrieval}, ${r.peakRamDisplay} peak RAM in ${label}.`;

  const localPicks: ExamplePick[] = [
    ...(m4TopDecodeRecipe
      ? [
          {
            role: "M4 Max Decode",
            name: m4TopDecodeRecipe.slug,
            note: fmtRecipeNote(m4TopDecodeRecipe, "local-model-labs-m4-max"),
          },
        ]
      : []),
    ...(m4TopQualifiedRecipe
      ? [
          {
            role: "M4 Max Qualified",
            name: m4TopQualifiedRecipe.slug,
            note: fmtRecipeNote(m4TopQualifiedRecipe, "local-model-labs-m4-max"),
          },
        ]
      : []),
    ...(thorTopTunedRecipe
      ? [
          {
            role: "Thor Top Tuned",
            name: thorTopTunedRecipe.slug,
            note: fmtRecipeNote(thorTopTunedRecipe, "local-model-labs-thor"),
          },
        ]
      : []),
    {
      role: "Batching 6.8×",
      name: "gemma-4-E2B on llama-swap",
      note: "148.7 → 1,014.3 agg tok/s at c=4 (TTFT 88ms → 195ms) vs. Ollama's serialized depth-1 queue.",
    },
  ];

  const maxTok = 1050;
  const maxDecodeChart = Math.max(
    85,
    Math.ceil(Math.max(...combinedRecipes.map(({ recipe }) => recipe.decodePrimary ?? 0), 85) / 10) * 10,
  );
  const maxPrefillChart = Math.max(3400, thorTopPrefill);

  const hardwareSectionHtml = localLabs
    ? `
    <section class="report-section" id="hardware-labs">
      <div class="section-num">01 &mdash; Live Hardware Labs (${esc(localLabs.syncedAt.slice(0, 10))} Snapshot via <code>pnpm run site:sync-local-labs</code>)</div>
      <h2 class="section-title">Apple M4 Max (64 GB) vs. NVIDIA Jetson AGX Thor (122.8 GB)</h2>
      <p class="body-text">
        Synced directly from the two machine-specific <code>The-Focus-AI/local-model-labs-*</code> repositories built on our reusable
        <code>local-model-lab</code> harness. M4 Max leads single-stream decode via 546 GB/s unified Metal bandwidth, while Jetson AGX Thor
        leads cold prefill throughput and fits full 223K contexts in 122.8 GB unified memory.
      </p>

      <div class="hardware-grid">
        ${localLabs.machines
          .map((m) => {
            const topDec = Math.max(...m.recipes.map((r) => r.decodePrimary ?? 0));
            const topPre = Math.max(
              ...m.recipes.map((r) => Math.max(r.prefill4k ?? 0, r.prefill32k ?? 0)),
            );
            const qualCount = m.recipes.filter(
              (r) => r.status === "qualified" || r.status === "tuned",
            ).length;
            return `<article class="hardware-card ${m.id === "m4-max" ? "is-m4" : "is-thor"}">
              <div class="hardware-card-head">
                <div>
                  <div class="portal-kicker">${m.id === "m4-max" ? "Machine Lab 01 · Apple Silicon" : "Machine Lab 02 · NVIDIA Jetson"}</div>
                  <h3 class="hardware-card-title">${esc(m.label)}</h3>
                </div>
                <span class="badge ${m.id === "m4-max" ? "badge-local" : "badge-green"}">${m.recipes.length} recipes &middot; ${qualCount} tuned/qualified</span>
              </div>
              <div class="hw-spec-list">
                <div><span>GPU / Accelerator</span><strong>${esc(m.specs.gpu)}</strong></div>
                <div><span>Unified Memory</span><strong>${esc(m.specs.ram)}</strong></div>
                <div><span>CPU</span><strong>${esc(m.specs.cpu)}</strong></div>
                <div><span>OS / Runtime</span><strong>${esc(m.specs.os)}</strong></div>
              </div>
              <div class="hardware-card-foot">
                <span>Peak decode <strong>${topDec.toFixed(1)} t/s</strong> &middot; Peak prefill <strong>${topPre.toLocaleString()} t/s</strong></span>
                <a href="${esc(m.url)}" target="_blank" rel="noopener"><code>${esc(m.repo)}</code> (${m.isPrivate ? "private" : "public"}) &nearr;</a>
              </div>
            </article>`;
          })
          .join("\n        ")}
      </div>

      <nav class="dept-switcher" id="hw-switcher" aria-label="Filter hardware lab recipes" style="margin-top:0.5rem;padding-top:0.75rem">
        <button type="button" class="dept-pill is-active" data-machine="all"><span>All Recipes</span><span class="dept-pill-count">${combinedRecipes.length}</span></button>
        ${localLabs.machines
          .map(
            (m) =>
              `<button type="button" class="dept-pill" data-machine="${m.id}"><span>${m.id === "m4-max" ? "Apple M4 Max" : "Jetson AGX Thor"}</span><span class="dept-pill-count">${m.recipes.length}</span></button>`,
          )
          .join("\n        ")}
      </nav>

      <div class="scale-bars" id="hw-bars">
        ${combinedRecipes
          .map(({ machine, recipe }) => {
            const decPct = Math.max(2, Math.min(100, ((recipe.decodePrimary ?? 0) / maxDecodeChart) * 100));
            const bestPre = Math.max(recipe.prefill4k ?? 0, recipe.prefill32k ?? 0);
            const prePct = Math.max(2, Math.min(100, (bestPre / maxPrefillChart) * 100));
            return `<div class="scale-row hw-bar-row" data-machine="${machine.id}">
              <div>
                <div class="model-cell"><a href="${esc(recipe.planUrl)}" target="_blank" rel="noopener">${esc(recipe.slug)}</a></div>
                <div class="cost-cell" style="margin-top:2px">
                  <span class="badge ${machine.id === "m4-max" ? "badge-local" : "badge-green"}">${machine.id === "m4-max" ? "M4 Max" : "Thor"}</span>
                  ${esc(recipe.engine.replace(/`/g, ""))} &middot; ${esc(recipe.peakRamDisplay)}
                </div>
              </div>
              <div class="scale-track-group">
                <div class="scale-track-line">
                  <span>decode</span>
                  <div class="scale-bar-bg"><div class="scale-bar-fill" style="width:${decPct.toFixed(1)}%"></div></div>
                  <strong>${esc(recipe.decodeDisplay)} t/s</strong>
                </div>
                <div class="scale-track-line">
                  <span>prefill</span>
                  <div class="scale-bar-bg"><div class="scale-bar-fill" style="width:${prePct.toFixed(1)}%;background:var(--accent-warm)"></div></div>
                  <span>${esc(recipe.prefillDisplay)}</span>
                </div>
              </div>
              <div style="text-align:right">
                <span class="badge ${statusBadgeCls(recipe.status)}">${esc(recipe.status)}</span>
                <div class="cost-cell" style="margin-top:4px">${esc(recipe.longRetrieval)}</div>
              </div>
            </div>`;
          })
          .join("\n        ")}
      </div>

      <div class="results-table-wrap">
        <table class="labs-table" id="hw-table">
          <thead>
            <tr>
              <th>Machine</th>
              <th>Recipe (PLAN.md)</th>
              <th>Engine</th>
              <th>Status</th>
              <th>Decode (tok/s)</th>
              <th>Prefill 4K / 32K</th>
              <th>Long Retrieval</th>
              <th>Peak RAM</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            ${combinedRecipes
              .map(
                ({ machine, recipe }) => `<tr class="${machine.id === "m4-max" ? "tier-local" : "tier-1"}" data-machine="${machine.id}">
                  <td><span class="badge ${machine.id === "m4-max" ? "badge-local" : "badge-green"}">${machine.id === "m4-max" ? "M4 Max" : "Thor"}</span></td>
                  <td class="model-cell"><a href="${esc(recipe.planUrl)}" target="_blank" rel="noopener">${esc(recipe.slug)} &nearr;</a></td>
                  <td class="cost-cell" style="white-space:normal;max-width:190px">${esc(recipe.engine.replace(/`/g, ""))}</td>
                  <td><span class="badge ${statusBadgeCls(recipe.status)}">${esc(recipe.status)}</span></td>
                  <td class="combined-cell">${esc(recipe.decodeDisplay)}</td>
                  <td class="score-cell">${esc(recipe.prefillDisplay)}</td>
                  <td class="time-cell">${esc(recipe.longRetrieval)}</td>
                  <td class="cost-cell">${esc(recipe.peakRamDisplay)}</td>
                  <td class="cost-cell" style="white-space:normal;max-width:300px;color:var(--text)">${esc(recipe.recipeSummary.replace(/`/g, ""))}</td>
                </tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>

      <div class="hw-footnotes">
        ${localLabs.machines
          .flatMap((m) =>
            m.footnotes.map((fn) => ({
              label: m.id === "m4-max" ? "M4 Max" : "Jetson AGX Thor",
              fn: fn.replace(/`/g, ""),
            })),
          )
          .map(
            (item) =>
              `<div><strong>${esc(item.label)}:</strong> ${esc(item.fn)}</div>`,
          )
          .join("\n        ")}
      </div>

      <h3 class="sub-title">Cross-Machine Engineering Takeaways</h3>
      <div class="finding-grid">
        ${localLabs.machines
          .flatMap((m) =>
            m.keyFindings.slice(0, 3).map((txt, idx) => ({
              machine: m,
              num: idx + 1,
              txt,
            })),
          )
          .map(
            (item) => `<article class="finding-card">
              <div class="finding-head">
                <span class="f-num">${item.machine.id === "m4-max" ? "M4 Max" : "Thor"} &middot; #0${item.num}</span>
                <span class="f-date">${esc(item.machine.pushedAt.slice(0, 10))}</span>
              </div>
              <p>${esc(item.txt.replace(/`/g, ""))}</p>
            </article>`,
          )
          .join("\n        ")}
      </div>
    </section>

    <section class="report-section" id="workbench-template">
      <div class="section-num">02 &mdash; Generic Test Harness (<a href="${esc(localLabs.template.url)}" target="_blank" rel="noopener">${esc(localLabs.template.repo)} &nearr;</a>)</div>
      <h2 class="section-title">The 5-Stage Reproducible Local Model Lab Pipeline</h2>
      <p class="body-text">
        ${esc(localLabs.template.description)}. Every machine forks this upstream template, runs <code>mise run init</code>, and accumulates
        immutable <code>ledger.jsonl</code> measurements without committing multi-gigabyte model weights.
      </p>

      <div class="workbench-grid">
        <div class="workbench-card">
          <div class="section-num" style="margin-bottom:0.45rem">Five-Stage Qualification Protocol</div>
          <ol class="lab-steps" style="margin-bottom:0">
            ${localLabs.template.stages
              .map((st) => `<li>${esc(st.replace(/`/g, ""))}</li>`)
              .join("\n            ")}
          </ol>
        </div>

        <div class="workbench-card" style="padding:0;display:flex;flex-direction:column;justify-content:space-between">
          <div class="code-sheet" style="margin:0;border:none;border-bottom:1px solid var(--border)">
            <div class="code-sheet-head">
              <span class="code-sheet-path">mise quickstart (one checkout per machine)</span>
              <button type="button" class="copy-btn-sm" id="copy-mise-btn">Copy</button>
            </div>
            <pre><code>${esc(localLabs.template.startCommands)}</code></pre>
          </div>
          <div style="padding:0.9rem 1.1rem;font-size:0.83rem;color:var(--text-2);display:grid;gap:0.35rem">
            <div class="section-num" style="margin-bottom:0.15rem">Upstream Dependencies</div>
            ${localLabs.template.upstreamProjects
              .map(
                (u) =>
                  `<div><a href="${esc(u.url)}" target="_blank" rel="noopener"><strong>${esc(u.name)} &nearr;</strong></a> &mdash; ${esc(u.purpose.replace(/`/g, ""))}</div>`,
              )
              .join("\n            ")}
          </div>
        </div>
      </div>
    </section>`
    : "";

  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">Local Hardware Labs &amp; Serving Physics &middot; M4 Max, Jetson AGX Thor &amp; Ollama Archives</div>
      <h1>Local Models &amp;<br><em>Hardware Labs</em></h1>
      <p class="hero-subtitle">
        Live measurements from <code>The-Focus-AI/local-model-labs-m4-max</code> (Apple M4 Max 64 GB),
        <code>The-Focus-AI/local-model-labs-thor</code> (NVIDIA Jetson AGX Thor 122.8 GB), and the generic
        <code>local-model-lab</code> harness (synced via <code>pnpm run site:sync-local-labs</code>), paired with our
        historical <code>llama-swap</code> vs. <code>ollama</code> concurrency archives.
      </p>
      <div class="hero-meta">
        <span><a href="#hardware-labs">Hardware Labs (${combinedRecipes.length} recipes) &darr;</a></span>
        <span><a href="#workbench-template">Generic Harness (<code>local-model-lab</code>) &darr;</a></span>
        <span><a href="#headroom">Concurrency Probe (<code>c=1</code> vs. <code>c=4</code>) &darr;</a></span>
        <span><a href="#ollama-showdown">Ollama Showdown (${localShowdown.length}) &darr;</a></span>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-card s-local">
        <div class="stat-num">${m4TopDecode.toFixed(1)}</div>
        <div class="stat-label">Peak M4 Max Decode</div>
        <div class="stat-sub">tok/s (${esc(m4TopDecodeRecipe?.slug ?? "m4-max")})</div>
      </div>
      <div class="stat-card s-green">
        <div class="stat-num">${thorTopPrefill.toLocaleString()}</div>
        <div class="stat-label">Peak Thor 32K Prefill</div>
        <div class="stat-sub">tok/s (${esc(thorTopPrefillRecipe?.slug ?? "thor")})</div>
      </div>
      <div class="stat-card s-accent">
        <div class="stat-num">${combinedRecipes.length || localShowdown.length}</div>
        <div class="stat-label">Active Lab Recipes</div>
        <div class="stat-sub">${m4Machine?.recipes.length ?? 0} M4 Max &middot; ${thorMachine?.recipes.length ?? 0} Jetson AGX Thor</div>
      </div>
      <div class="stat-card s-yellow">
        <div class="stat-num">1,014.3</div>
        <div class="stat-label">Peak c=4 Batching</div>
        <div class="stat-sub">gemma-4-E2B on llama-swap (6.8&times;)</div>
      </div>
    </div>

    ${renderModelPicks(
      localPicks,
      `synced ${localLabs?.syncedAt.slice(0, 10) ?? archives.headroom.runDate} + historical ${archives.headroom.runDate}`,
      "Top Local & Hardware Lab Picks",
    )}

    ${hardwareSectionHtml}

    <section class="report-section" id="headroom">
      <div class="section-num">${localLabs ? "03" : "01"} &mdash; Concurrency Headroom (${esc(archives.headroom.sourceReport)})</div>
      <h2 class="section-title">All ${headroomRows.length} measured M4 Max rows: <code>llama-swap</code> vs. <code>ollama</code></h2>
      <p class="body-text">
        Note on <code>gemma-4-31B</code> under <code>llama-swap</code>: recorded as <code>&mdash;</code> because four concurrent
        requests against 31B triggered an intermittent <code>Compute error</code> under unified-memory pressure &mdash; preserved
        transparently rather than omitted.
      </p>

      <div class="scale-bars">
        ${headroomRows
          .filter((r) => r.aggC1 !== null && r.aggC4 !== null)
          .slice(0, 8)
          .map((r) => {
            const w1 = Math.max(2, ((r.aggC1 ?? 0) / maxTok) * 100);
            const w4 = Math.max(2, ((r.aggC4 ?? 0) / maxTok) * 100);
            const isQ = r.mode === "queueing";
            return `<div class="scale-row">
            <div>
              <div class="model-cell">${esc(r.model)}</div>
              <div class="cost-cell" style="margin-top:2px">${esc(r.runtimeGroup)} &middot; decode ${(r.decodeC1 ?? 0).toFixed(1)} &rarr; ${(r.decodeC4 ?? 0).toFixed(1)} t/s</div>
            </div>
            <div class="scale-track-group">
              <div class="scale-track-line">
                <span>c = 1</span>
                <div class="scale-bar-bg"><div class="scale-bar-fill" style="width:${w1.toFixed(1)}%;opacity:0.55"></div></div>
                <span>${(r.aggC1 ?? 0).toFixed(1)} t/s</span>
              </div>
              <div class="scale-track-line">
                <span>c = 4</span>
                <div class="scale-bar-bg"><div class="scale-bar-fill ${isQ ? "is-queue" : ""}" style="width:${w4.toFixed(1)}%"></div></div>
                <strong>${(r.aggC4 ?? 0).toFixed(1)} t/s</strong>
              </div>
            </div>
            <div style="text-align:right">
              <span class="badge ${isQ ? "badge-closed" : "badge-green"}">${esc(r.scaling)} (${r.mode})</span>
              <div class="cost-cell" style="margin-top:4px">TTFT ${esc(r.ttftC1)} &rarr; ${esc(r.ttftC4)}</div>
            </div>
          </div>`;
          })
          .join("\n        ")}
      </div>

      <div class="results-table-wrap">
        <table class="labs-table">
          <thead>
            <tr>
              <th>Runtime</th>
              <th>Model</th>
              <th>agg c=1</th>
              <th>agg c=4</th>
              <th>Scaling</th>
              <th>decode c=1</th>
              <th>decode c=4</th>
              <th>TTFT c=1</th>
              <th>TTFT c=4</th>
            </tr>
          </thead>
          <tbody>
            ${headroomRows
              .map(
                (r) => `<tr class="${r.mode === "batching" ? "tier-1" : "tier-4"}">
              <td><span class="badge ${r.mode === "batching" ? "badge-green" : "badge-closed"}">${esc(r.runtimeGroup)}</span></td>
              <td class="model-cell">${esc(r.model)}</td>
              <td class="score-cell">${r.aggC1 === null ? "&mdash;" : r.aggC1.toFixed(1)}</td>
              <td class="combined-cell">${r.aggC4 === null ? "&mdash;" : r.aggC4.toFixed(1)}</td>
              <td class="score-cell">${esc(r.scaling)}</td>
              <td class="score-cell">${r.decodeC1 === null ? "&mdash;" : r.decodeC1.toFixed(1)}</td>
              <td class="score-cell">${r.decodeC4 === null ? "&mdash;" : r.decodeC4.toFixed(1)}</td>
              <td class="time-cell">${esc(r.ttftC1)}</td>
              <td class="time-cell">${esc(r.ttftC4)}</td>
            </tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>

    <section class="report-section" id="ollama-showdown">
      <div class="section-num">${localLabs ? "04" : "02"} &mdash; All ${localShowdown.length} Local Ollama Models (${esc(archives.showdown.sourceReport)})</div>
      <h2 class="section-title">Verbatim 4-dimension scores on local weights</h2>
      <div class="results-table-wrap">
        <table class="labs-table">
          <thead>
            <tr>
              <th>Overall Rank</th>
              <th>Model</th>
              <th>Combined</th>
              <th>Reasoning (/20)</th>
              <th>Knowledge (/30)</th>
              <th>Instruction (/30)</th>
              <th>Coding (/126)</th>
              <th>Wall Time</th>
            </tr>
          </thead>
          <tbody>
            ${localShowdown
              .map(
                (m) => `<tr class="tier-local">
              <td class="cost-cell">#${m.rank}</td>
              <td class="model-cell">${esc(m.id)}</td>
              <td class="combined-cell">${m.combined.toFixed(1)}%</td>
              <td class="score-cell">${esc(m.reasoningRaw)} (${m.reasoning}%)</td>
              <td class="score-cell">${esc(m.knowledgeRaw)} (${m.knowledge}%)</td>
              <td class="score-cell">${esc(m.instructionRaw)} (${m.instruction}%)</td>
              <td class="score-cell">${esc(m.codingRaw)} (${m.coding}%)</td>
              <td class="time-cell">${esc(m.timeRaw)}</td>
            </tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>
  </div>`;

  const miseCmdJson = JSON.stringify(localLabs?.template.startCommands ?? "").replace(/<\//g, "<\\/");
  const scriptHtml = `<script>
  (() => {
    const MISE_CMD = ${miseCmdJson};
    const switcher = document.getElementById("hw-switcher");
    const barRows = Array.from(document.querySelectorAll(".hw-bar-row"));
    const tableRows = Array.from(document.querySelectorAll("#hw-table tbody tr"));
    switcher?.querySelectorAll("button[data-machine]").forEach((btn) => {
      btn.addEventListener("click", () => {
        switcher.querySelectorAll("button").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        const m = btn.getAttribute("data-machine") || "all";
        barRows.forEach((el) => {
          el.style.display = m === "all" || el.getAttribute("data-machine") === m ? "grid" : "none";
        });
        tableRows.forEach((tr) => {
          tr.style.display = m === "all" || tr.getAttribute("data-machine") === m ? "" : "none";
        });
      });
    });
    document.getElementById("copy-mise-btn")?.addEventListener("click", function () {
      copyTextWithFeedback(this, MISE_CMD, "Copied ✓");
    });
  })();
  </script>`;

  return renderShell({
    title: "Local Models & Hardware Labs · Umwelten",
    description:
      `Live Apple M4 Max (${m4TopDecode.toFixed(1)} tok/s) and NVIDIA Jetson AGX Thor (122.8 GB, ${thorTopPrefill.toLocaleString()} tok/s prefill) hardware lab benchmarks, generic local-model-lab harness, and concurrency physics.`,
    activeNav: "local",
    prefix: ".",
    labCount,
    bodyHtml,
    scriptHtml,
  });
}

function renderDeckFeatureBanner(prefix: "." | ".."): string {
  return `<section class="deck-feature-banner" aria-label="Architecture Slide Deck">
      <div class="deck-preview-pane">
        <div>
          <div class="deck-preview-kicker">Interactive Slide Deck &middot; 12 Slides</div>
          <div class="deck-preview-title">Building &amp; Shipping Durable Client Agents</div>
        </div>
        <div class="deck-preview-slides">
          <span>01 Stack</span>
          <span>04 QuickBooks Tuning</span>
          <span>06 Ontology</span>
          <span>08 Client Env (D-11)</span>
          <span>11 GCP Rollout</span>
          <span>12 A2A Mesh</span>
        </div>
      </div>
      <div class="deck-feature-body">
        <div>
          <div class="section-num" style="margin-bottom:0.35rem">Presentation &middot; End-to-End Architecture</div>
          <h3>From hand-tuned QuickBooks ontology to zero-secret GCP Client Environments</h3>
          <p>
            Walks through the two-plane Client Environment rethink (<code>perimeter-gateway</code> with client-local Mycel + credential-injecting
            HTTP/MCP proxy vs. zero-secret <code>habitat-runtime</code>), interactive ontology extraction, and A2A 1.0 service exposure.
          </p>
        </div>
        <div class="deck-feature-actions">
          <a class="btn-primary" href="${prefix}/presentations/durable-agents-architecture/index.html">Launch Slide Deck (12 Slides) &rarr;</a>
          <a class="btn-secondary" href="https://github.com/The-Focus-AI/umwelten/tree/main/examples">Browse Agent Labs &rarr;</a>
        </div>
      </div>
    </section>`;
}

function renderLabCard(lab: LoadedLab, prefix: "." | ".."): string {
  const shortGoal = lab.goal.length > 160 ? lab.goal.slice(0, 157).trimEnd() + "…" : lab.goal;
  const thumbHtml = lab.previewImage
    ? `<div class="lab-card-thumb-wrap"><img class="lab-card-thumb" src="${prefix}/labs/${esc(lab.slug)}/${esc(lab.previewImage)}" alt="${esc(lab.title)}" /></div>`
    : "";
  return `<a class="item-card" href="${prefix}/labs/${lab.slug}.html" data-track="${lab.track}" data-status="${lab.status}">
    <div>
      ${thumbHtml}
      <div class="item-meta">
        <span class="item-kind">
          <span class="telemetry-bars" aria-hidden="true"><i></i><i></i><i></i></span>
          <span>${esc(lab.trackLabel)}</span>
        </span>
        <span class="lab-status lab-status-${lab.status}">${esc(lab.badge)}</span>
      </div>
      <h3>${esc(lab.title)}</h3>
      <div class="item-prompt-preview">${esc(shortGoal)}</div>
    </div>
    <div class="item-footer">
      <span>${lab.needs.length > 0 ? `Needs ${esc(lab.needs.join(", "))}` : "&nbsp;"}</span>
      <span class="item-cta">${lab.status === "proposed" ? "Prompt" : "Prompt, code &amp; findings"} &rarr;</span>
    </div>
  </a>`;
}

/** Labs grouped under their 5 capability tracks, in folder order. */
function renderLabsByTrack(labs: LoadedLab[], prefix: "." | ".."): string {
  return LAB_TRACKS.map((t) => {
    const inTrack = labs.filter((l) => l.track === t.id);
    if (inTrack.length === 0) return "";
    return `<div class="lab-track-group" id="track-${t.id}" data-track-group="${t.id}">
      <div class="section-num" style="margin-bottom:0.35rem">${esc(t.eyebrow)}</div>
      <h3 class="lab-sub-heading" style="margin-top:0">${esc(t.label)} <span class="dept-pill-count">${inTrack.length}</span></h3>
      <p class="lab-track-desc">${esc(t.description)}</p>
      <div class="drafting-bento" style="margin-top:0">
        <div class="example-grid">
          ${inTrack.map((lab) => renderLabCard(lab, prefix)).join("\n          ")}
        </div>
      </div>
    </div>`;
  }).join("\n");
}

function buildLabsHubPage(labs: LoadedLab[]): string {
  const built = labs.filter((l) => l.status !== "proposed").length;
  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">${labs.length} Labs Across ${LAB_TRACKS.length} Tracks &middot; ${built} Runnable &middot; ${labs.length - built} Proposed</div>
      <h1>Labs: Prompt, Build,<br><em>Learn, Fold Back</em></h1>
      <p class="hero-subtitle">
        Each lab tests one focused claim about building agents on Pi and Pi Durable. Every runnable lab verifies cleanly offline against deterministic
        fakes (with live UI captures or offline smoke logs shown below) and folds fixes back into core packages.
      </p>
    </div>

    <nav class="dept-switcher" id="lab-switcher" aria-label="Lab tracks">
      <button type="button" class="dept-pill is-active" data-track="all"><span>All Labs</span><span class="dept-pill-count">${labs.length}</span></button>
      ${LAB_TRACKS.filter((t) => labs.some((l) => l.track === t.id))
        .map(
          (t) =>
            `<button type="button" class="dept-pill" data-track="${t.id}"><span>${esc(t.label)}</span><span class="dept-pill-count">${labs.filter((l) => l.track === t.id).length}</span></button>`,
        )
        .join("\n      ")}
    </nav>

    ${renderLabsByTrack(labs, ".")}

    ${renderDeckFeatureBanner(".")}
  </div>`;

  const scriptHtml = `<script>
  (() => {
    const switcher = document.getElementById("lab-switcher");
    const groups = Array.from(document.querySelectorAll("[data-track-group]"));
    const applyTrack = (track) => {
      switcher?.querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.getAttribute("data-track") === track));
      groups.forEach((g) => {
        g.style.display = track === "all" || g.getAttribute("data-track-group") === track ? "" : "none";
      });
    };
    switcher?.querySelectorAll("button[data-track]").forEach((btn) => {
      btn.addEventListener("click", () => applyTrack(btn.getAttribute("data-track") || "all"));
    });
    const hashMatch = /^#track-([a-z0-9-]+)$/i.exec(window.location.hash || "");
    if (hashMatch && groups.some((g) => g.getAttribute("data-track-group") === hashMatch[1])) {
      applyTrack(hashMatch[1]);
    }
  })();
  </script>`;

  return renderShell({
    title: "Labs · Umwelten",
    description: `${labs.length} prompt-first labs across 5 tracks on Pi and Pi Durable: Durable Runtime, Protocols & Multi-Agent, Workbench & Surfaces, Conversational Voice, and Evals & Specs.`,
    activeNav: "labs",
    prefix: ".",
    labCount: labs.length,
    bodyHtml,
    scriptHtml,
  });
}

function buildSingleLabPage(lab: LoadedLab, index: number, allLabs: LoadedLab[]): string {
  const prev = allLabs[(index - 1 + allLabs.length) % allLabs.length];
  const next = allLabs[(index + 1) % allLabs.length];

  const storylineHtml = `<div class="issue-storyline">
    <div class="storyline-inner">
      <a class="storyline-back" href="../labs.html">&larr; All Labs</a>
      <span class="storyline-center">
        <span class="storyline-pill">${esc(lab.trackLabel)}</span>
        <span class="storyline-title">${esc(lab.title)}</span>
      </span>
      <div class="storyline-actions">
        <button type="button" class="storyline-btn" id="copy-lab-md-top">Copy Full MD</button>
        <button type="button" class="storyline-btn is-primary" data-copy-prompt>Copy Prompt</button>
      </div>
    </div>
  </div>`;

  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">${esc(lab.trackLabel)} &middot; ${esc(lab.badge)}</div>
      <h1>${esc(lab.title)}</h1>
      <p class="hero-subtitle">${esc(lab.goal)}</p>
      <div class="hero-meta">
        <span><span class="badge badge-pareto">${esc(lab.badge)}</span></span>
        ${lab.needs.length > 0 ? `<span><strong>Needs:</strong> ${esc(lab.needs.join(", "))}</span>` : ""}
        ${lab.smokeCommand ? `<span><strong>Smoke:</strong> <code>${esc(lab.smokeCommand)}</code></span>` : ""}
        ${lab.runCommand ? `<span><strong>Run:</strong> <code>${esc(lab.runCommand)}</code></span>` : ""}
        ${lab.deck ? `<span><a href="${esc(lab.deck)}" target="_blank" rel="noopener">Deck &nearr;</a></span>` : ""}
        <span>Source: <a href="https://github.com/The-Focus-AI/umwelten/tree/main/examples/${esc(lab.slug)}" target="_blank" rel="noopener"><code>examples/${esc(lab.slug)}</code></a></span>
      </div>
      ${
        lab.anchors.length > 0
          ? `<div class="lab-anchors" aria-label="Repository anchors">${lab.anchors
              .map(
                (a) =>
                  `<a class="lab-anchor-chip" href="${esc(a.href)}" target="_blank" rel="noopener">${esc(a.label)} &nearr;</a>`,
              )
              .join("")}</div>`
          : ""
      }
    </div>

    <article class="lab-article">
      ${lab.bodyHtml}
    </article>

    <nav class="prev-next-grid" aria-label="Adjacent labs">
      <a class="item-card" href="./${prev.slug}.html">
        <div>
          <div class="item-meta">
            <span class="item-kind">&larr; Previous</span>
            <span>${esc(prev.trackLabel)}</span>
          </div>
          <h3>${esc(prev.title)}</h3>
        </div>
        <div class="item-footer">
          <span>${esc(prev.badge)}</span>
          <span class="item-cta">Open &rarr;</span>
        </div>
      </a>
      <a class="item-card" href="./${next.slug}.html">
        <div>
          <div class="item-meta">
            <span class="item-kind">Next &rarr;</span>
            <span>${esc(next.trackLabel)}</span>
          </div>
          <h3>${esc(next.title)}</h3>
        </div>
        <div class="item-footer">
          <span>${esc(next.badge)}</span>
          <span class="item-cta">Open &rarr;</span>
        </div>
      </a>
    </nav>
  </div>`;

  const payloadJson = JSON.stringify({
    prompt: lab.promptText,
    md: lab.rawMarkdown,
    snippets: lab.codeSnippets,
  }).replace(/<\//g, "<\\/");

  const scriptHtml = `<script>
  (() => {
    const LAB_DATA = ${payloadJson};
    document.querySelectorAll("[data-copy-prompt]").forEach((btn) => {
      btn.addEventListener("click", function () {
        copyTextWithFeedback(this, LAB_DATA.prompt, "Prompt Copied ✓");
      });
    });
    document.getElementById("copy-lab-md-top")?.addEventListener("click", function () {
      copyTextWithFeedback(this, LAB_DATA.md, "Markdown Copied ✓");
    });
    document.querySelectorAll("[data-copy-snippet]").forEach((btn) => {
      btn.addEventListener("click", function () {
        const idx = Number(this.getAttribute("data-copy-snippet"));
        const snippet = LAB_DATA.snippets[idx] || "";
        copyTextWithFeedback(this, snippet, "Copied ✓");
      });
    });
  })();
  </script>
  <script type="module">
    import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs";
    const isCream = document.documentElement.getAttribute("data-theme") === "cream";
    mermaid.initialize({
      startOnLoad: true,
      theme: isCream ? "base" : "dark",
      themeVariables: isCream
        ? {
            primaryColor: "#FAF8F3",
            primaryBorderColor: "#0E1014",
            primaryTextColor: "#0E1014",
            lineColor: "#9A6300",
            secondaryColor: "#E9E5D8",
            tertiaryColor: "#F3F1EA",
            fontFamily: "Inter, system-ui, sans-serif",
          }
        : {
            primaryColor: "#1A1E26",
            primaryBorderColor: "#F2B33D",
            primaryTextColor: "#F3F1EA",
            lineColor: "#F2B33D",
            secondaryColor: "#141820",
            tertiaryColor: "#0E1014",
            fontFamily: "Inter, system-ui, sans-serif",
          },
    });
  </script>`;

  return renderShell({
    title: `${lab.title} · Umwelten Labs`,
    description: lab.goal,
    activeNav: "labs",
    prefix: "..",
    labCount: allLabs.length,
    storylineHtml,
    bodyHtml,
    scriptHtml,
  });
}

function buildArchitecturePage(labCount: number): string {
  const decisionsPath = path.join(ROOT, "docs", "decisions.jsonl");
  const decisions = fs.existsSync(decisionsPath)
    ? fs
        .readFileSync(decisionsPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (l) =>
            JSON.parse(l) as {
              id: string;
              date: string;
              title: string;
              summary: string;
              resolution?: string;
            },
        )
    : [];

  const runsDir = path.join(ROOT, "docs", "runs");
  const runFolders = fs.existsSync(runsDir)
    ? fs
        .readdirSync(runsDir)
        .filter((d) => fs.existsSync(path.join(runsDir, d, "verdicts.jsonl")))
        .sort()
    : [];
  const latestRun = runFolders[runFolders.length - 1] ?? "";
  const verdicts = latestRun
    ? fs
        .readFileSync(path.join(runsDir, latestRun, "verdicts.jsonl"), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(
          (l) =>
            JSON.parse(l) as {
              pack: string;
              id: string;
              kind: string;
              verdict: string;
              evidence: string;
            },
        )
    : [];

  const passCount = verdicts.filter((v) => v.verdict === "pass").length;

  const bodyHtml = `<div class="container">
    <div class="hero">
      <div class="hero-label">Architecture &amp; session-spec-verify Ledger</div>
      <h1>Ten Packages on<br><em>Pi &amp; Pi Durable</em></h1>
      <p class="hero-subtitle">
        Rebasing Umwelten onto <code>@earendil-works/pi-ai</code>, <code>pi-coding-agent</code>, <code>pi-mcp</code>, and
        <code>pi-durable</code> eliminated ~107,000 lines of bespoke cognition, provider wrappers, Vercel AI SDK adapters,
        and custom agent containers &mdash; leaving only what extends Pi.
      </p>
      <div class="hero-meta">
        <span><strong>52,823</strong> workspace LoC (&minus;67%)</span>
        <span><strong>&minus;247</strong> npm packages removed</span>
        <span><strong>${passCount}/${verdicts.length}</strong> spec rules verified</span>
        <span>Run: <code>${esc(latestRun || "latest")}</code></span>
      </div>
    </div>

    <div class="stats-row">
      <div class="stat-card s-green">
        <div class="stat-num">${passCount}/${verdicts.length}</div>
        <div class="stat-label">Spec Rules Passing</div>
        <div class="stat-sub">session-spec-verify</div>
      </div>
      <div class="stat-card s-accent">
        <div class="stat-num">10</div>
        <div class="stat-label">Acyclic Packages</div>
        <div class="stat-sub">zero circular seams</div>
      </div>
      <div class="stat-card s-yellow">
        <div class="stat-num">&minus;93%</div>
        <div class="stat-label">Habitat LoC Cut</div>
        <div class="stat-sub">59,492 &rarr; 4,099 on pi-durable</div>
      </div>
      <div class="stat-card s-ink">
        <div class="stat-num">0</div>
        <div class="stat-label">Vercel SDK Deps</div>
        <div class="stat-sub">raw models.stream() only</div>
      </div>
    </div>

    ${renderDeckFeatureBanner(".")}

    <section class="report-section">
      <div class="section-num">01 &mdash; Workspace Package Matrix</div>
      <h2 class="section-title">What Pi owns vs. what each Umwelten package adds</h2>
      <div class="results-table-wrap">
        <table class="labs-table">
          <thead>
            <tr>
              <th>Package</th>
              <th>Layer</th>
              <th>LoC</th>
              <th>What It Adds Beyond Pi</th>
              <th>Rebase Delta</th>
            </tr>
          </thead>
          <tbody>
            ${ARCHITECTURE_PACKAGES.map(
              (pkg) => `<tr class="tier-1">
              <td class="model-cell">${esc(pkg.name)}</td>
              <td class="cost-cell">${esc(pkg.layer)}</td>
              <td class="score-cell">${pkg.loc.toLocaleString()}</td>
              <td class="cost-cell" style="white-space:normal;max-width:360px;color:var(--text)">${esc(pkg.role)}</td>
              <td class="cost-cell" style="white-space:normal;max-width:300px">${esc(pkg.piBaseline)}</td>
            </tr>`,
            ).join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">02 &mdash; Architectural Decisions (docs/decisions.jsonl)</div>
      <h2 class="section-title">Ratified rebase &amp; boundary invariants</h2>
      <div class="finding-grid">
        ${decisions
          .map(
            (d) => `<article class="finding-card">
          <div class="finding-head">
            <span class="f-num">${esc(d.id)}</span>
            <span class="f-date">${esc(d.date)}</span>
          </div>
          <h4>${esc(d.title)}</h4>
          <p>${esc(d.resolution || d.summary)}</p>
        </article>`,
          )
          .join("\n        ")}
      </div>
    </section>

    <section class="report-section">
      <div class="section-num">03 &mdash; Live Verification Verdicts (${esc(latestRun)})</div>
      <h2 class="section-title">Every invariant &amp; acceptance criterion checked against code and live runs</h2>
      <div class="results-table-wrap">
        <table class="labs-table">
          <thead>
            <tr>
              <th>Verdict</th>
              <th>Spec Pack</th>
              <th>Rule ID</th>
              <th>Kind</th>
              <th>Verified Evidence</th>
            </tr>
          </thead>
          <tbody>
            ${verdicts
              .map(
                (v) => `<tr class="${v.verdict === "pass" ? "tier-1" : "tier-4"}">
              <td><span class="badge ${v.verdict === "pass" ? "badge-green" : "badge-closed"}">${esc(v.verdict)}</span></td>
              <td class="cost-cell">${esc(v.pack)}</td>
              <td class="model-cell">${esc(v.id)}</td>
              <td class="cost-cell">${esc(v.kind)}</td>
              <td class="cost-cell" style="white-space:normal;max-width:440px">${esc(v.evidence)}</td>
            </tr>`,
              )
              .join("\n            ")}
          </tbody>
        </table>
      </div>
    </section>
  </div>`;

  return renderShell({
    title: "Architecture & Spec Verification · Umwelten",
    description: `The Umwelten package architecture on Pi & Pi Durable, ratified decisions (including D-11 Client Environments), and ${passCount}/${verdicts.length} passing session-spec-verify verdicts.`,
    activeNav: "architecture",
    prefix: ".",
    labCount,
    bodyHtml,
  });
}

function main() {
  const { mockWatch, liveWatch, archives, jevLive, codingBench, localLabs } =
    loadSiteDatasets(ROOT);
  const labs = loadLabs(ROOT);

  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT_DIR, "styles"), { recursive: true });
  fs.mkdirSync(path.join(OUT_DIR, "labs"), { recursive: true });
  fs.mkdirSync(path.join(OUT_DIR, "presentations", "durable-agents-architecture"), {
    recursive: true,
  });

  fs.writeFileSync(path.join(OUT_DIR, "styles", "labs.css"), LABS_CSS, "utf8");
  fs.writeFileSync(
    path.join(OUT_DIR, "index.html"),
    buildLandingPage(liveWatch, codingBench, labs, localLabs),
    "utf8",
  );
  fs.writeFileSync(path.join(OUT_DIR, "components.html"), buildComponentsPage(labs), "utf8");
  fs.writeFileSync(
    path.join(OUT_DIR, "models.html"),
    buildModelsPage(mockWatch, liveWatch, archives, jevLive, codingBench, labs, localLabs),
    "utf8",
  );
  fs.writeFileSync(path.join(OUT_DIR, "local.html"), buildLocalPage(archives, localLabs, labs.length), "utf8");
  fs.writeFileSync(
    path.join(OUT_DIR, "examples.html"),
    '<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=./labs.html"><title>Moved to Labs</title><a href="./labs.html">Examples are now Labs</a>\n',
    "utf8",
  );
  fs.writeFileSync(path.join(OUT_DIR, "labs.html"), buildLabsHubPage(labs), "utf8");
  fs.writeFileSync(path.join(OUT_DIR, "architecture.html"), buildArchitecturePage(labs.length), "utf8");

  labs.forEach((lab, i) => {
    const labDir = path.join(ROOT, "examples", lab.slug);
    const images = fs.readdirSync(labDir).filter((f) => /\.(svg|png|jpe?g|gif|webp)$/i.test(f));
    if (images.length > 0) {
      fs.mkdirSync(path.join(OUT_DIR, "labs", lab.slug), { recursive: true });
      for (const img of images) fs.copyFileSync(path.join(labDir, img), path.join(OUT_DIR, "labs", lab.slug, img));
    }
    fs.writeFileSync(
      path.join(OUT_DIR, "labs", `${lab.slug}.html`),
      buildSingleLabPage(lab, i, labs),
      "utf8",
    );
  });

  const deckSrc = path.join(ROOT, "presentations", "durable-agents-architecture", "index.html");
  const deckOut = path.join(OUT_DIR, "presentations", "durable-agents-architecture", "index.html");
  if (fs.existsSync(deckSrc)) {
    const rawDeck = fs.readFileSync(deckSrc, "utf8");
    const withHomeLink = rawDeck.replace(
      '<div class="ctrl-group">\n      <button type="button" class="ctrl-btn" id="btn-prev">',
      '<div class="ctrl-group">\n      <a href="../../index.html" class="ctrl-btn" style="text-decoration:none">&larr; Umwelten</a>\n      <button type="button" class="ctrl-btn" id="btn-prev">',
    );
    fs.writeFileSync(deckOut, withHomeLink, "utf8");
  }

  console.log(
    `Built umwelten.thefocus.ai static site (${7 + labs.length + 1} HTML pages + labs.css) from reports/data/*.json + examples/NN-* -> ${OUT_DIR}`,
  );
}

main();
