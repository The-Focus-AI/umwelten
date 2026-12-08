import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  createModels,
  createProvider,
  envApiKeyAuth,
  fauxAssistantMessage,
  fauxProvider,
  fauxThinking,
  fauxToolCall,
  type Api,
  type AssistantMessage,
  type Model,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import {
  createPiAuthCredentialStore,
  DEFAULT_LOCAL_LAB_MODEL,
  extractStepCostUsd,
  formatModelSpecString,
  getCatalogModelInfo,
  getPiModels,
  loadPiModelsJsonInto,
  parseModelSpecString,
  probeLocalLabModels,
  probeOllamaModels,
  registerOpenAiCompatibleProviderOn,
  registerPiProvider,
  resolveDefaultClassifierModel,
  resolveDefaultRuntimeModel,
  resolvePiClassifierModel,
  resolvePiModel,
  resolveThinkingStreamOptions,
  runPiClassify,
  runPiStructuredObject,
  runPiTurn,
  tool,
} from "./models.js";

describe("@umwelten/pi direct Pi-AI helpers", () => {
  const savedEnv = { ...process.env };
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((r) => server!.close(() => r()));
      server = undefined;
    }
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
  });

  it("leaves maxTokens undefined on uncapped turns and passes explicit maxTokens when specified", async () => {
    const seenMaxTokens: Array<number | undefined> = [];
    const faux = fauxProvider({
      provider: "faux-cap-check",
      models: [{ id: "m1" }],
    });
    faux.setResponses([
      (_ctx, opts) => {
        seenMaxTokens.push(opts?.maxTokens);
        return fauxAssistantMessage("uncapped");
      },
      (_ctx, opts) => {
        seenMaxTokens.push(opts?.maxTokens);
        return fauxAssistantMessage("capped");
      },
    ]);
    registerPiProvider(faux.provider);

    await runPiTurn({
      model: { provider: "faux-cap-check", name: "m1" },
      prompt: "first",
    });
    await runPiTurn({
      model: { provider: "faux-cap-check", name: "m1" },
      prompt: "second",
      maxTokens: 250,
    });

    expect(seenMaxTokens).toEqual([undefined, 250]);
  });

  it("executes multi-step tool loops and constrained structured objects over pi-ai", async () => {
    const faux = fauxProvider({
      provider: "faux-tools",
      models: [{ id: "t1" }],
    });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("add", { a: 19, b: 23 })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("42"),
      fauxAssistantMessage(
        [fauxToolCall("__structured_output", { city: "Tokyo", pop: 14 })],
        { stopReason: "toolUse" },
      ),
    ]);
    registerPiProvider(faux.provider);

    const turn = await runPiTurn({
      model: { provider: "faux-tools", name: "t1" },
      prompt: "19 + 23",
      tools: {
        add: tool({
          description: "Add two numbers",
          inputSchema: z.object({ a: z.number(), b: z.number() }),
          execute: ({ a, b }) => ({ sum: a + b }),
        }),
      },
    });
    expect(turn.content).toBe("42");
    expect(turn.toolCalls).toHaveLength(1);

    const structured = await runPiStructuredObject({
      model: { provider: "faux-tools", name: "t1" },
      schema: z.object({ city: z.string(), pop: z.number() }),
      prompt: "Tokyo stats",
    });
    expect(structured.object).toEqual({ city: "Tokyo", pop: 14 });
  });

  it("loads ~/.pi/agent/models.json", () => {
    expect(getPiModels().getProvider("minimax")).toBeDefined();
    expect(getPiModels().getProvider("openrouter")).toBeDefined();

    const dir = mkdtempSync(join(tmpdir(), "pi-models-cfg-"));
    try {
      const cfgPath = join(dir, "models.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({
          providers: {
            "custom-gw": {
              baseUrl: "http://127.0.0.1:9999/v1",
              models: [{ id: "gw-1", contextWindow: 32768 }],
            },
          },
        }),
      );
      const m = createModels();
      loadPiModelsJsonInto(m, cfgPath);
      expect(m.getModel("custom-gw", "gw-1")?.contextWindow).toBe(32768);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses and formats provider:model[@effort] specs including Ollama tags", () => {
    const p1 = parseModelSpecString("ollama:gemma4:26b@off");
    expect(p1).toEqual({
      provider: "ollama",
      name: "gemma4:26b",
      reasoningEffort: "off",
    });
    expect(formatModelSpecString(p1)).toBe("ollama:gemma4:26b@off");

    const p2 = parseModelSpecString("google:gemini-3.8-flash@none");
    expect(p2.reasoningEffort).toBe("off");
    expect(formatModelSpecString(p2)).toBe("google:gemini-3.8-flash@off");

    const p3 = parseModelSpecString("openrouter:deepseek/deepseek-v4.1-flash");
    expect(p3).toEqual({
      provider: "openrouter",
      name: "deepseek/deepseek-v4.1-flash",
    });
    expect(formatModelSpecString(p3)).toBe("openrouter:deepseek/deepseek-v4.1-flash");

    expect(() => parseModelSpecString("no-colon")).toThrow();
    expect(() => parseModelSpecString("google:gemini-3.8-flash@turbo")).toThrow();
  });

  it("translates ThinkingEffort across APIs without injecting maxTokens", () => {
    const bm = getPiModels();

    // Google discrete thinking levels clamp xhigh/max -> HIGH
    const gemini4 = bm.getModel("google", "gemini-4-hydrogen")!;
    const gHigh = resolveThinkingStreamOptions(gemini4, "google", "xhigh");
    expect(gHigh.streamOptionsPatch).toEqual({
      thinking: { enabled: true, level: "HIGH" },
    });
    expect(gHigh.streamOptionsPatch).not.toHaveProperty("maxTokens");
    expect(gHigh.effectiveEffort).toBe("high");

    const gOff = resolveThinkingStreamOptions(gemini4, "google", "off");
    expect(gOff.streamOptionsPatch).toEqual({ thinking: { enabled: false } });
    // gemini-4-hydrogen has thinkingLevelMap.off = null, clamps to lowest supported ("low")
    expect(gOff.effectiveEffort).toBe("low");

    // Legacy Google budget model
    const legacyGoogle: Model<Api> = {
      ...gemini4,
      id: "gemini-2.5-pro",
      name: "gemini-2.5-pro",
      thinkingLevelMap: undefined,
    };
    const gBudget = resolveThinkingStreamOptions(legacyGoogle, "google", "medium");
    expect(gBudget.streamOptionsPatch).toEqual({
      thinking: { enabled: true, budgetTokens: 8192 },
    });
    expect(gBudget.streamOptionsPatch).not.toHaveProperty("maxTokens");

    // Anthropic adaptive thinking vs budget thinking
    const haiku55 = bm.getModel("anthropic", "claude-haiku-5-5")!;
    const aAdaptive = resolveThinkingStreamOptions(haiku55, "anthropic", "minimal");
    expect(aAdaptive.streamOptionsPatch).toEqual({
      thinkingEnabled: true,
      effort: "low",
    });
    const aOff = resolveThinkingStreamOptions(haiku55, "anthropic", "off");
    expect(aOff.streamOptionsPatch).toEqual({ thinkingEnabled: false });

    const legacyClaude: Model<Api> = {
      ...haiku55,
      compat: { forceAdaptiveThinking: false },
    };
    const aBudget = resolveThinkingStreamOptions(legacyClaude, "anthropic", "high");
    expect(aBudget.streamOptionsPatch).toEqual({
      thinkingEnabled: true,
      thinkingBudgetTokens: 16384,
    });

    // OpenAI responses
    const gpt6 = bm.getModel("openai", "gpt-6-luna")!;
    const oaiHigh = resolveThinkingStreamOptions(gpt6, "openai", "high");
    expect(oaiHigh.streamOptionsPatch).toEqual({ reasoningEffort: "high" });

    // Local runtimes: ollama, llamaswap, mlx
    const localAdHoc: Model<Api> = {
      id: "gemma4:26b",
      name: "gemma4:26b",
      api: "openai-completions",
      provider: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      reasoning: true,
      contextWindow: 131072,
      maxTokens: 32768,
    };
    const ollamaOff = resolveThinkingStreamOptions(localAdHoc, "ollama", "off");
    expect(ollamaOff.extraPayloadPatch).toEqual({
      think: false,
      reasoning_effort: "none",
    });
    expect(ollamaOff.effectiveEffort).toBe("off");

    const ollamaHigh = resolveThinkingStreamOptions(localAdHoc, "ollama", "high");
    expect(ollamaHigh.extraPayloadPatch).toEqual({
      think: true,
      reasoning_effort: "high",
    });
    expect(ollamaHigh.streamOptionsPatch).toEqual({ reasoningEffort: "high" });

    const llamaOff = resolveThinkingStreamOptions(localAdHoc, "llamaswap", "off");
    expect(llamaOff.extraPayloadPatch).toEqual({
      chat_template_kwargs: { enable_thinking: false },
    });

    const mlxOff = resolveThinkingStreamOptions(localAdHoc, "mlx", "off");
    expect(mlxOff.extraPayloadPatch).toEqual({
      enable_thinking: false,
      reasoning_effort: "none",
    });
    const mlxHigh = resolveThinkingStreamOptions(localAdHoc, "mlx", "high");
    expect(mlxHigh.extraPayloadPatch).toEqual({
      enable_thinking: true,
      reasoning_effort: "high",
    });
    expect(mlxHigh.streamOptionsPatch).toEqual({ reasoningEffort: "high" });
    expect(mlxHigh.streamOptionsPatch).not.toHaveProperty("maxTokens");
  });

  it("preserves OpenRouter totalFromProvider cost without clobbering it", () => {
    const bm = getPiModels();
    const deepseek = bm.getModel("openrouter", "deepseek/deepseek-v4.1-flash")!;
    const usageWithProviderCost: AssistantMessage["usage"] & {
      cost: AssistantMessage["usage"]["cost"] & { totalFromProvider?: boolean };
    } = {
      input: 1000,
      output: 1000,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2000,
      cost: {
        input: 0.0001,
        output: 0.0002,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0.00042,
        totalFromProvider: true,
      },
    };
    const cost = extractStepCostUsd(deepseek, usageWithProviderCost);
    expect(cost).toBeCloseTo(0.00042);
    expect(usageWithProviderCost.cost.totalFromProvider).toBe(true);
    expect(usageWithProviderCost.cost.total).toBeCloseTo(0.00042);

    const computedUsage: AssistantMessage["usage"] = {
      input: 1_000_000,
      output: 1_000_000,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2_000_000,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const fallbackCost = extractStepCostUsd(deepseek, computedUsage);
    expect(fallbackCost).toBeCloseTo(deepseek.cost.input + deepseek.cost.output);
  });

  it("accumulates reasoningTokens and resolves custom baseUrl + mlx endpoints", async () => {
    const faux = fauxProvider({
      provider: "faux-thinking-usage",
      models: [
        {
          id: "reasoner",
          reasoning: true,
          cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
        },
      ],
    });
    faux.setResponses([
      fauxAssistantMessage([
        fauxThinking("Step one: inspect constraints carefully."),
        { type: "text", text: "final answer" },
      ]),
    ]);
    registerPiProvider(faux.provider);

    const turn = await runPiTurn({
      model: {
        provider: "faux-thinking-usage",
        name: "reasoner",
        reasoningEffort: "high",
      },
      prompt: "think and answer",
    });
    expect(turn.content).toBe("final answer");
    expect(turn.reasoning).toContain("Step one");
    expect(turn.usage.reasoningTokens).toBeGreaterThan(0);
    expect(turn.effectiveThinkingLevel).toBe("high");

    const custom = await resolvePiModel({
      provider: "mlx",
      name: "inkling-2-mini-mlx-nvfp4",
      baseUrl: "http://127.0.0.1:8000",
      extraBody: { enable_thinking: false },
    });
    expect(custom.piModel.baseUrl).toBe("http://127.0.0.1:8000/v1");
    expect(custom.extraBody).toEqual({ enable_thinking: false });

    const mlxNothink = await resolvePiModel({
      provider: "mlx-nothink",
      name: "qwen3.8-27b-mlx-4bit",
    });
    expect(mlxNothink.extraBody).toEqual({
      enable_thinking: false,
      reasoning_effort: "none",
    });

    const cat = getCatalogModelInfo({
      provider: "google",
      name: "gemini-3.8-flash",
    });
    expect(cat.found).toBe(true);
    expect(cat.supportedThinkingLevels).toContain("high");

    // Day-0 OpenRouter model gets openrouter thinkingFormat and explicit costs
    const prevKey = process.env.OPENROUTER_API_KEY;
    process.env.OPENROUTER_API_KEY = prevKey || "test-key";
    try {
      const day0 = await resolvePiModel({
        provider: "openrouter",
        name: "thinkingmachines/inkling-2-mini-unlisted-test",
        costs: { promptTokens: 0.07, completionTokens: 0.3 },
      });
      expect(day0.piModel.compat).toMatchObject({
        thinkingFormat: "openrouter",
        supportsUsageInStreaming: true,
      });
      expect(day0.piModel.cost).toMatchObject({
        input: 0.07,
        output: 0.3,
      });
    } finally {
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
    }
  });

  it("probes local-lab and Ollama endpoints read-only and skips unreachable ports and embedding models", async () => {
    const closedProbe = await probeLocalLabModels("http://127.0.0.1:1/v1", 200);
    expect(closedProbe).toEqual([]);
    const closedOllama = await probeOllamaModels("http://127.0.0.1:1", 200);
    expect(closedOllama).toEqual([]);

    const labSrv = createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            data: [{ id: DEFAULT_LOCAL_LAB_MODEL }, { id: "other-model" }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    const ollamaSrv = createServer((req, res) => {
      if (req.url === "/api/tags") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              { name: "embeddinggemma-2:latest" },
              { name: "gemma4:12b" },
              { name: "gemma4:26b" },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    await new Promise<void>((r) => labSrv.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => ollamaSrv.listen(0, "127.0.0.1", r));
    try {
      const labPort = (labSrv.address() as { port: number }).port;
      const ollamaPort = (ollamaSrv.address() as { port: number }).port;

      expect(
        await probeLocalLabModels(`http://127.0.0.1:${labPort}/v1`),
      ).toEqual([DEFAULT_LOCAL_LAB_MODEL, "other-model"]);
      expect(
        await probeOllamaModels(`http://127.0.0.1:${ollamaPort}`),
      ).toEqual(["gemma4:12b", "gemma4:26b"]);
    } finally {
      await new Promise<void>((r) => labSrv.close(() => r()));
      await new Promise<void>((r) => ollamaSrv.close(() => r()));
    }
  });

  it("resolves default runtime models in order: explicit -> UMWELTEN_MODEL -> local-lab -> ollama -> mycel -> undefined", async () => {
    delete process.env.UMWELTEN_MODEL;
    delete process.env.UMWELTEN_LOCAL_MODELS;
    delete process.env.UMWELTEN_LOCAL_PROVIDER;
    delete process.env.OLLAMA_MODEL;
    delete process.env.MYCEL_API_KEY;

    const labSrv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "alt-lab" }, { id: DEFAULT_LOCAL_LAB_MODEL }],
        }),
      );
    });
    const ollamaSrv = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            { name: "embeddinggemma-2:latest" },
            { name: "gpt-oss:latest" },
            { name: "gemma4:26b" },
            { name: "inkling-2-mini:latest" },
          ],
        }),
      );
    });

    await new Promise<void>((r) => labSrv.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => ollamaSrv.listen(0, "127.0.0.1", r));
    const labUrl = `http://127.0.0.1:${(labSrv.address() as { port: number }).port}/v1`;
    const ollamaHost = `http://127.0.0.1:${(ollamaSrv.address() as { port: number }).port}`;

    try {
      // 1. Explicit model registers local/ollama/mycel cleanly
      const mExplicit = createModels();
      const explicitRes = await resolveDefaultRuntimeModel(mExplicit, {
        explicitModel: "mycel:z-ai/glm-5.3-flash",
        localLabUrl: labUrl,
        ollamaHost,
      });
      expect(explicitRes).toEqual({
        provider: "mycel",
        modelId: "z-ai/glm-5.3-flash",
        source: "explicit",
      });
      expect(
        (mExplicit.getModel("mycel", "z-ai/glm-5.3-flash") as { compat?: { cacheControlFormat?: string } })?.compat?.cacheControlFormat,
      ).toBe("anthropic");

      // 2. UMWELTEN_MODEL overrides local probes
      process.env.UMWELTEN_MODEL = "ollama:gemma4:12b";
      const mEnv = createModels();
      const envRes = await resolveDefaultRuntimeModel(mEnv, {
        localLabUrl: labUrl,
        ollamaHost,
      });
      expect(envRes).toEqual({
        provider: "ollama",
        modelId: "gemma4:12b",
        source: "env",
      });
      expect(mEnv.getModel("ollama", "gemma4:12b")).toBeDefined();
      delete process.env.UMWELTEN_MODEL;

      // 3. Running local-lab wins over running Ollama
      const mLab = createModels();
      const labRes = await resolveDefaultRuntimeModel(mLab, {
        localLabUrl: labUrl,
        ollamaHost,
      });
      expect(labRes).toMatchObject({
        provider: "local",
        modelId: DEFAULT_LOCAL_LAB_MODEL,
        source: "local-lab",
      });
      expect(mLab.getModel("local", DEFAULT_LOCAL_LAB_MODEL)).toBeDefined();

      // 4. Stopped local-lab falls through to Ollama (preferring inkling-2-mini:latest, skipping embeddings)
      const mOllama = createModels();
      const ollamaRes = await resolveDefaultRuntimeModel(mOllama, {
        localLabUrl: "http://127.0.0.1:1/v1",
        ollamaHost,
        probeTimeoutMs: 200,
      });
      expect(ollamaRes).toMatchObject({
        provider: "ollama",
        modelId: "inkling-2-mini:latest",
        source: "ollama",
      });
      expect(mOllama.getModel("ollama", "inkling-2-mini:latest")).toBeDefined();
      expect(mOllama.getModel("ollama", "embeddinggemma-2:latest")).toBeUndefined();

      // 5. Neither local server running + MYCEL_API_KEY resolves to mycel:default
      process.env.MYCEL_API_KEY = "test-mycel-key";
      const mMycel = createModels();
      const mycelRes = await resolveDefaultRuntimeModel(mMycel, {
        localLabUrl: "http://127.0.0.1:1/v1",
        ollamaHost: "http://127.0.0.1:1",
        probeTimeoutMs: 200,
      });
      expect(mycelRes).toMatchObject({
        provider: "mycel",
        modelId: "default",
        source: "mycel",
      });
      expect(mMycel.getModel("mycel", "default")).toBeDefined();

      // 6. Nothing running and no MYCEL_API_KEY returns undefined
      delete process.env.MYCEL_API_KEY;
      const mNone = createModels();
      const noneRes = await resolveDefaultRuntimeModel(mNone, {
        localLabUrl: "http://127.0.0.1:1/v1",
        ollamaHost: "http://127.0.0.1:1",
        probeTimeoutMs: 200,
      });
      expect(noneRes).toBeUndefined();

      // 7. UMWELTEN_LOCAL_MODELS=false skips running local servers and falls through to Mycel or undefined
      process.env.UMWELTEN_LOCAL_MODELS = "false";
      const mLocalOff = createModels();
      expect(
        await resolveDefaultRuntimeModel(mLocalOff, {
          localLabUrl: labUrl,
          ollamaHost,
        }),
      ).toBeUndefined();

      process.env.MYCEL_API_KEY = "test-mycel-key";
      const mLocalOffMycel = createModels();
      expect(
        await resolveDefaultRuntimeModel(mLocalOffMycel, {
          localLabUrl: labUrl,
          ollamaHost,
        }),
      ).toMatchObject({ provider: "mycel", modelId: "default", source: "mycel" });
      delete process.env.UMWELTEN_LOCAL_MODELS;
      delete process.env.MYCEL_API_KEY;

      // 8. UMWELTEN_LOCAL_PROVIDER=ollama skips running local-lab and honors OLLAMA_MODEL
      process.env.UMWELTEN_LOCAL_PROVIDER = "ollama";
      process.env.OLLAMA_MODEL = "gpt-oss:latest";
      const mOllamaOnly = createModels();
      expect(
        await resolveDefaultRuntimeModel(mOllamaOnly, {
          localLabUrl: labUrl,
          ollamaHost,
        }),
      ).toMatchObject({ provider: "ollama", modelId: "gpt-oss:latest", source: "ollama" });
      delete process.env.OLLAMA_MODEL;

      // 9. UMWELTEN_LOCAL_PROVIDER=local-lab does not fall back to Ollama when local-lab is stopped
      process.env.UMWELTEN_LOCAL_PROVIDER = "local-lab";
      const mLabOnlyStopped = createModels();
      expect(
        await resolveDefaultRuntimeModel(mLabOnlyStopped, {
          localLabUrl: "http://127.0.0.1:1/v1",
          ollamaHost,
          probeTimeoutMs: 200,
        }),
      ).toBeUndefined();

      // 10. UMWELTEN_LOCAL_PROVIDER=off skips local probes
      process.env.UMWELTEN_LOCAL_PROVIDER = "off";
      const mProviderOff = createModels();
      expect(
        await resolveDefaultRuntimeModel(mProviderOff, {
          localLabUrl: labUrl,
          ollamaHost,
        }),
      ).toBeUndefined();
      delete process.env.UMWELTEN_LOCAL_PROVIDER;
    } finally {
      await new Promise<void>((r) => labSrv.close(() => r()));
      await new Promise<void>((r) => ollamaSrv.close(() => r()));
    }
  });

  it("loads auth.json credentials and runs native Pi classify() across custom and local providers", async () => {
    // 1. createPiAuthCredentialStore makes built-in classifiers available via auth.json
    const dir = mkdtempSync(join(tmpdir(), "pi-auth-cfg-"));
    try {
      const authPath = join(dir, "auth.json");
      writeFileSync(
        authPath,
        JSON.stringify({
          openrouter: { type: "api_key", key: "sk-or-test-key" },
        }),
      );
      const authModels = builtinModels({
        credentials: createPiAuthCredentialStore(authPath),
      });
      const prevOr = process.env.OPENROUTER_API_KEY;
      delete process.env.OPENROUTER_API_KEY;
      try {
        const picked = await resolveDefaultClassifierModel(authModels);
        expect(picked).toMatchObject({
          provider: "openrouter",
          modelId: "cloudflare/clef-flash",
        });
      } finally {
        if (prevOr !== undefined) process.env.OPENROUTER_API_KEY = prevOr;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 2. runPiClassify dispatches through native Provider.classifiers
    const customModels = createModels();
    customModels.setProvider(
      createProvider({
        id: "faux-clf-provider",
        auth: {
          apiKey: {
            name: "keyless",
            resolve: async () => ({ source: "explicit", auth: { apiKey: "none" } }),
          },
        },
        models: [
          {
            type: "classifier",
            id: "clf-1",
            name: "clf-1",
            api: "faux-classify",
            provider: "faux-clf-provider",
            baseUrl: "http://127.0.0.1:1/v1",
            input: ["text"],
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
            contextWindow: 8192,
          },
        ],
        classifiers: {
          "faux-classify": {
            async classify(model, context) {
              return {
                api: model.api,
                provider: model.provider,
                model: model.id,
                answers: Object.fromEntries(
                  Object.keys(context.questions).map((k) => [
                    k,
                    { type: "bool", probability: 0.91 },
                  ]),
                ),
                stopReason: "stop",
                timestamp: Date.now(),
              };
            },
          },
        },
      }),
    );

    const clfResult = await runPiClassify({
      model: { provider: "faux-clf-provider", name: "clf-1" },
      models: customModels,
      context: {
        state: { transcript: "done" },
        questions: {
          done: {
            type: "bool",
            instructions: "Done?",
            criteria: { true: "Yes", false: "No" },
          },
        },
      },
    });
    expect(clfResult.stopReason).toBe("stop");
    expect(clfResult.answers.done).toEqual({ type: "bool", probability: 0.91 });

    // 3. resolvePiClassifierModel registers ollama (typesafe-system-one) & local (llama-cpp-classify)
    // while preserving existing Ollama chat models
    const localModels = createModels();
    registerOpenAiCompatibleProviderOn(localModels, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelIds: ["inkling-2-mini:latest"],
    });
    const ollamaResolved = await resolvePiClassifierModel(
      { provider: "ollama", name: "clef-flash:latest" },
      localModels,
    );
    expect(ollamaResolved.classifierModel.api).toBe("typesafe-system-one");
    expect(localModels.getModel("ollama", "inkling-2-mini:latest")).toBeDefined();
    expect(
      localModels.getModelOfType("classifier", "ollama", "clef-flash:latest"),
    ).toBeDefined();

    // Re-registering chat models preserves the classifier model too
    registerOpenAiCompatibleProviderOn(localModels, {
      providerId: "ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      modelIds: ["gemma4:26b"],
    });
    expect(
      localModels.getModelOfType("classifier", "ollama", "clef-flash:latest"),
    ).toBeDefined();

    const llamaResolved = await resolvePiClassifierModel(
      { provider: "local", name: "qwen4-35b-a3b-llamacpp" },
      localModels,
    );
    expect(llamaResolved.classifierModel.api).toBe("llama-cpp-classify");
    // Ensure envApiKeyAuth still usable when needed
    expect(typeof envApiKeyAuth).toBe("function");
  });
});
