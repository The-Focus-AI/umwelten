import { z } from "zod";
import { parseAnswers, validateRequest, wireQuestions } from "./schema.js";
import type {
  JudgmentBackend,
  JudgmentQuestions,
  JudgmentRequest,
  JudgmentResult,
} from "./types.js";
import { JudgmentError } from "./types.js";

/** Decision models go through Mycel only (D-28): never a vendor key. */
const DEFAULT_MODEL = "typesafe/jev-1.13";

export interface JevOptions {
  /** Only Mycel is supported; accepted for older callers that still pass it. */
  provider?: "mycel";
  /** Defaults to MYCEL_API_KEY. */
  apiKey?: string;
  model?: string;
  /** Defaults to MYCEL_URL, then https://mycel.thefocus.ai. */
  baseUrl?: string;
  endUser?: string;
  fetch?: typeof fetch;
}

const responseSchema = z.object({
  model: z.string().min(1),
  id: z.string().optional(),
  answers: z.unknown(),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
      cost: z.number().nonnegative().optional(),
    })
    .optional(),
});

/** One attempt per call. The experiment records failures, never hides retries. */
export function createJevBackend(options: JevOptions = {}): JudgmentBackend {
  const model = options.model ?? DEFAULT_MODEL;
  const endpoint = `${(options.baseUrl ?? process.env.MYCEL_URL ?? "https://mycel.thefocus.ai").replace(/\/+$/, "")}/v1/decisions`;
  return {
    identity: JSON.stringify({
      adapter: "jev-v1",
      provider: "mycel",
      model,
      endpoint,
    }),
    async judge<const Q extends JudgmentQuestions>(
      request: JudgmentRequest<Q>,
      callOptions?: { signal?: AbortSignal },
    ): Promise<JudgmentResult<Q>> {
      validateRequest(request);
      callOptions?.signal?.throwIfAborted();
      const apiKey = options.apiKey ?? process.env.MYCEL_API_KEY;
      if (!apiKey) throw new Error("MYCEL_API_KEY is required for Mycel Jev");
      const endUser =
        options.endUser ?? process.env.MYCEL_END_USER ?? process.env.HABITAT_ID;
      if (!endUser) throw new Error("MYCEL_END_USER is required for Mycel Jev");
      const startedAt = new Date().toISOString();
      const start = performance.now();
      const response = await (options.fetch ?? fetch)(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "x-mycel-end-user": endUser,
        },
        body: JSON.stringify({
          model,
          state: request.state,
          questions: wireQuestions(request.questions),
        }),
        signal: callOptions?.signal,
      });
      // Do not echo response bodies: a gateway can include credentials or input.
      if (!response.ok)
        throw new JudgmentError("http", { status: response.status });
      const raw: unknown = await response.json();
      let parsed: z.infer<typeof responseSchema>;
      let answers: JudgmentResult<Q>["answers"];
      try {
        parsed = responseSchema.parse(raw);
        answers = parseAnswers(request.questions, parsed.answers);
      } catch (cause) {
        throw new JudgmentError("invalid-response", { raw }, { cause });
      }
      const usage = parsed.usage && {
        promptTokens: parsed.usage.input_tokens,
        completionTokens: parsed.usage.output_tokens,
        total: parsed.usage.input_tokens + parsed.usage.output_tokens,
      };
      // Upstream usage cost is not Mycel's charge; reconcile requestId with the ledger.
      return {
        answers,
        raw,
        metadata: {
          provider: "mycel",
          requestedModel: model,
          model: parsed.model,
          probabilitySource: "native",
          execution: "shared-state",
          startedAt,
          durationMs: performance.now() - start,
          ...(usage && { usage }),
          ...(parsed.usage?.cost !== undefined && {
            upstreamCostUsd: parsed.usage.cost,
          }),
          ...(parsed.id && { requestId: parsed.id }),
          ...(response.headers.get("x-mycel-request-id") && {
            requestId: response.headers.get("x-mycel-request-id")!,
          }),
        },
      };
    },
  };
}
