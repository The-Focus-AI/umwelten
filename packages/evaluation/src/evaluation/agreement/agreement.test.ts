import { describe, expect, it } from "vitest";
import { Reporter } from "../../reporting/reporter.js";
import type { SuiteResult, TaskResult } from "../combine/types.js";
import { buildAgreementReport, computeNumericAgreement } from "./index.js";

function makeTaskResult(
  taskId: string,
  modelKey: string,
  model: string,
  provider: string,
  kcal: number,
  ref: number,
): TaskResult {
  return {
    taskId,
    modelKey,
    score: 5,
    cost: 0.001,
    durationMs: 100,
    raw: {
      model,
      provider,
      metadata: { kcal, ref },
    },
  };
}

describe("evaluation/agreement", () => {
  it("computes consensus, error metrics, pairwise Spearman/Pearson/MAD, and renders a Report", () => {
    const taskResults: TaskResult[] = [
      // item 1 (ref 200)
      makeTaskResult("p1", "m1-p", "m1", "p", 200, 200),
      makeTaskResult("p1", "m2-p", "m2", "p", 210, 200),
      makeTaskResult("p1", "m3-p", "m3", "p", 300, 200),
      // item 2 (ref 400)
      makeTaskResult("p2", "m1-p", "m1", "p", 400, 400),
      makeTaskResult("p2", "m2-p", "m2", "p", 420, 400),
      makeTaskResult("p2", "m3-p", "m3", "p", 500, 400),
      // item 3 (ref 600)
      makeTaskResult("p3", "m1-p", "m1", "p", 600, 600),
      makeTaskResult("p3", "m2-p", "m2", "p", 630, 600),
      makeTaskResult("p3", "m3-p", "m3", "p", 700, 600),
    ];

    const suiteResult: SuiteResult = {
      scorecards: [
        {
          modelKey: "m1-p",
          model: "m1",
          provider: "p",
          dimensions: new Map(),
          combinedPct: 100,
          totalCost: 0.003,
          totalDurationMs: 300,
        },
        {
          modelKey: "m2-p",
          model: "m2",
          provider: "p",
          dimensions: new Map(),
          combinedPct: 90,
          totalCost: 0.003,
          totalDurationMs: 300,
        },
        {
          modelKey: "m3-p",
          model: "m3",
          provider: "p",
          dimensions: new Map(),
          combinedPct: 50,
          totalCost: 0.003,
          totalDurationMs: 300,
        },
      ],
      runInfo: [
        {
          evalName: "calories",
          label: "Calories",
          runDir: "/tmp/unused",
          runNumber: 1,
          modelCount: 3,
          taskCount: 3,
        },
      ],
      taskResults: new Map([["calories", taskResults]]),
      timestamp: new Date(),
    };

    const agreement = computeNumericAgreement(suiteResult, {
      extractValue: (r) => r.raw?.metadata?.kcal,
      extractReference: (r) => r.raw?.metadata?.ref,
    });

    expect(agreement.items).toHaveLength(3);
    expect(agreement.items[0]!.median).toBe(210);
    expect(agreement.models[0]!.modelKey).toBe("m1-p");
    expect(agreement.models[0]!.maeVsRef).toBe(0);
    expect(agreement.models[2]!.biasVsRef).toBe(100);

    const m1m2 = agreement.pairwise.find(
      (p) =>
        (p.modelA === "m1-p" && p.modelB === "m2-p") ||
        (p.modelA === "m2-p" && p.modelB === "m1-p"),
    )!;
    expect(m1m2.spearmanRho).toBeCloseTo(1, 5);
    expect(m1m2.pearsonR).toBeCloseTo(1, 5);
    expect(m1m2.medAbsDiff).toBe(20);
    expect(m1m2.agreePct).toBe(100);

    const report = buildAgreementReport(agreement);
    const md = new Reporter({ colors: false }).toMarkdown(report);
    expect(md).toContain("Model Accuracy & Consensus Alignment");
    expect(md).toContain("p:m1");
    expect(md).toContain("Closest-Agreeing Model Pairs");
  });
});
