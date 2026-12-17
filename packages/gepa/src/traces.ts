/**
 * Execution trace adapters and budget-aware reflection formatters.
 *
 * Converts Umwelten coding-session records, normalized session transcripts,
 * `runPiTurn()` results, and `spec-verify` verdicts into a uniform `ExecutionTrace`
 * for trace-grounded GEPA reflection.
 */

import type {
  CodingSessionEvent,
  CodingSessionRecord,
} from "@umwelten/evaluation";
import type { PiTurnResult } from "@umwelten/pi";
import type { NormalizedMessage } from "@umwelten/sessions";
import type {
  ExecutionTrace,
  SpecVerifyVerdict,
  TraceFailure,
  TraceMetrics,
  TraceStep,
} from "./types.js";

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 40) return text.slice(0, maxChars);
  const head = Math.floor(maxChars * 0.6);
  const tail = maxChars - head - 28;
  return `${text.slice(0, head)}\n...[truncated ${text.length - head - Math.max(0, tail)} chars]...\n${tail > 0 ? text.slice(-tail) : ""}`;
}

/**
 * Convert a `CodingSessionRecord` (plus optional streaming events and
 * `spec-verify` verdicts) into a structured `ExecutionTrace`.
 */
export function traceFromCodingRecord(
  record: CodingSessionRecord,
  options?: {
    events?: CodingSessionEvent[];
    verdicts?: SpecVerifyVerdict[];
    maxDiffChars?: number;
  },
): ExecutionTrace {
  const steps: TraceStep[] = [];
  const failures: TraceFailure[] = [];

  if (options?.events?.length) {
    for (const ev of options.events) {
      const ts = new Date(ev.timestamp).toISOString();
      if (ev.type === "assistant_turn") {
        if (ev.thinking.trim()) {
          steps.push({
            kind: "thinking",
            title: `Turn ${ev.turn} thinking`,
            content: ev.thinking,
            timestamp: ts,
          });
        }
        if (ev.text.trim()) {
          steps.push({
            kind: "assistant",
            title: `Turn ${ev.turn} assistant`,
            content: ev.text,
            timestamp: ts,
          });
        }
      } else if (ev.type === "tool_end") {
        steps.push({
          kind: "tool",
          title: ev.name,
          toolName: ev.name,
          content: ev.outputPreview,
          isError: ev.isError,
          timestamp: ts,
        });
        if (ev.isError) {
          failures.push({
            id: `tool:${ev.callId}`,
            kind: "tool_error",
            message: `Tool "${ev.name}" returned an error`,
            evidence: ev.outputPreview,
          });
        }
      } else if (ev.type === "followup_user") {
        steps.push({
          kind: "user",
          content: ev.message,
          timestamp: ts,
        });
      }
    }
  } else if (record.finalAssistantText.trim()) {
    steps.push({
      kind: "assistant",
      title: "Final assistant response",
      content: record.finalAssistantText,
    });
  }

  if (record.cheatedProtectedFiles) {
    failures.push({
      id: "protected-tamper",
      kind: "invariant",
      message: "Agent modified protected files (score forced to 0).",
      diagnosis: "s_bug",
      evidence: record.details,
    });
  }

  if (record.error) {
    failures.push({
      id: "session-error",
      kind: "other",
      message: record.error,
    });
  }

  if (
    !record.passed ||
    record.hiddenTests.failed > 0 ||
    record.visibleTests.failed > 0
  ) {
    failures.push({
      id: `tests:${record.taskId}`,
      kind: "test",
      message: `${record.details} (visible ${record.visibleTests.passed}/${record.visibleTests.total}, hidden ${record.hiddenTests.passed}/${record.hiddenTests.total})`,
      diagnosis: "s_bug",
      evidence: record.gradingOutput || undefined,
    });
  }

  if (options?.verdicts?.length) {
    const verdictTrace = traceFromSpecVerdicts(options.verdicts);
    steps.push(...verdictTrace.steps);
    failures.push(...verdictTrace.failures);
  }

  const maxDiff = options?.maxDiffChars ?? 4000;
  const diffExcerpt = record.gitDiff
    ? truncateText(record.gitDiff, maxDiff)
    : undefined;

  return {
    source: "coding-session",
    summary: `${record.taskId} [${record.provider}/${record.model}] ${record.passed ? "PASS" : "FAIL"} score=${record.score}/${record.maxScore} turns=${record.turns} toolErrors=${record.toolErrors}`,
    steps,
    failures,
    metrics: {
      score: record.score,
      maxScore: record.maxScore,
      turns: record.turns,
      toolCalls: record.toolCallsTotal,
      toolErrors: record.toolErrors,
      costUsd: record.costUsd,
      durationMs: record.durationMs,
      tokensTotal: record.tokenUsage.total,
      visiblePassed: record.visibleTests.passed,
      visibleTotal: record.visibleTests.total,
      hiddenPassed: record.hiddenTests.passed,
      hiddenTotal: record.hiddenTests.total,
    },
    diffStat: record.gitDiffStat || undefined,
    diffExcerpt,
    rawTranscriptPath: record.transcriptPath,
  };
}

