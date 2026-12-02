/**
 * Editorial metadata & JSON data loaders for `umwelten.thefocus.ai`.
 *
 * IMPORTANT INVARIANT: Zero benchmark scores, latencies, or costs are hardcoded
 * in this file. Every measurement is loaded from committed JSON artifacts in
 * `reports/data/` produced by runnable scripts:
 *   - `pnpm run site:bench`            -> `examples/_model-watch/run.ts`
 *   - `pnpm run site:extract-archives` -> `scripts/extract-historical-reports.ts`
 */

import fs from "node:fs";
import path from "node:path";
import type {
  ArchivedHeadroomRow,
  ArchivedShowdownRow,
} from "./extract-historical-reports.js";

export interface LiveWatchTokens {
  prompt: number;
  completion: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
}

export interface LiveWatchModel {
  id: string;
  provider: string;
  tier: "cloud" | "local";
  weights: "open" | "closed";
  reasoningEffort?: string;
  effectiveThinkingLevel?: string;
  pricingPerMillion: { promptTokens: number; completionTokens: number } | null;
  combined: number;
  reasoning: number;
  reasoningRaw: string;
  knowledge: number;
  knowledgeRaw: string;
  instruction: number;
  instructionRaw: string;
  coding: number;
  codingRaw: string;
  tools: number;
  toolsRaw: string;
  elo: number | null;
  cost: number;
  timeSec: number;
  tokens?: LiveWatchTokens;
  tokPerSec?: number | null;
  taskBreakdown: Record<
    string,
    Array<{
      taskId: string;
      score: number;
      maxScore: number;
      details: string;
      costUsd: number;
      durationMs: number;
      tokens?: LiveWatchTokens;
      error?: string;
    }>
  >;
}

export interface LiveWatchArtifact {
  generatedAt: string;
  reproduceCommand: string;
  freshCommand: string;
  judgeModel: string;
  dimensions: Array<{
    id: string;
    label: string;
    maxScore: number;
    tasks: number;
    scoring: string;
  }>;
  totalSuiteCostUsd: number;
  judgeCostUsd?: number;
  eloJudgeCostUsd?: number;
  totalRunCostUsd?: number;
  models: LiveWatchModel[];
  unavailableCatalogueModels: Array<{
    provider: string;
    name: string;
    error: string;
  }>;
}

export interface HistoricalArchivesArtifact {
  extractedAt: string;
  showdown: {
    title: string;
    sourceReport: string;
    runDate: string;
    reproduceCommand: string;
    modelCount: number;
    totalCostUsd: number;
    rows: ArchivedShowdownRow[];
  };
  headroom: {
    title: string;
    sourceReport: string;
    runDate: string;
    hardware: string;
    reproduceCommand: string;
    rows: ArchivedHeadroomRow[];
  };
}

export interface JevLiveArtifact {
  executedAt: string;
  caseCount: number;
  reproduceCommand: string;
  nativeJev: {
    backend: string;
    summary: {
      calls: number;
      completed: number;
      failed: number;
      successfulCallLatencyMs: { p50: number; p95: number };
      groups: Array<{
        key: string;
        questions: number;
        valid: number;
        accuracyAmongValid: number;
        meanBrier: number | null;
        meanRankedProbabilityScore: number | null;
      }>;
    };
  };
  llmBaseline: {
    backend: string;
    summary: {
      calls: number;
      completed: number;
      failed: number;
      knownCostUsd: number;
      successfulCallLatencyMs: { p50: number; p95: number };
      groups: Array<{
        key: string;
        questions: number;
        valid: number;
        accuracyAmongValid: number;
        meanBrier: number | null;
        meanRankedProbabilityScore: number | null;
      }>;
    };
  };
}

export interface CodingBenchTaskSummary {
  id: string;
  title: string;
  difficulty: "easy" | "medium" | "hard";
  language: "typescript" | "python";
  tags: string[];
}

export interface CodingBenchTaskResult {
  taskId: string;
  title: string;
  difficulty: "easy" | "medium" | "hard";
  language: "typescript" | "python";
  passed: boolean;
  score: number;
  maxScore: number;
  details: string;
  visibleTests: { passed: number; failed: number; total: number };
  hiddenTests: { passed: number; failed: number; total: number };
  cheatedProtectedFiles: boolean;
  stopReason: "completed" | "turn_limit" | "timeout" | "error";
  durationMs: number;
  turns: number;
  toolCallsTotal: number;
  toolCallsByName: Record<string, number>;
  toolErrors: number;
  costUsd: number;
  tokenUsage: {
    prompt: number;
    completion: number;
    cacheRead: number;
    cacheWrite: number;
    reasoning: number;
    total: number;
  };
  changedFiles: string[];
  gitDiffStat: string;
  error?: string;
}

