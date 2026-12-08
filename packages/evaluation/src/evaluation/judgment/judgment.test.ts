import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createModels,
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { registerPiProvider } from "@umwelten/pi";
import { createJevBackend } from "./jev.js";
import { createLlmJudgmentBackend } from "./llm.js";
import { createPiClassifyBackend } from "./pi-classify.js";
import { parseAnswers, validateRequest } from "./schema.js";
import type { JudgmentRequest } from "./types.js";

const request = {
  state: { ticket: "The invoice is wrong. Refund me." },
  questions: {
    refund: { kind: "binary", instructions: "Refund requested?" },
    route: {
      kind: "choice",
      instructions: "Which team?",
      options: { billing: "Invoices", technical: "Bugs", other: "Neither" },
    },
    impact: {
      kind: "ordinal",
      instructions: "Impact?",
      levels: ["None", "Limited", "Critical"],
    },
  },
} as const satisfies JudgmentRequest;
const answers = () => ({
  refund: { type: "noul", noul: 0.8 },
  route: {
    type: "choice",
    choice: "billing",
    probabilities: { billing: 0.65, technical: 0.25, other: 0.1 },
    confidence: 0.2,
  },
  impact: {
    type: "score",
    probabilities: { "0": 0.1, "1": 0.3, "2": 0.6 },
    score: 1.5,
    confidence: 0.3,
  },
});
afterEach(() => vi.restoreAllMocks());

describe("judgment contract", () => {
  it("keeps literal option types and distributions, not provider confidence", () => {
    validateRequest(request);
    const result = parseAnswers(request.questions, answers());
    expectTypeOf(result.route.selected).toEqualTypeOf<
      "billing" | "technical" | "other"
    >();
    expect(result.refund.probabilityTrue).toBe(0.8);
    expect(result.route.probabilities.technical).toBe(0.25);
    expect(result.route).not.toHaveProperty("confidence");
    expect(result.impact.probabilities).toEqual([0.1, 0.3, 0.6]);
    expect(result.impact.expectedIndex).toBeCloseTo(1.5);
  });

  it.each([
    [
      "missing question",
      (a: Record<string, unknown>) => {
        delete a.refund;
      },
    ],
    [
      "extra question",
      (a: Record<string, unknown>) => {
        a.extra = { type: "noul", noul: 1 };
      },
    ],
    [
      "wrong kind",
      (a: Record<string, unknown>) => {
        a.refund = { type: "choice", choice: "yes" };
      },
    ],
    [
      "NaN",
      (a: Record<string, unknown>) => {
        a.refund = { type: "noul", noul: NaN };
      },
    ],
    [
      "negative",
      (a: Record<string, unknown>) => {
        a.refund = { type: "noul", noul: -0.01 };
      },
    ],
    [
      "over one",
      (a: Record<string, unknown>) => {
        a.refund = { type: "noul", noul: 1.01 };
      },
    ],
    [
      "missing option",
      (a: Record<string, unknown>) => {
        a.route = {
          type: "choice",
          choice: "billing",
          probabilities: { billing: 0.8, technical: 0.2 },
        };
      },
    ],
    [
      "extra option",
      (a: Record<string, unknown>) => {
        a.route = {
          type: "choice",
          choice: "billing",
          probabilities: {
            billing: 0.65,
            technical: 0.25,
            other: 0.1,
            surprise: 0,
          },
        };
      },
    ],
    [
      "wrong total",
      (a: Record<string, unknown>) => {
        a.route = {
          type: "choice",
          choice: "billing",
          probabilities: { billing: 0.6, technical: 0.2, other: 0.1 },
        };
      },
    ],
    [
      "wrong winner",
      (a: Record<string, unknown>) => {
        a.route = { ...answers().route, choice: "other" };
      },
    ],
    [
      "missing level",
      (a: Record<string, unknown>) => {
        a.impact = { type: "score", probabilities: { "0": 0.1, "1": 0.9 } };
      },
    ],
  ])("rejects %s", (_label, mutate) => {
    const raw = answers();
    mutate(raw);
    expect(() => parseAnswers(request.questions, raw)).toThrow();
  });

  it("allows small rounding error without silently normalizing it", () => {
    const raw = answers();
    raw.route.probabilities.other = 0.10005;
    expect(parseAnswers(request.questions, raw).route.probabilities.other).toBe(
      0.10005,
    );
    raw.route.probabilities.other = 0.1002;
    expect(() => parseAnswers(request.questions, raw)).toThrow();
  });

  it("rejects invalid definitions before inference", () => {
    expect(() => validateRequest({ state: "", questions: {} })).toThrow();
    expect(() =>
      validateRequest({
        state: "",
        questions: {
          x: { kind: "choice", instructions: "?", options: { only: "one" } },
        },
      }),
    ).toThrow();
    expect(() =>
      validateRequest({
        state: "",
        questions: {
          x: { kind: "ordinal", instructions: "?", levels: ["same", "same"] },
        },
      }),
    ).toThrow();
  });
});

