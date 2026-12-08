import {
  runPiClassify,
  type ClassifierAnswer,
  type ClassifierQuestion,
  type ModelSpec,
} from "@umwelten/pi";
import type { JsonObject, MutableModels } from "@earendil-works/pi-ai";
import { PROBABILITY_TOLERANCE, validateRequest } from "./schema.js";
import type {
  JudgmentAnswer,
  JudgmentBackend,
  JudgmentQuestion,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentResult,
} from "./types.js";
import { JudgmentError } from "./types.js";

export interface PiClassifyBackendOptions {
  temperature?: number;
  sessionId?: string;
  fetch?: typeof fetch;
  models?: MutableModels;
}

function toClassifierState(
  state: JudgmentRequest["state"],
): JsonObject {
  if (typeof state === "string") return { state };
  if (Array.isArray(state)) return { items: state as JsonObject[string] };
  return state as JsonObject;
}

function toClassifierQuestions(
  questions: JudgmentQuestions,
): Record<string, ClassifierQuestion> {
  return Object.fromEntries(
    Object.entries(questions).map(([id, question]): [string, ClassifierQuestion] => {
      if (question.kind === "binary") {
        return [
          id,
          {
            type: "bool",
            instructions: question.instructions,
            criteria: question.criteria ?? { true: "True", false: "False" },
          },
        ];
      }
      if (question.kind === "choice") {
        return [
          id,
          {
            type: "choice",
            instructions: question.instructions,
            criteria: { ...question.options },
          },
        ];
      }
      return [
        id,
        {
          type: "score",
          instructions: question.instructions,
          criteria: [...question.levels],
        },
      ];
    }),
  );
}

function normalizeChoiceProbabilities(
  rawProbs: Record<string, number>,
  optionKeys: string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of optionKeys) {
    const val = rawProbs[key];
    if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > 1) {
      throw new Error(`Invalid probability for option "${key}": ${String(val)}`);
    }
    out[key] = val;
  }
  const sum = optionKeys.reduce((acc, k) => acc + out[k]!, 0);
  const diff = 1 - sum;
  if (
    Math.abs(diff) > PROBABILITY_TOLERANCE &&
    Math.abs(diff) <= optionKeys.length * 5e-4 &&
    optionKeys.length > 0
  ) {
    const topKey = optionKeys.reduce((a, b) => (out[a]! >= out[b]! ? a : b));
    out[topKey] = Number((out[topKey]! + diff).toFixed(6));
  }
  const normalizedSum = optionKeys.reduce((acc, k) => acc + out[k]!, 0);
  if (Math.abs(normalizedSum - 1) > PROBABILITY_TOLERANCE) {
    throw new Error(`Choice probabilities sum to ${normalizedSum}, expected 1`);
  }
  return out;
}

function toJudgmentAnswer(
  id: string,
  question: JudgmentQuestion,
  answer: ClassifierAnswer | undefined,
): JudgmentAnswer {
  if (!answer) {
    throw new Error(`Classifier did not return an answer for "${id}"`);
  }
  if (question.kind === "binary") {
    if (answer.type !== "bool") {
      throw new Error(`Expected bool answer for "${id}", got "${answer.type}"`);
    }
    return { kind: "binary", probabilityTrue: answer.probability };
  }
  if (question.kind === "choice") {
    if (answer.type !== "choice") {
      throw new Error(`Expected choice answer for "${id}", got "${answer.type}"`);
    }
    const keys = Object.keys(question.options);
    if (!keys.includes(answer.choice)) {
      throw new Error(`Unknown choice "${answer.choice}" for "${id}"`);
    }
    const probabilities = normalizeChoiceProbabilities(answer.probabilities, keys);
    const maxProb = Math.max(...Object.values(probabilities));
    if (probabilities[answer.choice]! < maxProb) {
      throw new Error(`Chosen option "${answer.choice}" is not a maximum-probability option`);
    }
    return {
      kind: "choice",
      selected: answer.choice,
      probabilities,
    };
  }
  if (answer.type !== "score") {
    throw new Error(`Expected score answer for "${id}", got "${answer.type}"`);
  }
  const maxIndex = question.levels.length - 1;
  const clamped = Math.min(maxIndex, Math.max(0, answer.score));
  const lo = Math.floor(clamped);
  const hi = Math.ceil(clamped);
  const probabilities = question.levels.map(() => 0);
  if (lo === hi) {
    probabilities[lo] = 1;
  } else {
    const hiWeight = clamped - lo;
    probabilities[lo] = Number((1 - hiWeight).toFixed(6));
    probabilities[hi] = Number((1 - probabilities[lo]!).toFixed(6));
  }
  return {
    kind: "ordinal",
    probabilities,
    expectedIndex: clamped,
  };
}

/**
 * Native `@earendil-works/pi-ai` `models.classify()` backend implementing
 * `JudgmentBackend` across built-in System One, OpenAI Decisions, llama.cpp,
 * and local Ollama classifier providers.
 */
export function createPiClassifyBackend(
  model: ModelSpec,
  options: PiClassifyBackendOptions = {},
): JudgmentBackend {
  return {
    identity: JSON.stringify({
      adapter: "pi-classify-v1",
      provider: model.provider,
      model: model.name,
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    }),
    async judge<const Q extends JudgmentQuestions>(
      request: JudgmentRequest<Q>,
      callOptions?: { signal?: AbortSignal },
    ): Promise<JudgmentResult<Q>> {
      validateRequest(request);
      callOptions?.signal?.throwIfAborted();
      const startedAt = new Date().toISOString();
      const start = performance.now();

      const result = await runPiClassify({
        model,
        context: {
          state: toClassifierState(request.state),
          questions: toClassifierQuestions(request.questions),
        },
        temperature: options.temperature,
        sessionId: options.sessionId,
        signal: callOptions?.signal,
        fetch: options.fetch,
        models: options.models,
      });

      if (result.stopReason !== "stop") {
        const message = result.errorMessage || `Classify stopped with ${result.stopReason}`;
        const httpMatch = /\b([45]\d\d)\b/.exec(message);
        if (httpMatch) {
          throw new JudgmentError("http", {
            status: Number(httpMatch[1]),
            raw: message,
          });
        }
        throw new JudgmentError("invalid-response", { raw: message });
      }

      let answers: JudgmentResult<Q>["answers"];
      try {
        answers = Object.fromEntries(
          Object.entries(request.questions).map(([id, question]) => [
            id,
            toJudgmentAnswer(id, question, result.answers[id]),
          ]),
        ) as JudgmentResult<Q>["answers"];
      } catch (cause) {
        throw new JudgmentError("invalid-response", { raw: result }, { cause });
      }

      const usage =
        result.usage &&
        (result.usage.input > 0 || result.usage.output > 0)
          ? {
              promptTokens: result.usage.input,
              completionTokens: result.usage.output,
              total: result.usage.totalTokens,
            }
          : undefined;
      const totalCost = result.usage?.cost.total ?? 0;

      return {
        answers,
        raw: result,
        metadata: {
          provider: result.provider,
          requestedModel: model.name,
          model: result.model,
          probabilitySource: "native",
          execution: "shared-state",
          startedAt,
          durationMs: performance.now() - start,
          ...(usage ? { usage } : {}),
          ...(totalCost > 0
            ? {
                cost: {
                  usd: totalCost,
                  source: result.usage?.cost.totalFromProvider
                    ? ("provider-reported" as const)
                    : ("pricing-table" as const),
                },
              }
            : {}),
          ...(result.responseId ? { requestId: result.responseId } : {}),
        },
      };
    },
  };
}
