import { describe, expect, it } from "vitest";
import {
  computeParetoFrontier,
  createSeededRng,
  dominates,
  selectMergePair,
  selectParentFromFrontier,
  type CandidateRecord,
} from "./index.js";

function makeRecord(
  id: string,
  valScores: Record<string, number>,
): CandidateRecord {
  const vals = Object.values(valScores);
  return {
    id,
    candidate: { prompt: id },
    parentIds: [],
    iteration: 0,
    valScores,
    valMean: vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length),
    valTraces: {},
    createdAt: new Date().toISOString(),
  };
}

describe("GEPA Pareto frontier & selection", () => {
  it("computes dominance and Pareto frontier excluding dominated candidates", () => {
    const taskIds = ["t1", "t2", "t3"];
    expect(
      dominates({ t1: 1, t2: 0.5, t3: 0.5 }, { t1: 0.9, t2: 0.5, t3: 0.5 }, taskIds),
    ).toBe(true);
    expect(
      dominates({ t1: 1, t2: 0.2, t3: 0.5 }, { t1: 0.9, t2: 0.5, t3: 0.5 }, taskIds),
    ).toBe(false);

    const seed = makeRecord("seed", { t1: 0.2, t2: 0.2, t3: 0.2 });
    const specA = makeRecord("spec-a", { t1: 1.0, t2: 0.9, t3: 0.1 });
    const specB = makeRecord("spec-b", { t1: 0.1, t2: 0.2, t3: 1.0 });
    const weak = makeRecord("weak", { t1: 0.8, t2: 0.8, t3: 0.1 });

    const summary = computeParetoFrontier([seed, specA, specB, weak], taskIds);
    expect(summary.perTaskWinners).toEqual({
      t1: ["spec-a"],
      t2: ["spec-a"],
      t3: ["spec-b"],
    });
    expect(summary.frontierIds.sort()).toEqual(["spec-a", "spec-b"]);
    expect(summary.coverageCount).toEqual({
      "spec-a": 2,
      "spec-b": 1,
    });
  });

  it("samples parents from the Pareto frontier proportional to task coverage", () => {
    const taskIds = ["t1", "t2", "t3", "t4"];
    const specA = makeRecord("spec-a", { t1: 1, t2: 1, t3: 1, t4: 0 }); // leads 3 tasks
    const specB = makeRecord("spec-b", { t1: 0, t2: 0, t3: 0, t4: 1 }); // leads 1 task
    const dominated = makeRecord("dom", { t1: 0.5, t2: 0.5, t3: 0.5, t4: 0 });

    const rng = createSeededRng(12345);
    const counts: Record<string, number> = { "spec-a": 0, "spec-b": 0, dom: 0 };
    for (let i = 0; i < 400; i++) {
      const picked = selectParentFromFrontier([specA, specB, dominated], taskIds, rng);
      counts[picked.id] = (counts[picked.id] ?? 0) + 1;
    }

    expect(counts.dom).toBe(0);
    // Expected ratio is ~3:1 (300 vs 100)
    expect(counts["spec-a"]!).toBeGreaterThan(250);
    expect(counts["spec-b"]!).toBeGreaterThan(50);
  });

  it("selects complementary frontier pairs for crossover merge and returns null when none exist", () => {
    const taskIds = ["t1", "t2"];
    const specA = makeRecord("spec-a", { t1: 1.0, t2: 0.2 });
    const specB = makeRecord("spec-b", { t1: 0.2, t2: 1.0 });
    const merged = makeRecord("merged", { t1: 1.0, t2: 1.0 });

    const rng = createSeededRng(7);
    const pair = selectMergePair([specA, specB], taskIds, rng);
    expect(pair).not.toBeNull();
    expect(pair!.parentA.id).toBe("spec-a");
    expect(pair!.parentB.id).toBe("spec-b");
    expect(pair!.taskIdsWonByA).toEqual(["t1"]);
    expect(pair!.taskIdsWonByB).toEqual(["t2"]);

    // Once a dominant candidate leads all tasks, no complementary pair exists
    expect(selectMergePair([specA, specB, merged], taskIds, rng)).toBeNull();
  });
});
