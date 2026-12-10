/**
 * Trace-grounded LLM reflection and Pareto crossover merge backed by `@umwelten/pi`.
 */

import { runPiStructuredObject, type ModelSpec } from "@umwelten/pi";
import { z } from "zod";
import { formatTraceForReflection } from "./traces.js";
import type {
  MergerFn,
  MergerInput,
  MergerOutput,
  ReflectorFn,
  ReflectorInput,
  ReflectorOutput,
} from "./types.js";

const ReflectionSchema = z.object({
  diagnosis: z
    .string()
    .describe(
      "Root-cause analysis of what failed or succeeded across the execution traces.",
    ),
  rationale: z
    .string()
    .describe(
      "Why the proposed edit fixes the root cause without overfitting to specific test cases.",
    ),
  updatedText: z
    .string()
    .describe(
      "The complete updated text for the target component (not a diff).",
    ),
});

const MergeSchema = z.object({
  rationale: z
    .string()
    .describe(
      "How strengths from both Pareto parents were combined cleanly without contradiction.",
    ),
  mergedText: z
    .string()
    .describe("The complete merged component text (not a diff)."),
});

export interface PiReflectorOptions {
  model: ModelSpec;
  systemPrompt?: string;
  maxTraceChars?: number;
  maxTotalTraceChars?: number;
  preserveConstraints?: string[];
  temperature?: number;
}

const DEFAULT_REFLECTOR_SYSTEM_PROMPT = [
  "You are a GEPA (Genetic-Pareto) reflective prompt and skill optimizer.",
  "You are given the current text of a single named component (such as a skill document, system instruction, or extraction prompt) together with concrete execution traces from running an agent on real tasks.",
  "Your job:",
  "1. Diagnose *why* failures happened by reading the failures, test diffs, spec-verify verdicts, and tool errors in the traces.",
  "2. Propose a generalizable improvement to the component text that prevents the observed failure class.",
  "3. NEVER hardcode task-specific fixtures, sample URLs, magic constants, or test-case answers. Write general principles, clear checks, and unambiguous protocols.",
  "4. Return the complete updated component text in `updatedText`.",
].join("\n");

/**
 * Create a trace-grounded `ReflectorFn` powered by `runPiStructuredObject()`.
 */
export function createPiReflector<TInput = unknown>(
  options: PiReflectorOptions,
): ReflectorFn<TInput> {
  const perTraceBudget = options.maxTraceChars ?? 6000;
  const totalBudget = options.maxTotalTraceChars ?? 24_000;

  return async (input: ReflectorInput<TInput>): Promise<ReflectorOutput> => {
    const dynamicPerTrace = Math.max(
      800,
      Math.min(
        perTraceBudget,
        Math.floor(totalBudget / Math.max(1, input.examples.length)),
      ),
    );

    const formattedExamples = input.examples
      .map((ex, idx) => {
        const header = `### Example ${idx + 1}: task="${ex.task.label ?? ex.task.id}" (score=${ex.score.toFixed(4)})`;
        const subscores = ex.subscores
          ? `Subscores: ${Object.entries(ex.subscores)
              .map(([k, v]) => `${k}=${v.toFixed(3)}`)
              .join(", ")}`
          : "";
        const traceText = formatTraceForReflection(ex.trace, {
          maxChars: dynamicPerTrace,
        });
        return [header, subscores, traceText].filter(Boolean).join("\n");
      })
      .join("\n\n---\n\n");

    const constraintsBlock = options.preserveConstraints?.length
      ? [
          "Non-negotiable constraints to preserve in `updatedText`:",
          ...options.preserveConstraints.map((c) => `- ${c}`),
        ].join("\n")
      : "";

    const otherComponents = Object.entries(input.fullCandidate)
      .filter(([k]) => k !== input.componentKey)
      .map(
        ([k, v]) =>
          `- \`${k}\` (${v.length} chars): ${v.slice(0, 240).replace(/\s+/g, " ")}${v.length > 240 ? "..." : ""}`,
      );

    const promptParts = [
      `Iteration: ${input.iteration}`,
      `Target component key: \`${input.componentKey}\``,
      constraintsBlock,
      otherComponents.length > 0
        ? `Sibling components (read-only context):\n${otherComponents.join("\n")}`
        : "",
      `Current \`${input.componentKey}\` text:\n\`\`\`\n${input.currentText}\n\`\`\``,
      `Execution traces from minibatch:\n${formattedExamples}`,
      `Produce a generalized, complete replacement for \`${input.componentKey}\` that improves performance on failing traces without regressing passing ones.`,
    ].filter(Boolean);

    const { object, turn } = await runPiStructuredObject({
      model: options.model,
      schema: ReflectionSchema,
      systemPrompt: options.systemPrompt ?? DEFAULT_REFLECTOR_SYSTEM_PROMPT,
      prompt: promptParts.join("\n\n"),
      temperature: options.temperature ?? 0.3,
    });

    return {
      updatedText: object.updatedText.trim() || input.currentText,
      diagnosis: object.diagnosis.trim(),
      rationale: object.rationale.trim(),
      costUsd: turn.costUsd,
    };
  };
}

