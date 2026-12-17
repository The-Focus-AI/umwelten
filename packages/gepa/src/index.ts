/**
 * `@umwelten/gepa` — Trace-native Genetic-Pareto (GEPA) prompt/skill optimizer
 * and round-trip spec-distillation / cold-rebuild benchmark harness.
 */

export type {
  Candidate,
  CandidateRecord,
  EvalContext,
  EvalOutcome,
  ExecutionTrace,
  GepaEvaluator,
  GepaEvent,
  GepaOptions,
  GepaResult,
  GepaTask,
  MergerFn,
  MergerInput,
  MergerOutput,
  ReflectionExample,
  ReflectorFn,
  ReflectorInput,
  ReflectorOutput,
  SpecVerifyVerdict,
  TraceFailure,
  TraceMetrics,
  TraceStep,
} from "./types.js";

export {
  formatTraceForReflection,
  mergeExecutionTraces,
  traceFromCodingRecord,
  traceFromNormalizedMessages,
  traceFromPiTurn,
  traceFromSpecVerdicts,
} from "./traces.js";

export {
  computeParetoFrontier,
  createSeededRng,
  dominates,
  selectMergePair,
  selectParentFromFrontier,
  type MergePairSelection,
  type ParetoFrontierSummary,
} from "./pareto.js";

export {
  createPiMerger,
  createPiReflector,
  type PiMergerOptions,
  type PiReflectorOptions,
} from "./reflector.js";

export { optimizeWithGepa } from "./optimizer.js";

export {
  createRoundTripEvaluator,
  diagnoseRoundTripFailures,
  exportThreadCheckpoint,
  parseHiddenFailuresFromOutput,
  type BuilderOutcomeSummary,
  type DistillRunResult,
  type ExportThreadCheckpointOptions,
  type ExportThreadCheckpointResult,
  type ParsedHiddenFailure,
  type RebuildRunResult,
  type RoundTripCheckpoint,
  type RoundTripDiagnosis,
  type RoundTripEvaluatorOptions,
} from "./roundtrip.js";
