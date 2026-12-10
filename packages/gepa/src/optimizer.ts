/**
 * Genetic-Pareto (GEPA) reflective optimization loop.
 *
 * Maintains a Pareto frontier over validation tasks, samples minibatches from
 * the training set, delegates trace-grounded mutations to `reflector`, gates
 * full-validation runs on minibatch improvement, optionally runs Pareto crossover
 * merges, and persists candidates + execution traces to `outputDir`.
 */

import fs from "node:fs/promises";
import path from "node:path";
import {
  computeParetoFrontier,
  createSeededRng,
  selectMergePair,
  selectParentFromFrontier,
} from "./pareto.js";
import type {
  Candidate,
  CandidateRecord,
  EvalContext,
  EvalOutcome,
  ExecutionTrace,
  GepaOptions,
  GepaResult,
  GepaTask,
  ReflectionExample,
} from "./types.js";

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function sanitizeFileSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}

async function mapConcurrent<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.min(concurrency, items.length || 1));
  const results = new Array<R>(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!, idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

async function persistArchiveState(
  outputDir: string,
  archive: CandidateRecord[],
  valTaskIds: string[],
  meta: {
    evaluationsUsed: number;
    iterationsCompleted: number;
    totalCostUsd: number;
    stopReason?: GepaResult["stopReason"];
  },
): Promise<void> {
  await fs.mkdir(outputDir, { recursive: true });
  const frontier = computeParetoFrontier(archive, valTaskIds);

  for (const rec of archive) {
    const candDir = path.join(outputDir, "candidates", rec.id);
    await fs.mkdir(candDir, { recursive: true });
    for (const [key, value] of Object.entries(rec.candidate)) {
      await fs.writeFile(
        path.join(candDir, `${sanitizeFileSegment(key)}.txt`),
        value,
        "utf8",
      );
    }

    const traceDir = path.join(outputDir, "traces");
    await fs.mkdir(traceDir, { recursive: true });
    await fs.writeFile(
      path.join(traceDir, `${rec.id}.json`),
      JSON.stringify(
        {
          id: rec.id,
          iteration: rec.iteration,
          parentIds: rec.parentIds,
          mutatedKey: rec.mutatedKey,
          diagnosis: rec.diagnosis,
          rationale: rec.rationale,
          valMean: rec.valMean,
          valScores: rec.valScores,
          valTraces: rec.valTraces,
        },
        null,
        2,
      ),
      "utf8",
    );
  }

  const best = [...archive].sort((a, b) => b.valMean - a.valMean)[0];
  const stateSummary = {
    updatedAt: new Date().toISOString(),
    ...meta,
    bestCandidateId: best?.id ?? null,
    bestValMean: best?.valMean ?? 0,
    paretoFrontierIds: frontier.frontierIds,
    perTaskWinners: frontier.perTaskWinners,
    candidates: archive.map((c) => ({
      id: c.id,
      parentIds: c.parentIds,
      mutatedKey: c.mutatedKey,
      diagnosis: c.diagnosis,
      rationale: c.rationale,
      iteration: c.iteration,
      valMean: c.valMean,
      valScores: c.valScores,
      minibatchBefore: c.minibatchBefore,
      minibatchAfter: c.minibatchAfter,
      createdAt: c.createdAt,
    })),
  };

  await fs.writeFile(
    path.join(outputDir, "gepa-state.json"),
    JSON.stringify(stateSummary, null, 2),
    "utf8",
  );
}

/**
 * Run trace-native Genetic-Pareto (GEPA) optimization over `seed` using
 * `trainset` for minibatch reflection and `valset` for Pareto frontier gating.
 */
export async function optimizeWithGepa<TInput = unknown>(
  options: GepaOptions<TInput>,
): Promise<GepaResult> {
  if (options.trainset.length === 0) {
    throw new Error("optimizeWithGepa requires a non-empty trainset.");
  }
  if (options.valset.length === 0) {
    throw new Error("optimizeWithGepa requires a non-empty valset.");
  }

  const startedAt = Date.now();
  const componentKeys =
    options.componentKeys && options.componentKeys.length > 0
      ? options.componentKeys
      : Object.keys(options.seed);
  if (componentKeys.length === 0) {
    throw new Error("optimizeWithGepa requires at least one candidate component.");
  }

  const minibatchSize = Math.max(
    1,
    Math.min(options.minibatchSize ?? 3, options.trainset.length),
  );
  const maxIterations = options.maxIterations ?? 15;
  const maxEvaluations = options.maxEvaluations ?? Number.POSITIVE_INFINITY;
  const maxBudgetUsd = options.maxBudgetUsd ?? Number.POSITIVE_INFINITY;
  const mergeInterval = options.mergeInterval ?? 3;
  const skipPerfectMinibatch = options.skipPerfectMinibatch ?? true;
  const perfectThreshold = options.perfectThreshold ?? 0.9999;
  const minImprovement = options.minImprovement ?? 1e-6;
  const concurrency = Math.max(1, options.concurrency ?? 1);
  const rng = createSeededRng(options.seedRng ?? 42);

  const valTaskIds = options.valset.map((t) => t.id);

  let evaluationsUsed = 0;
  let totalCostUsd = 0;
  let nextCandidateNum = 0;

  async function evaluateTasks(
    candidate: Candidate,
    tasks: Array<GepaTask<TInput>>,
    ctx: EvalContext,
  ): Promise<Array<{ task: GepaTask<TInput>; outcome: EvalOutcome }>> {
    return mapConcurrent(tasks, concurrency, async (task) => {
      const outcome = await options.evaluator(candidate, task, ctx);
      evaluationsUsed += 1;
      totalCostUsd += outcome.costUsd ?? outcome.trace.metrics?.costUsd ?? 0;
      return { task, outcome };
    });
  }

  function makeRecord(params: {
    id: string;
    candidate: Candidate;
    parentIds: string[];
    mutatedKey?: string;
    diagnosis?: string;
    rationale?: string;
    iteration: number;
    valResults: Array<{ task: GepaTask<TInput>; outcome: EvalOutcome }>;
    minibatchBefore?: number;
    minibatchAfter?: number;
  }): CandidateRecord {
    const valScores: Record<string, number> = {};
    const valTraces: Record<string, ExecutionTrace> = {};
    for (const item of params.valResults) {
      valScores[item.task.id] = item.outcome.score;
      valTraces[item.task.id] = item.outcome.trace;
    }
    return {
      id: params.id,
      candidate: { ...params.candidate },
      parentIds: params.parentIds,
      mutatedKey: params.mutatedKey,
      diagnosis: params.diagnosis,
      rationale: params.rationale,
      iteration: params.iteration,
      valScores,
      valMean: mean(Object.values(valScores)),
      valTraces,
      minibatchBefore: params.minibatchBefore,
      minibatchAfter: params.minibatchAfter,
      createdAt: new Date().toISOString(),
    };
  }

  const seedId = `cand-${nextCandidateNum++}`;
  options.onEvent?.({
    type: "started",
    seedId,
    trainsetSize: options.trainset.length,
    valsetSize: options.valset.length,
    componentKeys,
    timestamp: Date.now(),
  });

  const seedValResults = await evaluateTasks(options.seed, options.valset, {
    phase: "seed-val",
    iteration: 0,
    candidateId: seedId,
  });
  const seedRecord = makeRecord({
    id: seedId,
    candidate: options.seed,
    parentIds: [],
    iteration: 0,
    valResults: seedValResults,
  });

  const archive: CandidateRecord[] = [seedRecord];
  options.onEvent?.({
    type: "seed_evaluated",
    record: seedRecord,
    timestamp: Date.now(),
  });

  if (options.outputDir) {
    await persistArchiveState(options.outputDir, archive, valTaskIds, {
      evaluationsUsed,
      iterationsCompleted: 0,
      totalCostUsd,
    });
  }

  // Shuffled epoch queue over trainset so every task gets visited fairly.
  let trainCursor = 0;
  let shuffledTrain = [...options.trainset];
  const reshuffleTrain = () => {
    shuffledTrain = [...options.trainset];
    for (let i = shuffledTrain.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = shuffledTrain[i]!;
      shuffledTrain[i] = shuffledTrain[j]!;
      shuffledTrain[j] = tmp;
    }
    trainCursor = 0;
  };
  reshuffleTrain();

  const nextMinibatch = (): Array<GepaTask<TInput>> => {
    const batch: Array<GepaTask<TInput>> = [];
    const seenIds = new Set<string>();
    while (batch.length < minibatchSize) {
      if (trainCursor >= shuffledTrain.length) {
        reshuffleTrain();
      }
      const next = shuffledTrain[trainCursor++]!;
      if (!seenIds.has(next.id)) {
        seenIds.add(next.id);
        batch.push(next);
      }
      if (seenIds.size === options.trainset.length) break;
    }
    return batch;
  };

  let iterationsCompleted = 0;
  let stopReason: GepaResult["stopReason"] = "max_iterations";
  let consecutivePerfectSkips = 0;

  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    if (evaluationsUsed >= maxEvaluations) {
      stopReason = "max_evaluations";
      break;
    }
    if (totalCostUsd >= maxBudgetUsd) {
      stopReason = "max_budget";
      break;
    }

    const frontier = computeParetoFrontier(archive, valTaskIds);
    const shouldTryMerge =
      Boolean(options.merger) &&
      mergeInterval > 0 &&
      iteration % mergeInterval === 0 &&
      evaluationsUsed + options.valset.length <= maxEvaluations;

    if (shouldTryMerge && options.merger) {
      const mergePair = selectMergePair(archive, valTaskIds, rng);
      if (mergePair) {
        const componentKey =
          componentKeys[(iteration - 1) % componentKeys.length]!;
        const mergeOut = await options.merger({
          componentKey,
          parentA: mergePair.parentA,
          parentB: mergePair.parentB,
          taskIdsWonByA: mergePair.taskIdsWonByA,
          taskIdsWonByB: mergePair.taskIdsWonByB,
          commonAncestorText: options.seed[componentKey],
        });
        totalCostUsd += mergeOut.costUsd ?? 0;

        const childCandidate: Candidate = {
          ...mergePair.parentA.candidate,
          [componentKey]: mergeOut.mergedText,
        };
        const childId = `cand-${nextCandidateNum++}`;
        const childValResults = await evaluateTasks(
          childCandidate,
          options.valset,
          {
            phase: "val",
            iteration,
            candidateId: childId,
          },
        );
        const childRecord = makeRecord({
          id: childId,
          candidate: childCandidate,
          parentIds: [mergePair.parentA.id, mergePair.parentB.id],
          mutatedKey: componentKey,
          rationale: mergeOut.rationale,
          iteration,
          valResults: childValResults,
        });

        const maxParentMean = Math.max(
          mergePair.parentA.valMean,
          mergePair.parentB.valMean,
        );
        const setsAnyTaskRecord = valTaskIds.some((tid) => {
          const maxArchive = Math.max(
            ...archive.map((r) => r.valScores[tid] ?? 0),
          );
          return (childRecord.valScores[tid] ?? 0) > maxArchive + minImprovement;
        });

        if (
          childRecord.valMean > maxParentMean + minImprovement ||
          setsAnyTaskRecord
        ) {
          archive.push(childRecord);
          const updatedFrontier = computeParetoFrontier(archive, valTaskIds);
          options.onEvent?.({
            type: "merge_accepted",
            iteration,
            record: childRecord,
            parentAId: mergePair.parentA.id,
            parentBId: mergePair.parentB.id,
            frontierIds: updatedFrontier.frontierIds,
            timestamp: Date.now(),
          });
        } else {
          options.onEvent?.({
            type: "merge_rejected",
            iteration,
            parentAId: mergePair.parentA.id,
            parentBId: mergePair.parentB.id,
            childMean: childRecord.valMean,
            reason: `Merged valMean=${childRecord.valMean.toFixed(4)} did not improve on maxParent=${maxParentMean.toFixed(4)}`,
            timestamp: Date.now(),
          });
        }

        iterationsCompleted = iteration;
        if (options.outputDir) {
          await persistArchiveState(options.outputDir, archive, valTaskIds, {
            evaluationsUsed,
            iterationsCompleted,
            totalCostUsd,
          });
        }
        continue;
      }
    }

    const parent = selectParentFromFrontier(archive, valTaskIds, rng);
    const componentKey = componentKeys[(iteration - 1) % componentKeys.length]!;
    const batch = nextMinibatch();

    options.onEvent?.({
      type: "iteration_start",
      iteration,
      parentId: parent.id,
      componentKey,
      taskIds: batch.map((t) => t.id),
      frontierIds: frontier.frontierIds,
      timestamp: Date.now(),
    });

    if (evaluationsUsed + batch.length > maxEvaluations) {
      stopReason = "max_evaluations";
      break;
    }

    const parentBatchResults = await evaluateTasks(parent.candidate, batch, {
      phase: "minibatch-parent",
      iteration,
      candidateId: parent.id,
    });
    const parentBatchMean = mean(
      parentBatchResults.map((r) => r.outcome.score),
    );

    const allPerfect =
      skipPerfectMinibatch &&
      parentBatchResults.every((r) => r.outcome.score >= perfectThreshold);
    if (allPerfect) {
      consecutivePerfectSkips += 1;
      iterationsCompleted = iteration;
      options.onEvent?.({
        type: "candidate_rejected",
        iteration,
        parentId: parent.id,
        componentKey,
        minibatchBefore: parentBatchMean,
        minibatchAfter: parentBatchMean,
        reason: "minibatch-already-perfect",
        timestamp: Date.now(),
      });
      if (consecutivePerfectSkips >= Math.max(3, options.trainset.length)) {
        stopReason = "converged";
        break;
      }
      continue;
    }
    consecutivePerfectSkips = 0;

    const reflectionExamples: ReflectionExample<TInput>[] =
      parentBatchResults.map(({ task, outcome }) => ({
        task,
        score: outcome.score,
        trace: outcome.trace,
        subscores: outcome.subscores,
      }));

    const proposal = await options.reflector({
      componentKey,
      currentText: parent.candidate[componentKey] ?? "",
      fullCandidate: parent.candidate,
      examples: reflectionExamples,
      iteration,
    });
    totalCostUsd += proposal.costUsd ?? 0;

    options.onEvent?.({
      type: "mutation_proposed",
      iteration,
      parentId: parent.id,
      componentKey,
      diagnosis: proposal.diagnosis,
      rationale: proposal.rationale,
      timestamp: Date.now(),
    });

    if (proposal.updatedText === (parent.candidate[componentKey] ?? "")) {
      iterationsCompleted = iteration;
      options.onEvent?.({
        type: "candidate_rejected",
        iteration,
        parentId: parent.id,
        componentKey,
        minibatchBefore: parentBatchMean,
        minibatchAfter: parentBatchMean,
        reason: "no-op-mutation",
        timestamp: Date.now(),
      });
      continue;
    }

    if (evaluationsUsed + batch.length > maxEvaluations) {
      stopReason = "max_evaluations";
      break;
    }

    const childCandidate: Candidate = {
      ...parent.candidate,
      [componentKey]: proposal.updatedText,
    };
    const childId = `cand-${nextCandidateNum++}`;
    const childBatchResults = await evaluateTasks(childCandidate, batch, {
      phase: "minibatch-child",
      iteration,
      candidateId: childId,
    });
    const childBatchMean = mean(childBatchResults.map((r) => r.outcome.score));

    if (childBatchMean <= parentBatchMean + minImprovement) {
      iterationsCompleted = iteration;
      options.onEvent?.({
        type: "candidate_rejected",
        iteration,
        parentId: parent.id,
        componentKey,
        minibatchBefore: parentBatchMean,
        minibatchAfter: childBatchMean,
        reason: `minibatch did not improve (${childBatchMean.toFixed(4)} <= ${parentBatchMean.toFixed(4)})`,
        timestamp: Date.now(),
      });
      continue;
    }

    if (evaluationsUsed + options.valset.length > maxEvaluations) {
      stopReason = "max_evaluations";
      break;
    }

    const childValResults = await evaluateTasks(
      childCandidate,
      options.valset,
      {
        phase: "val",
        iteration,
        candidateId: childId,
      },
    );
    const childRecord = makeRecord({
      id: childId,
      candidate: childCandidate,
      parentIds: [parent.id],
      mutatedKey: componentKey,
      diagnosis: proposal.diagnosis,
      rationale: proposal.rationale,
      iteration,
      valResults: childValResults,
      minibatchBefore: parentBatchMean,
      minibatchAfter: childBatchMean,
    });
    archive.push(childRecord);

    const updatedFrontier = computeParetoFrontier(archive, valTaskIds);
    options.onEvent?.({
      type: "candidate_accepted",
      iteration,
      record: childRecord,
      minibatchBefore: parentBatchMean,
      minibatchAfter: childBatchMean,
      frontierIds: updatedFrontier.frontierIds,
      timestamp: Date.now(),
    });

    iterationsCompleted = iteration;
    if (options.outputDir) {
      await persistArchiveState(options.outputDir, archive, valTaskIds, {
        evaluationsUsed,
        iterationsCompleted,
        totalCostUsd,
      });
    }
  }

  const finalFrontier = computeParetoFrontier(archive, valTaskIds);
  const byId = new Map(archive.map((r) => [r.id, r]));
  const paretoFrontier = finalFrontier.frontierIds
    .map((id) => byId.get(id))
    .filter((r): r is CandidateRecord => Boolean(r));
  const bestCandidate = [...archive].sort((a, b) => b.valMean - a.valMean)[0]!;

  if (options.outputDir) {
    await persistArchiveState(options.outputDir, archive, valTaskIds, {
      evaluationsUsed,
      iterationsCompleted,
      totalCostUsd,
      stopReason,
    });
  }

  options.onEvent?.({
    type: "completed",
    bestCandidateId: bestCandidate.id,
    bestValMean: bestCandidate.valMean,
    evaluationsUsed,
    iterationsCompleted,
    totalCostUsd,
    stopReason,
    timestamp: Date.now(),
  });

  return {
    bestCandidate,
    paretoFrontier,
    archive,
    evaluationsUsed,
    iterationsCompleted,
    totalCostUsd,
    durationMs: Date.now() - startedAt,
    stopReason,
  };
}