export interface PiMergerOptions {
  model: ModelSpec;
  systemPrompt?: string;
  maxTraceChars?: number;
  temperature?: number;
}

const DEFAULT_MERGER_SYSTEM_PROMPT = [
  "You are performing Genetic-Pareto (GEPA) crossover between two prompt/skill candidates.",
  "Parent A and Parent B each lead the Pareto frontier on different tasks.",
  "Synthesize a single clean, coherent `mergedText` that preserves the winning mechanisms from both parents without contradicting either or bloating into duplicated sections.",
].join("\n");

/**
 * Create a trace-aware `MergerFn` powered by `runPiStructuredObject()`.
 */
export function createPiMerger(options: PiMergerOptions): MergerFn {
  const maxTraceChars = options.maxTraceChars ?? 2500;

  return async (input: MergerInput): Promise<MergerOutput> => {
    const summarizeWins = (
      label: string,
      rec: MergerInput["parentA"],
      wonIds: string[],
    ): string => {
      const snippets = wonIds.slice(0, 3).map((id) => {
        const trace = rec.valTraces[id];
        const score = rec.valScores[id] ?? 0;
        const formatted = trace
          ? formatTraceForReflection(trace, { maxChars: maxTraceChars })
          : "(no trace recorded)";
        return `Task \`${id}\` (score=${score.toFixed(4)}):\n${formatted}`;
      });
      return `${label} (\`${rec.id}\`, valMean=${rec.valMean.toFixed(4)}) wins on [${wonIds.join(", ")}]:\n${snippets.join("\n\n")}`;
    };

    const promptParts = [
      `Target component key: \`${input.componentKey}\``,
      input.commonAncestorText
        ? `Common ancestor text:\n\`\`\`\n${input.commonAncestorText}\n\`\`\``
        : "",
      `Parent A (\`${input.parentA.id}\`) text:\n\`\`\`\n${input.parentA.candidate[input.componentKey] ?? ""}\n\`\`\``,
      summarizeWins("Parent A", input.parentA, input.taskIdsWonByA),
      `Parent B (\`${input.parentB.id}\`) text:\n\`\`\`\n${input.parentB.candidate[input.componentKey] ?? ""}\n\`\`\``,
      summarizeWins("Parent B", input.parentB, input.taskIdsWonByB),
      `Synthesize \`mergedText\` combining Parent A and Parent B's complementary strengths cleanly.`,
    ].filter(Boolean);

    const { object, turn } = await runPiStructuredObject({
      model: options.model,
      schema: MergeSchema,
      systemPrompt: options.systemPrompt ?? DEFAULT_MERGER_SYSTEM_PROMPT,
      prompt: promptParts.join("\n\n"),
      temperature: options.temperature ?? 0.2,
    });

    return {
      mergedText:
        object.mergedText.trim() ||
        input.parentA.candidate[input.componentKey] ||
        "",
      rationale: object.rationale.trim(),
      costUsd: turn.costUsd,
    };
  };
}