/**
 * Convert `@umwelten/sessions` `NormalizedMessage[]` into an `ExecutionTrace`.
 */
export function traceFromNormalizedMessages(
  messages: NormalizedMessage[],
  options?: {
    summary?: string;
    failures?: TraceFailure[];
    metrics?: TraceMetrics;
  },
): ExecutionTrace {
  const steps: TraceStep[] = [];
  const failures: TraceFailure[] = [...(options?.failures ?? [])];
  let toolCalls = 0;
  let toolErrors = 0;

  for (const msg of messages) {
    if (msg.role === "tool") {
      toolCalls += 1;
      const isErr = Boolean(msg.tool?.isError);
      if (isErr) {
        toolErrors += 1;
        failures.push({
          id: `tool:${msg.id}`,
          kind: "tool_error",
          message: `Tool "${msg.tool?.name ?? "unknown"}" failed`,
          evidence: msg.content,
        });
      }
      steps.push({
        kind: "tool",
        title: msg.tool?.name ?? "tool",
        toolName: msg.tool?.name,
        toolArgs: msg.tool?.input,
        content: msg.content,
        isError: isErr,
        timestamp: msg.timestamp,
      });
    } else if (msg.role === "user" || msg.role === "assistant") {
      steps.push({
        kind: msg.role,
        content: msg.content,
        timestamp: msg.timestamp,
      });
    } else {
      steps.push({
        kind: "note",
        title: msg.role,
        content: msg.content,
        timestamp: msg.timestamp,
      });
    }
  }

  return {
    source: "sessions",
    summary:
      options?.summary ??
      `Session trace (${messages.length} messages, ${toolCalls} tools, ${toolErrors} errors)`,
    steps,
    failures,
    metrics: {
      toolCalls,
      toolErrors,
      ...options?.metrics,
    },
  };
}

/**
 * Convert a `@umwelten/pi` `PiTurnResult` into an `ExecutionTrace`.
 */
export function traceFromPiTurn(
  turn: PiTurnResult,
  options?: {
    prompt?: string;
    expected?: string;
    failures?: TraceFailure[];
    summary?: string;
  },
): ExecutionTrace {
  const steps: TraceStep[] = [];
  const failures: TraceFailure[] = [...(options?.failures ?? [])];

  if (options?.prompt) {
    steps.push({
      kind: "user",
      content: options.prompt,
    });
  }

  if (turn.reasoning?.trim()) {
    steps.push({
      kind: "thinking",
      content: turn.reasoning,
    });
  }

  let toolErrors = 0;
  for (const tc of turn.toolCalls) {
    if (tc.isError) {
      toolErrors += 1;
      failures.push({
        id: `tool:${tc.toolCallId}`,
        kind: "tool_error",
        message: `Tool "${tc.toolName}" failed`,
        evidence:
          typeof tc.output === "string" ? tc.output : JSON.stringify(tc.output),
      });
    }
    steps.push({
      kind: "tool",
      title: tc.toolName,
      toolName: tc.toolName,
      toolArgs:
        tc.input && typeof tc.input === "object" && !Array.isArray(tc.input)
          ? (tc.input as Record<string, unknown>)
          : undefined,
      content:
        typeof tc.output === "string" ? tc.output : JSON.stringify(tc.output),
      isError: tc.isError,
    });
  }

  if (turn.content.trim()) {
    steps.push({
      kind: "assistant",
      content: turn.content,
    });
  }

  if (options?.expected && failures.length === 0) {
    steps.push({
      kind: "note",
      title: "Expected",
      content: options.expected,
    });
  }

  return {
    source: "pi-turn",
    summary:
      options?.summary ??
      `Pi turn: ${turn.toolCalls.length} tool calls, ${toolErrors} errors, cost=$${turn.costUsd.toFixed(4)}`,
    steps,
    failures,
    metrics: {
      turns: 1,
      toolCalls: turn.toolCalls.length,
      toolErrors,
      costUsd: turn.costUsd,
      durationMs: turn.durationMs,
      tokensTotal: turn.usage.total,
    },
  };
}