describe("native Jev through Mycel", () => {
  const mycel = { apiKey: "test", endUser: "test-user" };

  it("routes Mycel with subject and ledger request ID without treating upstream expense as the charge", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(
        {
          model: "jev-version",
          id: "upstream-id",
          answers: answers(),
          usage: { input_tokens: 360, output_tokens: 62, cost: 0.00001512 },
        },
        { headers: { "x-mycel-request-id": "ledger-id" } },
      ),
    );
    const options = {
      provider: "mycel" as const,
      apiKey: "private-test-key",
      baseUrl: "https://exchange.example/",
      endUser: "jev-pilot",
      fetch: transport,
    };
    const backend = createJevBackend(options);
    const result = await backend.judge(request);
    expect(transport.mock.calls[0][0]).toBe(
      "https://exchange.example/v1/decisions",
    );
    expect(transport.mock.calls[0][1]?.headers).toMatchObject({
      Authorization: "Bearer private-test-key",
      "x-mycel-end-user": "jev-pilot",
    });
    expect(result.metadata.requestId).toBe("ledger-id");
    expect(result.metadata.upstreamCostUsd).toBe(0.00001512);
    expect(result.metadata.cost).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("private-test-key");
    expect(backend.identity).not.toContain("private-test-key");
    expect(backend.identity).not.toBe(
      createJevBackend({ ...options, baseUrl: "https://other.example" })
        .identity,
    );
  });

  it("defaults to the Mycel decisions endpoint and Jev model, sending wire questions", async () => {
    const raw = {
      model: "typesafe/jev-1.13",
      id: "request-123",
      answers: answers(),
      usage: { input_tokens: 476, output_tokens: 70, cost: 0.000019992 },
    };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(raw));
    const signal = new AbortController().signal;
    vi.stubEnv("MYCEL_URL", undefined);
    vi.stubEnv("MYCEL_API_KEY", "env-key");
    vi.stubEnv("MYCEL_END_USER", "env-user");
    try {
      const result = await createJevBackend({ fetch: transport }).judge(
        request,
        { signal },
      );
      const [url, init] = transport.mock.calls[0];
      expect(url).toBe("https://mycel.thefocus.ai/v1/decisions");
      expect(init?.signal).toBe(signal);
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer env-key",
        "x-mycel-end-user": "env-user",
      });
      expect(JSON.parse(init?.body as string)).toEqual({
        model: "typesafe/jev-1.13",
        state: request.state,
        questions: {
          refund: { type: "noul", instructions: "Refund requested?" },
          route: {
            type: "choice",
            instructions: "Which team?",
            criteria: request.questions.route.options,
          },
          impact: {
            type: "score",
            instructions: "Impact?",
            criteria: request.questions.impact.levels,
          },
        },
      });
      expect(result.metadata.provider).toBe("mycel");
      expect(result.metadata.requestId).toBe("request-123");
      expect(result.metadata.usage?.total).toBe(546);
      expect(result.raw).toEqual(raw);
      expect(JSON.stringify(result)).not.toContain("env-key");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves cost unknown with or without upstream usage", async () => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ model: "jev-version", answers: answers() }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "jev-version",
          answers: answers(),
          usage: { input_tokens: 1000, output_tokens: 50 },
        }),
      );
    const backend = createJevBackend({ ...mycel, fetch: transport });
    const missing = await backend.judge(request);
    expect(missing.metadata.usage).toBeUndefined();
    expect(missing.metadata.cost).toBeUndefined();
    const withUsage = await backend.judge(request);
    expect(withUsage.metadata.usage?.total).toBe(1050);
    expect(withUsage.metadata.cost).toBeUndefined();
    expect(withUsage.metadata.model).toBe("jev-version");
  });

  it("retains invalid response evidence rather than treating it as a prediction", async () => {
    const raw = { model: "jev-version", answers: {} };
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json(raw));
    await expect(
      createJevBackend({
        ...mycel,
        fetch: transport,
      }).judge(request),
    ).rejects.toMatchObject({
      kind: "invalid-response",
      details: { raw },
    });
  });

  it.each([401, 402, 429, 529])(
    "records HTTP %s as failure, with no hidden retries or body leakage",
    async (status) => {
      const transport = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("sensitive gateway body", { status }));
      await expect(
        createJevBackend({
          ...mycel,
          fetch: transport,
        }).judge(request),
      ).rejects.toThrow(`Decisions HTTP ${status}`);
      expect(transport).toHaveBeenCalledTimes(1);
    },
  );

  it("does not call the service after cancellation", async () => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      createJevBackend({
        ...mycel,
        fetch: transport,
      }).judge(request, { signal: AbortSignal.abort() }),
    ).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});

