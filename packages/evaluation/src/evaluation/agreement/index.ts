/**
 * Quantitative inter-model agreement analysis and reporting for extraction /
 * regression benchmarks loaded via `loadSuite`.
 */

import type { Report, ReportSection, TableRow } from "../../reporting/types.js";
import type { SuiteResult, TaskResult } from "../combine/types.js";

export interface NumericAgreementOptions {
  /** Extract the numeric prediction from a TaskResult, or null/undefined if invalid/missing. */
  extractValue: (result: TaskResult) => number | null | undefined;
  /** Optional reference/ground-truth extractor from a TaskResult. */
  extractReference?: (result: TaskResult) => number | null | undefined;
  /** Which dimension key in `suiteResult.taskResults` to analyze (defaults to the first dimension). */
  dimensionId?: string;
  /** Tolerance bounds used for hit rates and pairwise agreement (defaults: 15% with a 25-unit floor). */
  tolerance?: {
    pct?: number;
    floor?: number;
  };
}

export interface ItemConsensus {
  taskId: string;
  validModels: number;
  reference: number | null;
  median: number;
  mean: number;
  q25: number;
  q75: number;
  iqr: number;
  min: number;
  max: number;
  cvPct: number;
  values: Record<string, number>;
}

export interface ModelAgreementSummary {
  modelKey: string;
  model: string;
  provider: string;
  n: number;
  maeVsRef: number | null;
  medAeVsRef: number | null;
  mapeVsRef: number | null;
  biasVsRef: number | null;
  withinToleranceVsRefPct: number | null;
  maeVsConsensus: number;
  medAeVsConsensus: number;
  biasVsConsensus: number;
  withinToleranceVsConsensusPct: number;
}

export interface PairwiseAgreement {
  modelA: string;
  modelB: string;
  nJoint: number;
  spearmanRho: number;
  pearsonR: number;
  medAbsDiff: number;
  meanAbsDiff: number;
  agreePct: number;
}

export interface NumericAgreementResult {
  dimensionId: string;
  tolerance: { pct: number; floor: number };
  items: ItemConsensus[];
  models: ModelAgreementSummary[];
  pairwise: PairwiseAgreement[];
  timestamp: Date;
}

function mean(nums: number[]): number {
  if (nums.length === 0) return NaN;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function median(nums: number[]): number {
  if (nums.length === 0) return NaN;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function quantile(nums: number[], q: number): number {
  if (nums.length === 0) return NaN;
  const sorted = [...nums].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sorted[base + 1] !== undefined
    ? sorted[base]! + rest * (sorted[base + 1]! - sorted[base]!)
    : sorted[base]!;
}

function stddev(nums: number[]): number {
  if (nums.length < 2) return 0;
  const m = mean(nums);
  const v = nums.reduce((acc, x) => acc + (x - m) * (x - m), 0) / nums.length;
  return Math.sqrt(v);
}

function pearson(xs: number[], ys: number[]): number {
  if (xs.length < 2) return NaN;
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    const vx = xs[i]! - mx;
    const vy = ys[i]! - my;
    num += vx * vy;
    dx += vx * vx;
    dy += vy * vy;
  }
  const denom = Math.sqrt(dx * dy);
  return denom === 0 ? NaN : num / denom;
}

function averageRanks(vals: number[]): number[] {
  const indexed = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(vals.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && indexed[j + 1]!.v === indexed[i]!.v) {
      j++;
    }
    const avg = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[indexed[k]!.i] = avg;
    i = j + 1;
  }
  return ranks;
}

function spearman(xs: number[], ys: number[]): number {
  if (xs.length < 2) return NaN;
  return pearson(averageRanks(xs), averageRanks(ys));
}

function isWithinTolerance(
  a: number,
  b: number,
  pct: number,
  floor: number,
): boolean {
  return Math.abs(a - b) <= Math.max(floor, Math.abs(b) * pct);
}

function finiteOrNull(n: number): number | null {
  return Number.isFinite(n) ? n : null;
}

