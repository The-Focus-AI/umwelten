/**
 * Pareto frontier maintenance, coverage-weighted parent sampling,
 * complementary merge pair selection, and deterministic PRNG.
 */

import type { CandidateRecord } from "./types.js";

/** Deterministic Mulberry32 PRNG in `[0, 1)`. */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Returns true if score vector `a` Pareto-dominates `b` across `taskIds`
 * (`a[t] >= b[t]` for all tasks and strictly greater on at least one).
 */
export function dominates(
  a: Record<string, number>,
  b: Record<string, number>,
  taskIds: string[],
): boolean {
  let strictlyBetter = false;
  for (const id of taskIds) {
    const va = a[id] ?? 0;
    const vb = b[id] ?? 0;
    if (va < vb) return false;
    if (va > vb) strictlyBetter = true;
  }
  return strictlyBetter;
}

export interface ParetoFrontierSummary {
  /** Task ID -> candidate ID(s) achieving the highest score on that task. */
  perTaskWinners: Record<string, string[]>;
  /** Non-dominated candidate IDs among task winners (or all non-dominated if tied). */
  frontierIds: string[];
  /** Candidate ID -> number of tasks on which it achieves the maximum score. */
  coverageCount: Record<string, number>;
}

/**
 * Compute the GEPA Pareto frontier over `records` across `taskIds`.
 *
 * 1. For every task, find the highest score achieved across the archive and the
 *    candidates achieving it.
 * 2. Keep the union of per-task winners, then prune any candidate strictly
 *    dominated across the full task set (preserving at least one winner per task).
 */
export function computeParetoFrontier(
  records: CandidateRecord[],
  taskIds: string[],
): ParetoFrontierSummary {
  if (records.length === 0) {
    return { perTaskWinners: {}, frontierIds: [], coverageCount: {} };
  }

  const perTaskWinners: Record<string, string[]> = {};
  const coverageCount: Record<string, number> = {};
  const winnerPool = new Set<string>();

  for (const taskId of taskIds) {
    let bestScore = -Infinity;
    for (const rec of records) {
      const s = rec.valScores[taskId] ?? 0;
      if (s > bestScore) bestScore = s;
    }
    const winners: string[] = [];
    for (const rec of records) {
      const s = rec.valScores[taskId] ?? 0;
      if (Math.abs(s - bestScore) <= 1e-12) {
        winners.push(rec.id);
        winnerPool.add(rec.id);
        coverageCount[rec.id] = (coverageCount[rec.id] ?? 0) + 1;
      }
    }
    perTaskWinners[taskId] = winners;
  }

  const byId = new Map(records.map((r) => [r.id, r]));
  const poolRecords = Array.from(winnerPool)
    .map((id) => byId.get(id)!)
    .filter(Boolean);

  const nonDominatedIds: string[] = [];
  for (const cand of poolRecords) {
    const isDominated = poolRecords.some(
      (other) =>
        other.id !== cand.id &&
        dominates(other.valScores, cand.valScores, taskIds),
    );
    if (!isDominated) {
      nonDominatedIds.push(cand.id);
    }
  }

  const frontierIds =
    nonDominatedIds.length > 0
      ? nonDominatedIds
      : [records[0]!.id];

  return { perTaskWinners, frontierIds, coverageCount };
}

/**
 * Sample a parent from the Pareto frontier with probability proportional to
 * how many validation tasks it leads (`coverageCount`), matching GEPA.
 */
export function selectParentFromFrontier(
  records: CandidateRecord[],
  taskIds: string[],
  rng: () => number,
): CandidateRecord {
  if (records.length === 0) {
    throw new Error("Cannot select parent from an empty archive.");
  }
  if (records.length === 1) return records[0]!;

  const { frontierIds, coverageCount } = computeParetoFrontier(records, taskIds);
  const byId = new Map(records.map((r) => [r.id, r]));
  const frontier = frontierIds
    .map((id) => byId.get(id))
    .filter((r): r is CandidateRecord => Boolean(r));

  const weights = frontier.map((r) => Math.max(1, coverageCount[r.id] ?? 1));
  const totalWeight = weights.reduce((acc, w) => acc + w, 0);
  let target = rng() * totalWeight;
  for (let i = 0; i < frontier.length; i++) {
    target -= weights[i]!;
    if (target <= 0) return frontier[i]!;
  }
  return frontier[frontier.length - 1]!;
}

export interface MergePairSelection {
  parentA: CandidateRecord;
  parentB: CandidateRecord;
  taskIdsWonByA: string[];
  taskIdsWonByB: string[];
}

/**
 * Select two frontier candidates with complementary strengths
 * (A strictly beats B on >= 1 task AND B strictly beats A on >= 1 task).
 */
export function selectMergePair(
  records: CandidateRecord[],
  taskIds: string[],
  rng: () => number,
): MergePairSelection | null {
  if (records.length < 2) return null;

  const { frontierIds } = computeParetoFrontier(records, taskIds);
  const byId = new Map(records.map((r) => [r.id, r]));
  const frontier = frontierIds
    .map((id) => byId.get(id))
    .filter((r): r is CandidateRecord => Boolean(r));

  if (frontier.length < 2) return null;

  const pairs: MergePairSelection[] = [];
  for (let i = 0; i < frontier.length; i++) {
    for (let j = i + 1; j < frontier.length; j++) {
      const a = frontier[i]!;
      const b = frontier[j]!;
      const taskIdsWonByA: string[] = [];
      const taskIdsWonByB: string[] = [];
      for (const taskId of taskIds) {
        const sa = a.valScores[taskId] ?? 0;
        const sb = b.valScores[taskId] ?? 0;
        if (sa > sb + 1e-12) taskIdsWonByA.push(taskId);
        else if (sb > sa + 1e-12) taskIdsWonByB.push(taskId);
      }
      if (taskIdsWonByA.length > 0 && taskIdsWonByB.length > 0) {
        pairs.push({
          parentA: a,
          parentB: b,
          taskIdsWonByA,
          taskIdsWonByB,
        });
      }
    }
  }

  if (pairs.length === 0) return null;
  const idx = Math.floor(rng() * pairs.length);
  return pairs[idx]!;
}
