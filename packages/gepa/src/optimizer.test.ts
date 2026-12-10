import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { registerPiProvider } from "@umwelten/pi";
import {
  createPiReflector,
  optimizeWithGepa,
  type GepaEvent,
  type GepaTask,
} from "./index.js";

describe("optimizeWithGepa loop & Pi reflector", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-gepa-opt-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  const makeTasks = (): GepaTask<{ expectedRules: string[] }>[] => [
    {
      id: "t-attribution",
      input: { expectedRules: ["RULE:ATTRIBUTION"] },
    },
    {
      id: "t-coverage",
      input: { expectedRules: ["RULE:COVERAGE"] },
    },
  ];

  const evaluateRules = async (
    candidate: Record<string, string>,
    task: GepaTask<{ expectedRules: string[] }>,
  ) => {
    const text = candidate.skill_md ?? "";
    const hits = task.input.expectedRules.filter((r) => text.includes(r));
    const missing = task.input.expectedRules.filter((r) => !text.includes(r));
    const score = hits.length / task.input.expectedRules.length;
    return {
      score,
      costUsd: 0.01,
      trace: {
        source: "custom" as const,
        summary: `${task.id}: ${hits.length}/${task.input.expectedRules.length}`,
        steps: [],
        failures: missing.map((r) => ({
          id: `missing:${r}`,
          kind: "criterion" as const,
          message: `Missing required directive ${r}`,
          diagnosis: "spec_loss" as const,
        })),
      },
    };
  };

  it("gates mutations on minibatch improvement, synthesizes complementary Pareto winners via merge, and persists state", async () => {
    const tasks = makeTasks();
    const events: GepaEvent[] = [];
    let reflectCall = 0;

    const outDir = join(rootDir, "gepa-run");
    const result = await optimizeWithGepa({
      seed: { skill_md: "Base skill instructions." },
      trainset: tasks,
      valset: tasks,
      minibatchSize: 1,
      maxIterations: 4,
      mergeInterval: 3,
      seedRng: 11,
      outputDir: outDir,
      onEvent: (e) => events.push(e),
      evaluator: evaluateRules,
      reflector: async ({ currentText, examples }) => {
        reflectCall += 1;
        const missingMsgs = examples
          .flatMap((e) => e.trace.failures.map((f) => f.message))
          .join("\n");
        if (reflectCall === 1 && missingMsgs.includes("RULE:ATTRIBUTION")) {
          return {
            updatedText: `${currentText}\nRULE:ATTRIBUTION`,
            diagnosis: "Missing attribution directive in trace",
            rationale: "Add RULE:ATTRIBUTION",
            costUsd: 0.005,
          };
        }
        if (reflectCall === 2) {
          // Propose a specialization for COVERAGE from seed (or regression if parent had ATTRIBUTION)
          return {
            updatedText: "Base skill instructions.\nRULE:COVERAGE",
            diagnosis: "Missing coverage directive",
            rationale: "Specialize for coverage",
            costUsd: 0.005,
          };
        }
        // Regression test: return degraded text that won't beat minibatch
        return {
          updatedText: "Empty regression",
          diagnosis: "Bad proposal",
          rationale: "Should be rejected by minibatch gate",
          costUsd: 0.005,
        };
      },
      merger: async ({ parentA, parentB, componentKey }) => {
        const lines = Array.from(
          new Set([
            ...(parentA.candidate[componentKey] ?? "").split("\n"),
            ...(parentB.candidate[componentKey] ?? "").split("\n"),
          ]),
        );
        return {
          mergedText: lines.join("\n"),
          rationale: "Union complementary directives from both Pareto winners.",
          costUsd: 0.005,
        };
      },
    });

    // At minimum, seed -> cand-1 (wins attribution) and either merge or cand-2 improves valMean
    expect(result.bestCandidate.valMean).toBeGreaterThan(0);
    expect(result.archive.length).toBeGreaterThanOrEqual(2);
    expect(events.some((e) => e.type === "candidate_accepted")).toBe(true);
    expect(events.some((e) => e.type === "completed")).toBe(true);

    const savedState = JSON.parse(
      await readFile(join(outDir, "gepa-state.json"), "utf8"),
    ) as { bestCandidateId: string; paretoFrontierIds: string[] };
    expect(savedState.bestCandidateId).toBe(result.bestCandidate.id);
    expect(savedState.paretoFrontierIds.length).toBeGreaterThan(0);
  });

  it("synthesizes a 1.0 candidate via crossover merge when two Pareto winners cover disjoint tasks", async () => {
    const tasks = makeTasks();
    let call = 0;

    const result = await optimizeWithGepa({
      seed: { skill_md: "Base" },
      trainset: tasks,
      valset: tasks,
      minibatchSize: 1,
      maxIterations: 3,
      mergeInterval: 3,
      seedRng: 1,
      evaluator: evaluateRules,
      reflector: async ({ examples }) => {
        call += 1;
        const targetTask = examples[0]?.task.id;
        // On iter 1 targetTask gets its rule; on iter 2 if same parent was picked we swap
        if (call === 1) {
          return {
            updatedText:
              targetTask === "t-attribution"
                ? "Base\nRULE:ATTRIBUTION"
                : "Base\nRULE:COVERAGE",
            diagnosis: "Specialize 1",
            rationale: "Add first rule",
          };
        }
        return {
          updatedText:
            targetTask === "t-coverage"
              ? "Base\nRULE:COVERAGE"
              : "Base\nRULE:ATTRIBUTION",
          diagnosis: "Specialize 2",
          rationale: "Add second rule",
        };
      },
      merger: async ({ parentA, parentB, componentKey }) => {
        const merged = Array.from(
          new Set([
            ...(parentA.candidate[componentKey] ?? "").split("\n"),
            ...(parentB.candidate[componentKey] ?? "").split("\n"),
          ]),
        ).join("\n");
        return {
          mergedText: merged,
          rationale: "Combined both winning directives",
        };
      },
    });

    expect(result.bestCandidate.valMean).toBe(1);
    expect(result.bestCandidate.candidate.skill_md).toContain("RULE:ATTRIBUTION");
    expect(result.bestCandidate.candidate.skill_md).toContain("RULE:COVERAGE");
  });

  it("respects maxEvaluations and maxBudgetUsd caps", async () => {
    const tasks = makeTasks();
    const resEvalCap = await optimizeWithGepa({
      seed: { skill_md: "Base" },
      trainset: tasks,
      valset: tasks,
      minibatchSize: 1,
      maxIterations: 10,
      maxEvaluations: 3,
      evaluator: evaluateRules,
      reflector: async ({ currentText }) => ({
        updatedText: `${currentText}\nRULE:ATTRIBUTION`,
        diagnosis: "d",
        rationale: "r",
      }),
    });
    expect(resEvalCap.stopReason).toBe("max_evaluations");
    expect(resEvalCap.evaluationsUsed).toBeLessThanOrEqual(4);

    const resBudgetCap = await optimizeWithGepa({
      seed: { skill_md: "Base" },
      trainset: tasks,
      valset: tasks,
      minibatchSize: 1,
      maxIterations: 10,
      maxBudgetUsd: 0.015,
      evaluator: evaluateRules,
      reflector: async ({ currentText }) => ({
        updatedText: `${currentText}\nRULE:ATTRIBUTION`,
        diagnosis: "d",
        rationale: "r",
      }),
    });
    expect(resBudgetCap.stopReason).toBe("max_budget");
  });

  it("drives createPiReflector with trace formatting over pi-ai structured output", async () => {
    let seenPrompt = "";
    const faux = fauxProvider({
      provider: "faux-gepa-reflector",
      models: [{ id: "ref-1" }],
    });
    faux.setResponses([
      (ctx) => {
        const userMsg = ctx.messages.find((m) => m.role === "user");
        seenPrompt =
          typeof userMsg?.content === "string"
            ? userMsg.content
            : JSON.stringify(userMsg?.content);
        return fauxAssistantMessage(
          [
            fauxToolCall("__structured_output", {
              diagnosis: "Trace showed missing RULE:COVERAGE directive",
              rationale: "Add general coverage rule",
              updatedText: "Base\nRULE:COVERAGE",
            }),
          ],
          { stopReason: "toolUse" },
        );
      },
    ]);
    registerPiProvider(faux.provider);

    const reflector = createPiReflector({
      model: { provider: "faux-gepa-reflector", name: "ref-1" },
      preserveConstraints: ["Never modify Tier 0 standards"],
    });

    const out = await reflector({
      componentKey: "skill_md",
      currentText: "Base",
      fullCandidate: { skill_md: "Base" },
      iteration: 1,
      examples: [
        {
          task: { id: "t-cov", input: {} },
          score: 0,
          trace: {
            source: "roundtrip",
            summary: "Failed cold rebuild",
            steps: [],
            failures: [
              {
                id: "missing-rule",
                kind: "spec_loss",
                message: "Expected 302 redirect rule in docs/specs/",
                diagnosis: "spec_loss",
              },
            ],
          },
        },
      ],
    });

    expect(seenPrompt).toContain("Expected 302 redirect rule in docs/specs/");
    expect(seenPrompt).toContain("Never modify Tier 0 standards");
    expect(out.updatedText).toBe("Base\nRULE:COVERAGE");
    expect(out.diagnosis).toContain("RULE:COVERAGE");
  });
});