function summarizeAgainstTarget(
  pairs: Array<{ pred: number; target: number }>,
  pct: number,
  floor: number,
): {
  mae: number;
  medAe: number;
  mape: number;
  bias: number;
  withinPct: number;
} {
  const abs = pairs.map((p) => Math.abs(p.pred - p.target));
  const signed = pairs.map((p) => p.pred - p.target);
  const pcts = pairs.map((p) =>
    p.target !== 0 ? (Math.abs(p.pred - p.target) / Math.abs(p.target)) * 100 : 0,
  );
  const hits = pairs.filter((p) =>
    isWithinTolerance(p.pred, p.target, pct, floor),
  ).length;
  return {
    mae: mean(abs),
    medAe: median(abs),
    mape: mean(pcts),
    bias: mean(signed),
    withinPct: pairs.length > 0 ? (hits / pairs.length) * 100 : NaN,
  };
}

/**
 * Compute per-item consensus, per-model error/consensus alignment, and pairwise
 * rank/magnitude agreement across models in a loaded `SuiteResult`.
 */
export function computeNumericAgreement(
  suiteResult: SuiteResult,
  options: NumericAgreementOptions,
): NumericAgreementResult {
  const pct = options.tolerance?.pct ?? 0.15;
  const floor = options.tolerance?.floor ?? 25;
  const dimensionId =
    options.dimensionId ??
    suiteResult.runInfo[0]?.evalName ??
    Array.from(suiteResult.taskResults.keys())[0];

  if (!dimensionId) {
    throw new Error("computeNumericAgreement: SuiteResult has no dimensions.");
  }

  const taskResults = suiteResult.taskResults.get(dimensionId) ?? [];
  const byTask = new Map<string, TaskResult[]>();
  const modelMeta = new Map<string, { model: string; provider: string }>();

  for (const sc of suiteResult.scorecards) {
    modelMeta.set(sc.modelKey, { model: sc.model, provider: sc.provider });
  }

  for (const tr of taskResults) {
    const list = byTask.get(tr.taskId) ?? [];
    list.push(tr);
    byTask.set(tr.taskId, list);
    if (!modelMeta.has(tr.modelKey)) {
      const rawModel =
        typeof tr.raw?.model === "string" ? tr.raw.model : tr.modelKey;
      const rawProvider =
        typeof tr.raw?.provider === "string" ? tr.raw.provider : "unknown";
      modelMeta.set(tr.modelKey, { model: rawModel, provider: rawProvider });
    }
  }

  const items: ItemConsensus[] = [];
  for (const [taskId, list] of Array.from(byTask.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const values: Record<string, number> = {};
    const nums: number[] = [];
    let reference: number | null = null;

    for (const tr of list) {
      if (reference === null && options.extractReference) {
        const refVal = options.extractReference(tr);
        if (typeof refVal === "number" && Number.isFinite(refVal)) {
          reference = refVal;
        }
      }
      const val = options.extractValue(tr);
      if (typeof val === "number" && Number.isFinite(val)) {
        values[tr.modelKey] = val;
        nums.push(val);
      }
    }

    if (nums.length === 0) continue;
    const m = mean(nums);
    const q25 = quantile(nums, 0.25);
    const q75 = quantile(nums, 0.75);
    items.push({
      taskId,
      validModels: nums.length,
      reference,
      median: median(nums),
      mean: m,
      q25,
      q75,
      iqr: q75 - q25,
      min: Math.min(...nums),
      max: Math.max(...nums),
      cvPct: m !== 0 ? (stddev(nums) / Math.abs(m)) * 100 : NaN,
      values,
    });
  }

  const modelKeys = Array.from(modelMeta.keys()).filter((mk) =>
    items.some((it) => it.values[mk] !== undefined),
  );

  const models: ModelAgreementSummary[] = modelKeys.map((mk) => {
    const meta = modelMeta.get(mk)!;
    const consPairs: Array<{ pred: number; target: number }> = [];
    const refPairs: Array<{ pred: number; target: number }> = [];

    for (const item of items) {
      const pred = item.values[mk];
      if (pred === undefined) continue;
      consPairs.push({ pred, target: item.median });
      if (item.reference !== null) {
        refPairs.push({ pred, target: item.reference });
      }
    }

    const consStats = summarizeAgainstTarget(consPairs, pct, floor);
    const refStats =
      refPairs.length > 0 ? summarizeAgainstTarget(refPairs, pct, floor) : null;

    return {
      modelKey: mk,
      model: meta.model,
      provider: meta.provider,
      n: consPairs.length,
      maeVsRef: refStats ? finiteOrNull(refStats.mae) : null,
      medAeVsRef: refStats ? finiteOrNull(refStats.medAe) : null,
      mapeVsRef: refStats ? finiteOrNull(refStats.mape) : null,
      biasVsRef: refStats ? finiteOrNull(refStats.bias) : null,
      withinToleranceVsRefPct: refStats
        ? finiteOrNull(refStats.withinPct)
        : null,
      maeVsConsensus: consStats.mae,
      medAeVsConsensus: consStats.medAe,
      biasVsConsensus: consStats.bias,
      withinToleranceVsConsensusPct: consStats.withinPct,
    };
  });

  models.sort((a, b) => {
    if (a.maeVsRef !== null && b.maeVsRef !== null && a.maeVsRef !== b.maeVsRef) {
      return a.maeVsRef - b.maeVsRef;
    }
    return a.maeVsConsensus - b.maeVsConsensus;
  });

  const pairwise: PairwiseAgreement[] = [];
  for (let i = 0; i < models.length; i++) {
    for (let j = i + 1; j < models.length; j++) {
      const a = models[i]!.modelKey;
      const b = models[j]!.modelKey;
      const xs: number[] = [];
      const ys: number[] = [];
      const diffs: number[] = [];
      let agreeCount = 0;

      for (const item of items) {
        const va = item.values[a];
        const vb = item.values[b];
        if (va === undefined || vb === undefined) continue;
        xs.push(va);
        ys.push(vb);
        diffs.push(Math.abs(va - vb));
        const mid = (va + vb) / 2;
        if (isWithinTolerance(va, vb, pct, floor) || Math.abs(va - vb) <= mid * pct) {
          agreeCount++;
        }
      }

      pairwise.push({
        modelA: a,
        modelB: b,
        nJoint: xs.length,
        spearmanRho: spearman(xs, ys),
        pearsonR: pearson(xs, ys),
        medAbsDiff: median(diffs),
        meanAbsDiff: mean(diffs),
        agreePct: xs.length > 0 ? (agreeCount / xs.length) * 100 : NaN,
      });
    }
  }

  return {
    dimensionId,
    tolerance: { pct, floor },
    items,
    models,
    pairwise,
    timestamp: new Date(),
  };
}

function fmtNum(n: number | null, digits = 1): string {
  return n !== null && Number.isFinite(n) ? n.toFixed(digits) : "—";
}

function fmtSigned(n: number | null, digits = 0): string {
  if (n === null || !Number.isFinite(n)) return "—";
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}`;
}

/**
 * Convert a `NumericAgreementResult` into a standard Umwelten `Report`
 * renderable via `Reporter`.
 */
export function buildAgreementReport(
  result: NumericAgreementResult,
  options?: { title?: string },
): Report {
  const title =
    options?.title ?? `Numeric Inter-Model Agreement (${result.dimensionId})`;
  const sections: ReportSection[] = [];

  const modelRows: TableRow[] = result.models.map((m) => ({
    model: `${m.provider}:${m.model}`,
    n: m.n,
    maeRef: fmtNum(m.maeVsRef, 1),
    medAeRef: fmtNum(m.medAeVsRef, 1),
    biasRef: fmtSigned(m.biasVsRef, 0),
    maePeer: fmtNum(m.maeVsConsensus, 1),
    biasPeer: fmtSigned(m.biasVsConsensus, 0),
    agreePeer: `${fmtNum(m.withinToleranceVsConsensusPct, 0)}%`,
  }));

  sections.push({
    title: "Model Accuracy & Consensus Alignment",
    description: `Tolerance: ±${Math.round(result.tolerance.pct * 100)}% (floor ±${result.tolerance.floor})`,
    content: {
      type: "table",
      data: {
        columns: [
          { key: "model", label: "Model", align: "left" },
          { key: "n", label: "N", align: "right" },
          { key: "maeRef", label: "MAE vs Ref", align: "right" },
          { key: "medAeRef", label: "MedAE Ref", align: "right" },
          { key: "biasRef", label: "Bias Ref", align: "right" },
          { key: "maePeer", label: "MAE Peer", align: "right" },
          { key: "biasPeer", label: "Bias Peer", align: "right" },
          { key: "agreePeer", label: "Peer Hit%", align: "right" },
        ],
        rows: modelRows,
      },
    },
  });

  const validPairs = result.pairwise.filter((p) => p.nJoint > 0);
  if (validPairs.length > 0) {
    const labelByKey = new Map(
      result.models.map((m) => [m.modelKey, `${m.provider}:${m.model}`]),
    );
    const formatPairs = (pairs: PairwiseAgreement[]): TableRow[] =>
      pairs.map((p) => ({
        pair: `${labelByKey.get(p.modelA) ?? p.modelA} ↔ ${labelByKey.get(p.modelB) ?? p.modelB}`,
        n: p.nJoint,
        medDiff: fmtNum(p.medAbsDiff, 1),
        rho: fmtNum(p.spearmanRho, 3),
        r: fmtNum(p.pearsonR, 3),
        agree: `${fmtNum(p.agreePct, 0)}%`,
      }));

    const pairCols = [
      { key: "pair", label: "Model Pair", align: "left" as const },
      { key: "n", label: "N", align: "right" as const },
      { key: "medDiff", label: "Med Diff", align: "right" as const },
      { key: "rho", label: "Spearman ρ", align: "right" as const },
      { key: "r", label: "Pearson r", align: "right" as const },
      { key: "agree", label: "Agree%", align: "right" as const },
    ];

    const closest = [...validPairs]
      .sort((a, b) => a.medAbsDiff - b.medAbsDiff || b.spearmanRho - a.spearmanRho)
      .slice(0, 8);
    sections.push({
      title: "Closest-Agreeing Model Pairs",
      content: {
        type: "table",
        data: { columns: pairCols, rows: formatPairs(closest) },
      },
    });

    const divergent = [...validPairs]
      .sort((a, b) => b.medAbsDiff - a.medAbsDiff || a.spearmanRho - b.spearmanRho)
      .slice(0, 8);
    sections.push({
      title: "Most-Divergent Model Pairs",
      content: {
        type: "table",
        data: { columns: pairCols, rows: formatPairs(divergent) },
      },
    });
  }

  const itemRows: TableRow[] = [...result.items]
    .sort((a, b) => (b.cvPct || 0) - (a.cvPct || 0))
    .map((it) => ({
      taskId: it.taskId,
      models: it.validModels,
      ref: it.reference !== null ? fmtNum(it.reference, 0) : "—",
      median: fmtNum(it.median, 0),
      iqr: fmtNum(it.iqr, 0),
      range: `${fmtNum(it.min, 0)}–${fmtNum(it.max, 0)}`,
      cv: `${fmtNum(it.cvPct, 1)}%`,
    }));

  sections.push({
    title: "Per-Item Consensus & Spread (Sorted by CV%)",
    content: {
      type: "table",
      data: {
        columns: [
          { key: "taskId", label: "Task", align: "left" },
          { key: "models", label: "N", align: "right" },
          { key: "ref", label: "Ref", align: "right" },
          { key: "median", label: "Median", align: "right" },
          { key: "iqr", label: "IQR", align: "right" },
          { key: "range", label: "Min–Max", align: "right" },
          { key: "cv", label: "CV%", align: "right" },
        ],
        rows: itemRows,
      },
    },
  });

  const best = result.models[0];
  return {
    id: `agreement-${result.dimensionId}-${Date.now()}`,
    title,
    type: "evaluation",
    timestamp: result.timestamp,
    summary: {
      totalItems: result.items.length,
      passed: result.models.length,
      failed: 0,
      successRate: 100,
      duration: 0,
      highlights: [
        `${result.models.length} models evaluated across ${result.items.length} items`,
        ...(best
          ? [
              `Top model: ${best.provider}:${best.model} (MAE vs Ref=${fmtNum(best.maeVsRef, 1)}, MAE vs Peer=${fmtNum(best.maeVsConsensus, 1)})`,
            ]
          : []),
      ],
    },
    sections,
  };
}
