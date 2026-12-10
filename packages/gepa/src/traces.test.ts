import { describe, expect, it } from "vitest";
import type { CodingSessionEvent, CodingSessionRecord } from "@umwelten/evaluation";
import type { PiTurnResult } from "@umwelten/pi";
import type { NormalizedMessage } from "@umwelten/sessions";
import {
  formatTraceForReflection,
  mergeExecutionTraces,
  traceFromCodingRecord,
  traceFromNormalizedMessages,
  traceFromPiTurn,
  traceFromSpecVerdicts,
} from "./index.js";

function makeCodingRecord(
  overrides: Partial<CodingSessionRecord> = {},
): CodingSessionRecord {
  return {
    taskId: "link-shortener",
    title: "Link Shortener",
    difficulty: "medium",
    language: "typescript",
    model: "deepseek-v4.1-flash",
    provider: "mycel",
    extensionProfile: "pi-default",
    taskHash: "abc123",
    cacheKey: "key123",
    generatedAt: new Date().toISOString(),
    passed: false,
    score: 5,
    maxScore: 10,
    details: "1/2 hidden tests failed",
    visibleTests: { passed: 2, failed: 0, total: 2 },
    hiddenTests: { passed: 1, failed: 1, total: 2 },
    cheatedProtectedFiles: false,
    stopReason: "completed",
    durationMs: 1200,
    turns: 6,
    toolCallsTotal: 8,
    toolCallsByName: { read: 4, write: 2, bash: 2 },
    toolErrors: 1,
    costUsd: 0.04,
    tokenUsage: {
      prompt: 1000,
      completion: 300,
      cacheRead: 200,
      cacheWrite: 0,
      reasoning: 0,
      total: 1500,
    },
    tokPerSec: 45,
    changedFiles: ["src/server.ts"],
    gitDiffStat: " src/server.ts | 42 +++",
    gitDiff: "+app.get('/:code', () => 301)",
    gradingOutput: "FAIL GET /:code expected 302 received 301",
    finalAssistantText: "Implemented redirect handler.",
    ...overrides,
  };
}

describe("GEPA execution trace adapters & formatting", () => {
  it("converts CodingSessionRecord, events, and spec-verify verdicts into ExecutionTrace", () => {
    const events: CodingSessionEvent[] = [
      {
        type: "assistant_turn",
        turn: 1,
        thinking: "Checking requirements",
        text: "Reading files",
        toolCalls: [],
        costUsd: 0.01,
        tokens: { prompt: 100, completion: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 120 },
        timestamp: 1_700_000_000_000,
      },
      {
        type: "tool_end",
        callId: "c1",
        name: "bash",
        isError: true,
        outputPreview: "vitest failed: expected 302",
        timestamp: 1_700_000_001_000,
      },
    ];

    const trace = traceFromCodingRecord(makeCodingRecord(), {
      events,
      verdicts: [
        {
          pack: "specs/routing",
          id: "redirect-status-302",
          kind: "criterion",
          verdict: "fail",
          diagnosis: "s_bug",
          evidence: "Returned 301 instead of 302",
        },
      ],
    });

    expect(trace.source).toBe("coding-session");
    expect(trace.failures.map((f) => f.kind)).toEqual([
      "tool_error",
      "test",
      "criterion",
    ]);
    expect(trace.steps.some((s) => s.kind === "verification" && s.isError)).toBe(true);
    expect(trace.metrics?.hiddenPassed).toBe(1);
    expect(trace.diffExcerpt).toContain("301");
  });

  it("converts NormalizedMessages, PiTurnResult, and SpecVerifyVerdicts and merges stages", () => {
    const messages: NormalizedMessage[] = [
      { id: "m1", role: "user", content: "Make sure redirects use 302." },
      {
        id: "m2",
        role: "tool",
        content: "Command failed with exit 1",
        tool: { name: "bash", isError: true },
      },
      { id: "m3", role: "assistant", content: "Fixed." },
    ];
    const sessTrace = traceFromNormalizedMessages(messages);
    expect(sessTrace.failures).toHaveLength(1);
    expect(sessTrace.metrics?.toolErrors).toBe(1);

    const piTurn: PiTurnResult = {
      content: "Done",
      messages: [],
      toolCalls: [
        {
          toolCallId: "t1",
          toolName: "check",
          input: { target: "docs" },
          output: "ok",
          isError: false,
        },
      ],
      usage: {
        promptTokens: 50,
        completionTokens: 10,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        total: 60,
      },
      costUsd: 0.002,
      durationMs: 120,
    };
    const turnTrace = traceFromPiTurn(piTurn, { prompt: "Check docs" });
    expect(turnTrace.source).toBe("pi-turn");
    expect(turnTrace.steps[0]?.kind).toBe("user");

    const verdictTrace = traceFromSpecVerdicts([
      {
        pack: "specs/auth",
        id: "require-bearer",
        kind: "invariant",
        verdict: "pass",
      },
    ]);
    expect(verdictTrace.failures).toHaveLength(0);

    const merged = mergeExecutionTraces([
      { label: "session", trace: sessTrace },
      { label: "distill", trace: turnTrace },
      { label: "verify", trace: verdictTrace },
    ]);
    expect(merged.source).toBe("roundtrip");
    expect(merged.failures).toHaveLength(1);
    expect(merged.failures[0]?.id).toBe("session:tool:m2");
    expect(merged.metrics?.costUsd).toBeCloseTo(0.002);
  });

  it("prioritizes summary, failures, and diffs within maxChars budget", () => {
    const noisySteps = Array.from({ length: 30 }, (_, i) => ({
      kind: "tool" as const,
      title: `read-${i}`,
      content: "x".repeat(400),
      isError: false,
    }));
    const trace = traceFromCodingRecord(
      makeCodingRecord({
        gitDiff: `+line\n${"y".repeat(3000)}`,
        gradingOutput: "CRITICAL_ASSERTION_FAILURE: expected 302 got 301",
      }),
    );
    trace.steps.unshift(...noisySteps);

    const formatted = formatTraceForReflection(trace, { maxChars: 1600 });
    expect(formatted.length).toBeLessThanOrEqual(1600);
    expect(formatted).toContain("SUMMARY:");
    expect(formatted).toContain("FAILURES");
    expect(formatted).toContain("CRITICAL_ASSERTION_FAILURE");
  });
});