/**
 * Convert `spec-verify` verdicts (`verdicts.jsonl` rows) into an `ExecutionTrace`.
 */
export function traceFromSpecVerdicts(
  verdicts: SpecVerifyVerdict[],
  options?: { summary?: string },
): ExecutionTrace {
  const steps: TraceStep[] = [];
  const failures: TraceFailure[] = [];
  let passed = 0;
  let failed = 0;

  for (const v of verdicts) {
    if (v.verdict === "pass" || v.verdict === "waived") {
      passed += 1;
    } else {
      failed += 1;
      failures.push({
        id: `${v.pack}#${v.id}`,
        kind: v.kind,
        message: `${v.verdict.toUpperCase()} [${v.kind}] ${v.pack}#${v.id}${v.proposal ? ` — ${v.proposal}` : ""}`,
        diagnosis: v.diagnosis ?? null,
        evidence: v.evidence,
      });
    }
    steps.push({
      kind: "verification",
      title: `${v.verdict.toUpperCase()} ${v.pack}#${v.id}`,
      content: [v.evidence, v.proposal].filter(Boolean).join("\n"),
      isError: v.verdict === "fail" || v.verdict === "inconclusive",
    });
  }

  return {
    source: "spec-verify",
    summary:
      options?.summary ??
      `spec-verify: ${passed} passed, ${failed} failed/inconclusive (${verdicts.length} total)`,
    steps,
    failures,
  };
}

/**
 * Merge multiple sub-stage `ExecutionTrace`s (for example: Distill -> Spec-Verify -> Rebuild)
 * into a single trace while preserving all failures, artifacts, and cumulative metrics.
 */
export function mergeExecutionTraces(
  parts: Array<{ label: string; trace: ExecutionTrace }>,
  options?: { source?: ExecutionTrace["source"]; summary?: string },
): ExecutionTrace {
  const steps: TraceStep[] = [];
  const failures: TraceFailure[] = [];
  const artifacts: Record<string, string> = {};
  const diffStats: string[] = [];
  const diffExcerpts: string[] = [];
  let costUsd = 0;
  let durationMs = 0;
  let turns = 0;
  let toolCalls = 0;
  let toolErrors = 0;
  let tokensTotal = 0;
  let hasCost = false;
  let hasDuration = false;

  for (const { label, trace } of parts) {
    steps.push({
      kind: "note",
      title: `Stage: ${label}`,
      content: trace.summary,
    });
    for (const step of trace.steps) {
      steps.push({
        ...step,
        title: step.title ? `[${label}] ${step.title}` : `[${label}] ${step.kind}`,
      });
    }
    for (const f of trace.failures) {
      failures.push({
        ...f,
        id: `${label}:${f.id}`,
      });
    }
    if (trace.diffStat) diffStats.push(`[${label}]\n${trace.diffStat}`);
    if (trace.diffExcerpt) diffExcerpts.push(`[${label}]\n${trace.diffExcerpt}`);
    if (trace.artifacts) {
      for (const [k, v] of Object.entries(trace.artifacts)) {
        artifacts[`${label}.${k}`] = v;
      }
    }
    if (trace.metrics) {
      if (trace.metrics.costUsd !== undefined) {
        costUsd += trace.metrics.costUsd;
        hasCost = true;
      }
      if (trace.metrics.durationMs !== undefined) {
        durationMs += trace.metrics.durationMs;
        hasDuration = true;
      }
      turns += trace.metrics.turns ?? 0;
      toolCalls += trace.metrics.toolCalls ?? 0;
      toolErrors += trace.metrics.toolErrors ?? 0;
      tokensTotal += trace.metrics.tokensTotal ?? 0;
    }
  }

  return {
    source: options?.source ?? "roundtrip",
    summary:
      options?.summary ??
      parts.map((p) => `${p.label}: ${p.trace.summary}`).join(" | "),
    steps,
    failures,
    metrics: {
      ...(hasCost ? { costUsd } : {}),
      ...(hasDuration ? { durationMs } : {}),
      ...(turns > 0 ? { turns } : {}),
      ...(toolCalls > 0 ? { toolCalls } : {}),
      ...(toolErrors > 0 ? { toolErrors } : {}),
      ...(tokensTotal > 0 ? { tokensTotal } : {}),
    },
    ...(diffStats.length > 0 ? { diffStat: diffStats.join("\n") } : {}),
    ...(diffExcerpts.length > 0
      ? { diffExcerpt: diffExcerpts.join("\n\n") }
      : {}),
    ...(Object.keys(artifacts).length > 0 ? { artifacts } : {}),
  };
}