export interface CodingBenchModelRow {
  id: string;
  provider: string;
  tier: "cloud" | "local";
  weights: "open" | "closed";
  reasoningEffort: string;
  effectiveThinkingLevel: string;
  extensionProfile: string;
  pricingPerMillion: { promptTokens: number; completionTokens: number } | null;
  passedTasks: number;
  totalTasks: number;
  passRate: number;
  avgScore: number;
  totalCostUsd: number;
  totalTimeSec: number;
  avgTurns: number;
  totalToolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  tokens: LiveWatchTokens;
  tokPerSec: number | null;
  taskResults: CodingBenchTaskResult[];
}

export interface CodingBenchArtifact {
  mode: "live" | "mock";
  isMockPreview: boolean;
  generatedAt: string;
  reproduceCommand: string;
  freshCommand: string;
  extensionProfile: string;
  tasks: CodingBenchTaskSummary[];
  totalRunCostUsd: number;
  models: CodingBenchModelRow[];
  unavailableModels?: Array<{ provider: string; name: string; error: string }>;
}

export function loadCodingBenchData(rootDir: string): CodingBenchArtifact | null {
  const dataDir = path.join(rootDir, "reports", "data");
  const livePath = path.join(dataDir, "coding-bench-live.json");
  const mockPath = path.join(dataDir, "coding-bench-mock.json");
  if (fs.existsSync(livePath)) {
    const raw = JSON.parse(fs.readFileSync(livePath, "utf8")) as Omit<
      CodingBenchArtifact,
      "isMockPreview"
    >;
    return { ...raw, isMockPreview: false };
  }
  if (fs.existsSync(mockPath)) {
    const raw = JSON.parse(fs.readFileSync(mockPath, "utf8")) as Omit<
      CodingBenchArtifact,
      "isMockPreview"
    >;
    return { ...raw, isMockPreview: true };
  }
  return null;
}

export interface LocalLabRecipeRow {
  slug: string;
  planPath: string;
  planUrl: string;
  engine: string;
  status: string;
  decodePrimary: number | null;
  decodeDisplay: string;
  prefill4k: number | null;
  prefill32k: number | null;
  prefillDisplay: string;
  longRetrieval: string;
  peakRamGib: number | null;
  peakRamDisplay: string;
  recipeSummary: string;
}

export interface LocalLabMachineSnapshot {
  id: "m4-max" | "thor";
  label: string;
  repo: string;
  url: string;
  isPrivate: boolean;
  pushedAt: string;
  description: string;
  specs: {
    gpu: string;
    cpu: string;
    ram: string;
    os: string;
    note?: string;
  };
  recipes: LocalLabRecipeRow[];
  footnotes: string[];
  keyFindings: string[];
}

export interface LocalLabTemplateMeta {
  repo: string;
  url: string;
  isPrivate: boolean;
  pushedAt: string;
  description: string;
  stages: string[];
  startCommands: string;
  upstreamProjects: Array<{ name: string; url: string; purpose: string }>;
}

export interface LocalModelLabsArtifact {
  syncedAt: string;
  template: LocalLabTemplateMeta;
  machines: LocalLabMachineSnapshot[];
}

export function loadLocalModelLabsData(rootDir: string): LocalModelLabsArtifact | null {
  const filePath = path.join(rootDir, "reports", "data", "local-model-labs.json");
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as LocalModelLabsArtifact;
}

export function loadSiteDatasets(rootDir: string) {
  const dataDir = path.join(rootDir, "reports", "data");
  const mockWatch = JSON.parse(
    fs.readFileSync(path.join(dataDir, "model-watch-mock.json"), "utf8"),
  ) as LiveWatchArtifact & { mode?: string };
  const liveWatch = JSON.parse(
    fs.readFileSync(path.join(dataDir, "model-watch-live.json"), "utf8"),
  ) as LiveWatchArtifact;
  const archives = JSON.parse(
    fs.readFileSync(path.join(dataDir, "historical-archives.json"), "utf8"),
  ) as HistoricalArchivesArtifact;
  const jevLive = JSON.parse(
    fs.readFileSync(path.join(dataDir, "jev-live.json"), "utf8"),
  ) as JevLiveArtifact;
  const codingBench = loadCodingBenchData(rootDir);
  const localLabs = loadLocalModelLabsData(rootDir);

  return { mockWatch, liveWatch, archives, jevLive, codingBench, localLabs };
}