describe("generated baseline", () => {
  it("runs over Pi constrained sampling, forwards cancellation, and validates generated probabilities", async () => {
    const faux = fauxProvider({
      provider: "faux-judgment",
      models: [{ id: "judge-1" }],
    });
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("__structured_output", answers() as any)],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage(
        [fauxToolCall("__structured_output", {} as any)],
        { stopReason: "toolUse" },
      ),
    ]);
    registerPiProvider(faux.provider);

    const backend = createLlmJudgmentBackend({
      provider: "faux-judgment",
      name: "judge-1",
    });
    const result = await backend.judge(request);
    expect(result.metadata.probabilitySource).toBe("generated");
    await expect(backend.judge(request)).rejects.toThrow();
  });
});

describe("Native Pi classify backend", () => {
  it("evaluates bool, choice (normalizing 4-decimal Clef rounding drift), and score over native Pi Provider.classifiers", async () => {
    const models = createModels();
    models.setProvider(
      createProvider({
        id: "faux-native-clf",
        auth: {
          apiKey: {
            name: "keyless",
            resolve: async () => ({ source: "explicit", auth: { apiKey: "none" } }),
          },
        },
        models: [
          {
            type: "classifier",
            id: "clef-test",
            name: "clef-test",
            api: "faux-sysone",
            provider: "faux-native-clf",
            baseUrl: "http://127.0.0.1:1/v1",
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 8192,
          },
        ],
        classifiers: {
          "faux-sysone": {
            async classify(model) {
              return {
                api: model.api,
                provider: model.provider,
                model: model.id,
                responseId: "resp-123",
                answers: {
                  refund: { type: "bool", probability: 0.92 },
                  route: {
                    type: "choice",
                    choice: "billing",
                    // 4-decimal drift summing to 0.9997
                    probabilities: { billing: 0.65, technical: 0.2498, other: 0.0999 },
                    confidence: 0.475,
                  },
                  impact: { type: "score", score: 1.4, confidence: 0.6 },
                },
                usage: {
                  input: 120,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 120,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: "stop",
                timestamp: Date.now(),
              };
            },
          },
        },
      }),
    );

    const backend = createPiClassifyBackend(
      { provider: "faux-native-clf", name: "clef-test" },
      { models },
    );
    const result = await backend.judge(request);

    expect(result.metadata.provider).toBe("faux-native-clf");
    expect(result.metadata.probabilitySource).toBe("native");
    expect(result.metadata.requestId).toBe("resp-123");
    expect(result.answers.refund.probabilityTrue).toBeCloseTo(0.92);
    expect(result.answers.route.selected).toBe("billing");
    expect(
      Object.values(result.answers.route.probabilities).reduce((s, p) => s + p, 0),
    ).toBeCloseTo(1, 5);
    expect(result.answers.impact.expectedIndex).toBeCloseTo(1.4, 5);
    expect(
      result.answers.impact.probabilities.reduce((s, p) => s + p, 0),
    ).toBeCloseTo(1, 5);
  });

  it("routes ollama classifier models through Pi's native typesafe-system-one adapter", async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: "clef-flash:latest",
        answers: {
          refund: { type: "noul", noul: 0.9 },
          route: {
            type: "choice",
            choice: "billing",
            probabilities: { billing: 0.7, technical: 0.2, other: 0.1 },
            confidence: 0.55,
          },
          impact: { type: "score", score: 1, confidence: 0.8 },
        },
        usage: { input_tokens: 95, output_tokens: 0 },
      }),
    );

    const models = createModels();
    const backend = createPiClassifyBackend(
      { provider: "ollama", name: "clef-flash:latest", baseUrl: "http://127.0.0.1:11434/v1" },
      { fetch: transport, models },
    );
    const result = await backend.judge(request);

    expect(String(transport.mock.calls[0][0])).toBe("http://127.0.0.1:11434/v1/systemone");
    expect(result.metadata.provider).toBe("ollama");
    expect(result.metadata.probabilitySource).toBe("native");
    expect(result.answers.route.selected).toBe("billing");

    const errorTransport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: "missing embedding weight" }), { status: 400 }),
    );
    await expect(
      createPiClassifyBackend(
        { provider: "ollama", name: "clef-flash:latest" },
        { fetch: errorTransport, models: createModels() },
      ).judge(request),
    ).rejects.toMatchObject({
      kind: "http",
      details: { status: 400 },
    });
  });
});
