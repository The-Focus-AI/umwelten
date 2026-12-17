/**
 * Core types for trace-native Genetic-Pareto (GEPA) reflective optimization
 * and round-trip spec distillation / cold-rebuild benchmarking.
 */

export type Candidate = Record<string, string>;

export interface GepaTask<TInput = unknown> {
  id: string;
  label?: string;
  input: TInput;
  metadata?: Record<string, unknown>;
}

export interface TraceStep {
  kind:
    | "user"
    | "assistant"
    | "tool"
    | "thinking"
    | "verification"
    | "diff"
    | "note";
  title?: string;
  content: string;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  isError?: boolean;
  timestamp?: string;
}

export interface TraceFailure {
  id: string;
  kind:
    | "test"
    | "invariant"
    | "anti_spec"
    | "criterion"
    | "assumption"
    | "oracle"
    | "tool_error"
    | "spec_loss"
    | "builder_gap"
    | "other";
  message: string;
  diagnosis?:
    | "w_drift"
    | "s_bug"
    | "spec_ambiguity"
    | "spec_loss"
    | "builder_gap"
    | null;
  evidence?: string;
  expected?: string;
  actual?: string;
  counterexample?: string;
  seed?: number;
  propertyKind?:
    | "invariant"
    | "anti_spec"
    | "metamorphic"
    | "roundtrip"
    | "state_machine"
    | "differential";
}

export interface TraceMetrics {
  score?: number;
  maxScore?: number;
  turns?: number;
  toolCalls?: number;
  toolErrors?: number;
  costUsd?: number;
  durationMs?: number;
  tokensTotal?: number;
  visiblePassed?: number;
  visibleTotal?: number;
  hiddenPassed?: number;
  hiddenTotal?: number;
}

export interface ExecutionTrace {
  source:
    | "coding-session"
    | "sessions"
    | "pi-turn"
    | "spec-verify"
    | "roundtrip"
    | "custom";
  summary: string;
  steps: TraceStep[];
  failures: TraceFailure[];
  metrics?: TraceMetrics;
  diffStat?: string;
  diffExcerpt?: string;
  artifacts?: Record<string, string>;
  rawTranscriptPath?: string;
}

export interface SpecVerifyVerdict {
  pack: string;
  packVersion?: number;
  id: string;
  kind: "invariant" | "anti_spec" | "criterion" | "assumption" | "oracle";
  verdict: "pass" | "fail" | "inconclusive" | "waived";
  diagnosis?: "w_drift" | "s_bug" | "spec_ambiguity" | null;
  evidence?: string;
  proposal?: string | null;
  waivedBy?: string | null;
}

export interface EvalContext {
  phase: "seed-val" | "minibatch-parent" | "minibatch-child" | "val";
  iteration: number;
  candidateId: string;
}

export interface EvalOutcome {
  score: number;
  trace: ExecutionTrace;
  costUsd?: number;
  durationMs?: number;
  subscores?: Record<string, number>;
}

export type GepaEvaluator<TInput = unknown> = (
  candidate: Candidate,
  task: GepaTask<TInput>,
  ctx: EvalContext,
) => Promise<EvalOutcome>;

export interface ReflectionExample<TInput = unknown> {
  task: GepaTask<TInput>;
  score: number;
  trace: ExecutionTrace;
  subscores?: Record<string, number>;
}

export interface ReflectorInput<TInput = unknown> {
  componentKey: string;
  currentText: string;
  fullCandidate: Candidate;
  examples: ReflectionExample<TInput>[];
  iteration: number;
}

export interface ReflectorOutput {
  updatedText: string;
  diagnosis: string;
  rationale: string;
  costUsd?: number;
}

export type ReflectorFn<TInput = unknown> = (
  input: ReflectorInput<TInput>,
) => Promise<ReflectorOutput>;

export interface CandidateRecord {
  id: string;
  candidate: Candidate;
  parentIds: string[];
  mutatedKey?: string;
  diagnosis?: string;
  rationale?: string;
  iteration: number;
  valScores: Record<string, number>;
  valMean: number;
  valTraces: Record<string, ExecutionTrace>;
  minibatchBefore?: number;
  minibatchAfter?: number;
  createdAt: string;
}

export interface MergerInput {
  componentKey: string;
  parentA: CandidateRecord;
  parentB: CandidateRecord;
  taskIdsWonByA: string[];
  taskIdsWonByB: string[];
  commonAncestorText?: string;
}

export interface MergerOutput {
  mergedText: string;
  rationale: string;
  costUsd?: number;
}

export type MergerFn = (input: MergerInput) => Promise<MergerOutput>;

export type GepaEvent =
  | {
      type: "started";
      seedId: string;
      trainsetSize: number;
      valsetSize: number;
      componentKeys: string[];
      timestamp: number;
    }
  | {
      type: "seed_evaluated";
      record: CandidateRecord;
      timestamp: number;
    }
  | {
      type: "iteration_start";
      iteration: number;
      parentId: string;
      componentKey: string;
      taskIds: string[];
      frontierIds: string[];
      timestamp: number;
    }
  | {
      type: "mutation_proposed";
      iteration: number;
      parentId: string;
      componentKey: string;
      diagnosis: string;
      rationale: string;
      timestamp: number;
    }
  | {
      type: "candidate_accepted";
      iteration: number;
      record: CandidateRecord;
      minibatchBefore: number;
      minibatchAfter: number;
      frontierIds: string[];
      timestamp: number;
    }
  | {
      type: "candidate_rejected";
      iteration: number;
      parentId: string;
      componentKey: string;
      minibatchBefore: number;
      minibatchAfter: number;
      reason: string;
      timestamp: number;
    }
  | {
      type: "merge_accepted";
      iteration: number;
      record: CandidateRecord;
      parentAId: string;
      parentBId: string;
      frontierIds: string[];
      timestamp: number;
    }
  | {
      type: "merge_rejected";
      iteration: number;
      parentAId: string;
      parentBId: string;
      childMean: number;
      reason: string;
      timestamp: number;
    }
  | {
      type: "completed";
      bestCandidateId: string;
      bestValMean: number;
      evaluationsUsed: number;
      iterationsCompleted: number;
      totalCostUsd: number;
      stopReason: GepaResult["stopReason"];
      timestamp: number;
    };

export interface GepaOptions<TInput = unknown> {
  seed: Candidate;
  trainset: Array<GepaTask<TInput>>;
  valset: Array<GepaTask<TInput>>;
  evaluator: GepaEvaluator<TInput>;
  reflector: ReflectorFn<TInput>;
  merger?: MergerFn;
  componentKeys?: string[];
  minibatchSize?: number;
  maxIterations?: number;
  maxEvaluations?: number;
  maxBudgetUsd?: number;
  mergeInterval?: number;
  skipPerfectMinibatch?: boolean;
  perfectThreshold?: number;
  minImprovement?: number;
  concurrency?: number;
  seedRng?: number;
  outputDir?: string;
  onEvent?: (event: GepaEvent) => void;
}

export interface GepaResult {
  bestCandidate: CandidateRecord;
  paretoFrontier: CandidateRecord[];
  archive: CandidateRecord[];
  evaluationsUsed: number;
  iterationsCompleted: number;
  totalCostUsd: number;
  durationMs: number;
  stopReason:
    | "max_iterations"
    | "max_evaluations"
    | "max_budget"
    | "converged";
}