export interface ExamplePick {
  role: string;
  name: string;
  note: string;
}

export interface PackageNode {
  name: string;
  layer: string;
  loc: number;
  role: string;
  piBaseline: string;
}

export const ARCHITECTURE_PACKAGES: PackageNode[] = [
  {
    name: "@umwelten/pi",
    layer: "Sensemaking & Pi Bridge",
    loc: 1393,
    role: "Installable pi-package extension (session search, promotion, /umwelten-explorations) + uncapped runPiTurn / runPiStructuredObject over models.stream() + Mycel wire.",
    piBaseline: "Replaced packages/core cognition, Stimulus, Interaction, and 19 custom provider wrappers with Pi builtinModels() + ~/.pi/agent/models.json.",
  },
  {
    name: "@umwelten/sessions",
    layer: "Sensemaking & Pi Bridge",
    loc: 8980,
    role: "Read-only session adapters for Pi JSONL v3, Pi Durable SQLite, Claude Code, and Cursor; Exploration projection; ripgrep search; FACTS.md / AGENTS.md promotion.",
    piBaseline: "Pi stores single-harness JSONL; Umwelten correlates across harnesses and promotes durable knowledge.",
  },
  {
    name: "@umwelten/evaluation",
    layer: "Benchmarking & Calibration",
    loc: 9075,
    role: "Declarative EvalSuite, VerifyTask, uncapped Zod JudgeTask, disk EvaluationCache, PairwiseRanker Elo, 5-dim combiner, and Jev Brier/RPS/ECE probability calibration.",
    piBaseline: "Calls @umwelten/pi runPiTurn directly — zero Vercel AI SDK dependencies.",
  },
  {
    name: "@umwelten/habitat",
    layer: "Durable Agents & Hosts",
    loc: 4099,
    role: "Host-agnostic DurableHabitat & multi-tenant HabitatHost over pi-durable Storage/ExecutionEnv, Owned/Mounted ToolTask path guards, Turn Fan-out, and repository provisioning.",
    piBaseline: "Cut from 59,492 LoC to 4,099 LoC (-93%) by delegating state, SQLite/Postgres journals, and tool loops to @earendil-works/pi-durable.",
  },
  {
    name: "@umwelten/protocols",
    layer: "Protocols & UI Resources",
    loc: 2600,
    role: "RemoteMcpClient preserving MCP Apps ui:// _meta.ui.resourceUri, mcp-serve server, and A2A 1.0 Agent Card + JSON-RPC adapters.",
    piBaseline: "Cut from 10,230 LoC to 2,600 LoC (-75%) by adopting @leocavalcante/pi-a2a and @earendil-works/pi-mcp.",
  },
  {
    name: "@umwelten/mycel",
    layer: "Token Exchange",
    loc: 11850,
    role: "Authenticated OpenAI-compatible Token Exchange with outbound Supplier WebSockets, Guarantee-filtered dispatch, and integer micro-dollar ledger.",
    piBaseline: "Orthogonal marketplace layer; consumed by @umwelten/pi over standard HTTP without package coupling.",
  },
  {
    name: "@umwelten/supplier",
    layer: "Local GPU Agent",
    loc: 3820,
    role: "Probes local Ollama, llama-swap, and vLLM capability + concurrency Headroom and dials outbound to a Mycel Exchange.",
    piBaseline: "Turns local Apple Silicon & DGX boxes into metered, Guarantee-tagged Pi endpoints.",
  },
  {
    name: "@umwelten/substrate",
    layer: "Shared Visualization",
    loc: 1410,
    role: "Zero-dependency canvas/topology primitives shared by the Mycel Exchange landing shell.",
    piBaseline: "Pure leaf package at the root of the Exchange subgraph.",
  },
  {
    name: "@umwelten/cli",
    layer: "Operator CLI",
    loc: 6240,
    role: "umwelten eval, sessions, models, supplier, and habitat subcommands.",
    piBaseline: "Focused strictly on multi-model evals, cross-harness sessions, Habitats, and Mycel.",
  },
  {
    name: "umwelten",
    layer: "Published Umbrella",
    loc: 3356,
    role: "Single publishable npm package bundling the CLI binary and public TypeScript entrypoints.",
    piBaseline: "Ships clean ESM dist without transitive Vercel AI SDK bloat (-247 npm packages).",
  },
];