/**
 * Format an `ExecutionTrace` for the reflection LLM within a strict character budget.
 * Prioritizes failures, diagnoses, and diffs before general execution steps so the
 * reflector always sees why a rollout failed.
 */
export function formatTraceForReflection(
  trace: ExecutionTrace,
  options?: { maxChars?: number },
): string {
  const maxChars = Math.max(400, options?.maxChars ?? 8000);
  const sections: string[] = [];

  sections.push(`SUMMARY: ${trace.summary}`);

  if (trace.metrics) {
    const metricEntries = Object.entries(trace.metrics)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${v}`);
    if (metricEntries.length > 0) {
      sections.push(`METRICS: ${metricEntries.join(" ")}`);
    }
  }

  if (trace.failures.length > 0) {
    const failureLines = trace.failures.map((f, idx) => {
      const tag = [f.kind, f.propertyKind, f.diagnosis].filter(Boolean).join(" / ");
      const parts = [`${idx + 1}. [${tag}] ${f.id}: ${f.message}`];
      if (f.expected !== undefined || f.actual !== undefined) {
        parts.push(`   expected: ${f.expected ?? "?"} | actual: ${f.actual ?? "?"}`);
      }
      if (f.counterexample !== undefined) {
        parts.push(
          `   counterexample: ${f.counterexample}${f.seed !== undefined ? ` (seed=${f.seed})` : ""}`,
        );
      }
      if (f.evidence) {
        parts.push(`   evidence: ${truncateText(f.evidence.trim(), 900)}`);
      }
      return parts.join("\n");
    });
    sections.push(`FAILURES (${trace.failures.length}):\n${failureLines.join("\n")}`);
  } else {
    sections.push("FAILURES: none");
  }

  if (trace.diffStat) {
    sections.push(`DIFF STAT:\n${truncateText(trace.diffStat.trim(), 800)}`);
  }

  if (trace.artifacts && Object.keys(trace.artifacts).length > 0) {
    const artLines = Object.entries(trace.artifacts).map(
      ([k, v]) => `- ${k}:\n${truncateText(v, 1000)}`,
    );
    sections.push(`ARTIFACTS:\n${artLines.join("\n")}`);
  }

  const head = sections.join("\n\n");
  if (head.length >= maxChars) {
    return head.slice(0, maxChars);
  }

  let remaining = maxChars - head.length - 4;
  const tailSections: string[] = [];

  if (trace.diffExcerpt && remaining > 250) {
    const budget = Math.min(1800, Math.floor(remaining * 0.4));
    const block = `DIFF EXCERPT:\n${truncateText(trace.diffExcerpt.trim(), budget)}`;
    tailSections.push(block);
    remaining -= block.length + 2;
  }

  if (trace.steps.length > 0 && remaining > 200) {
    // Prioritize error steps first, then trailing steps in chronological order.
    const indexed = trace.steps.map((step, i) => ({ step, i }));
    const errorIndices = new Set(
      indexed.filter((x) => x.step.isError).map((x) => x.i),
    );
    const chosen: Array<{ step: TraceStep; i: number }> = [];
    for (const item of indexed) {
      if (errorIndices.has(item.i)) chosen.push(item);
    }
    const recentTail = indexed.slice(-8);
    for (const item of recentTail) {
      if (!errorIndices.has(item.i)) chosen.push(item);
    }
    chosen.sort((a, b) => a.i - b.i);

    const stepLines: string[] = [];
    let used = 0;
    for (const { step, i } of chosen) {
      const label = step.title ? `${step.kind}:${step.title}` : step.kind;
      const errTag = step.isError ? " [ERROR]" : "";
      const line = `[#${i + 1} ${label}${errTag}] ${truncateText(step.content.trim(), 500)}`;
      if (used + line.length + 1 > remaining - 20) break;
      stepLines.push(line);
      used += line.length + 1;
    }
    if (stepLines.length > 0) {
      tailSections.push(`KEY STEPS:\n${stepLines.join("\n")}`);
    }
  }

  return tailSections.length > 0 ? `${head}\n\n${tailSections.join("\n\n")}` : head;
}
