/**
 * Direct `@earendil-works/pi-ai` model resolution, uncapped turn execution,
 * and structured output helpers.
 *
 * Replaces legacy `cognition/`, `Stimulus`, `Interaction`, and `BaseModelRunner`
 * with a thin helper layer directly on `@earendil-works/pi-ai`.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import dotenv from "dotenv";
import { z } from "zod";
import {
  calculateCost as piCalculateCost,
  clampThinkingLevel,
  createModels,
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
  InMemoryCredentialStore,
  type AnthropicEffort,
  type Api as PiApi,
  type AssistantMessage as PiAssistantMessage,
  type AuthOperationOptions,
  type ClassifierApi,
  type ClassifierAnswer,
  type ClassifierContext,
  type ClassifierModel,
  type ClassifierOptions,
  type ClassifierQuestion,
  type ClassifierResult,
  type Context as PiContext,
  type Credential,
  type CredentialInfo,
  type CredentialStore,
  type GoogleApiThinkingLevel,
  type Message as PiMessage,
  type Model as PiModel,
  type ModelsClassifierOptions,
  type ModelThinkingLevel,
  type MutableModels,
  type OpenAICompletionsCompat,
  type Provider as PiProvider,
  type ProviderClassifier,
  type StreamOptions as PiStreamOptions,
  type Tool as PiAiTool,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { llamaCppClassifyApi } from "@earendil-works/pi-ai/api/llama-cpp-classify.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { Schema as TSchema } from "@earendil-works/pi-schema";
import { Agent, EnvHttpProxyAgent, setGlobalDispatcher } from "undici";

export type {
  ClassifierApi,
  ClassifierAnswer,
  ClassifierContext,
  ClassifierModel,
  ClassifierOptions,
  ClassifierQuestion,
  ClassifierResult,
};

function hasEnvProxyEnabled(): boolean {
  return (
    process.env.NODE_USE_ENV_PROXY === "1" &&
    Boolean(
      process.env.HTTPS_PROXY ||
        process.env.HTTP_PROXY ||
        process.env.https_proxy ||
        process.env.http_proxy,
    )
  );
}

// Importing undici@8 initializes globalThis[Symbol.for("undici.globalDispatcher.2")]
// with a plain Agent and overwrites Node's built-in undici.globalDispatcher.1,
// clobbering NODE_USE_ENV_PROXY=1's EnvHttpProxyAgent. Restore it when active.
if (hasEnvProxyEnabled()) {
  setGlobalDispatcher(new EnvHttpProxyAgent());
}

// ── .env loader ──────────────────────────────────────────────────────────────

let envLoaded = false;

export function findNearestEnvFile(
  startDir: string = process.cwd(),
): string | undefined {
  let dir = resolve(startDir);
  while (true) {
    const candidate = join(dir, ".env");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function loadEnv(startDir: string = process.cwd()): string | undefined {
  let loadedPath: string | undefined;
  if (!envLoaded) {
    const envPath = findNearestEnvFile(startDir);
    if (envPath) {
      dotenv.config({ path: envPath, quiet: true });
      loadedPath = envPath;
    }
    envLoaded = true;
  }
  if (process.env.GOOGLE_GENERATIVE_AI_API_KEY && !process.env.GEMINI_API_KEY) {
    process.env.GEMINI_API_KEY = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  }
  return loadedPath;
}

loadEnv();

// ── Types ────────────────────────────────────────────────────────────────────

export type ThinkingEffort =
  | "off"
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ModelSpec {
  provider: string;
  name: string;
  reasoningEffort?: ThinkingEffort;
  contextLength?: number;
  /** Most tokens one response can hold, when the catalogue says. */
  maxOutputTokens?: number;
  baseUrl?: string;
  extraBody?: Record<string, unknown>;
  costs?: {
    promptTokens: number;
    completionTokens: number;
    cachedInputTokens?: number;
    cacheWriteTokens?: number;
  };
}

export interface ExecutableTool<TInput = any, TOutput = any> {
  description: string;
  inputSchema: z.ZodType<TInput> | Record<string, unknown>;
  execute: (
    args: TInput,
    ctx: { toolCallId: string; abortSignal?: AbortSignal },
  ) => Promise<TOutput> | TOutput;
}

export function tool<TInput = any, TOutput = any>(
  def: ExecutableTool<TInput, TOutput>,
): ExecutableTool<TInput, TOutput> {
  return def;
}

export interface ExecutedToolCall {
  toolCallId: string;
  toolName: string;
  input: unknown;
  output: unknown;
  isError: boolean;
}

export interface PiTurnResult {
  content: string;
  reasoning?: string;
  messages: PiMessage[];
  toolCalls: ExecutedToolCall[];
  usage: {
    promptTokens: number;
    completionTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    reasoningTokens: number;
    total: number;
  };
  costUsd: number;
  durationMs: number;
  stopReason?: string;
  effectiveThinkingLevel?: string;
}

export interface RunPiTurnInput {
  model: ModelSpec;
  systemPrompt?: string;
  prompt?: string;
  messages?: PiMessage[];
  temperature?: number;
  /**
   * Explicit token cap ONLY when the caller sets one (`JudgeTask`, short probe).
   * Omit (`undefined`) for benchmarks so `models.stream()` leaves generation uncapped.
   */
  maxTokens?: number;
  tools?: Record<string, ExecutableTool>;
  maxToolSteps?: number;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onReasoningDelta?: (delta: string) => void;
}

// ── Pi `builtinModels()` + `~/.pi/agent/models.json` ─────────────────────────

const VARIANT_SUFFIX_RE = /:(thinking|free|extended|nitro|floor)$/;
const DEFAULT_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

let localDispatcherInstalled = false;
function ensureLocalFetchDispatcher(): void {
  if (localDispatcherInstalled) return;
  localDispatcherInstalled = true;
  setGlobalDispatcher(
    hasEnvProxyEnabled()
      ? new EnvHttpProxyAgent({
          headersTimeout: 10 * 60 * 1000,
          bodyTimeout: 30 * 60 * 1000,
        })
      : new Agent({
          headersTimeout: 10 * 60 * 1000,
          bodyTimeout: 30 * 60 * 1000,
        }),
  );
}

interface LocalEndpointDefaults {
  baseUrl: () => string;
  apiKey?: () => string | undefined;
  headers?: () => Record<string, string>;
  extraBody?: Record<string, unknown>;
}

function normalizeOpenAiBaseUrl(raw: string): string {
  const trimmed = raw.replace(/\/$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

const LOCAL_PROVIDERS = new Set([
  "local",
  "local-lab",
  "ollama",
  "lmstudio",
  "vllm",
  "llamaswap",
  "llamaswap-nothink",
  "llamabarn",
  "llamabarn-nothink",
  "mlx",
  "mlx-nothink",
]);

const LOCAL_AND_EXCHANGE_ENDPOINTS: Record<string, LocalEndpointDefaults> = {
  local: {
    baseUrl: () =>
      normalizeOpenAiBaseUrl(
        process.env.LOCAL_LAB_URL ?? "http://127.0.0.1:8000/v1",
      ),
  },
  "local-lab": {
    baseUrl: () =>
      normalizeOpenAiBaseUrl(
        process.env.LOCAL_LAB_URL ?? "http://127.0.0.1:8000/v1",
      ),
  },
  ollama: {
    baseUrl: () =>
      normalizeOpenAiBaseUrl(
        process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434",
      ),
  },
  lmstudio: { baseUrl: () => "http://localhost:1234/v1" },
  vllm: {
    baseUrl: () =>
      (process.env.VLLM_BASE_URL ?? "http://localhost:8000/v1").replace(
        /\/$/,
        "",
      ),
    apiKey: () => process.env.VLLM_API_KEY,
  },
  llamaswap: {
    baseUrl: () =>
      (process.env.LLAMASWAP_HOST ?? "http://localhost:8080/v1").replace(
        /\/$/,
        "",
      ),
  },
  "llamaswap-nothink": {
    baseUrl: () =>
      (process.env.LLAMASWAP_HOST ?? "http://localhost:8080/v1").replace(
        /\/$/,
        "",
      ),
    extraBody: { chat_template_kwargs: { enable_thinking: false } },
  },
  llamabarn: {
    baseUrl: () =>
      (process.env.LLAMABARN_HOST ?? "http://localhost:2276/v1").replace(
        /\/$/,
        "",
      ),
  },
  "llamabarn-nothink": {
    baseUrl: () =>
      (process.env.LLAMABARN_HOST ?? "http://localhost:2276/v1").replace(
        /\/$/,
        "",
      ),
    extraBody: { chat_template_kwargs: { enable_thinking: false } },
  },
  mlx: {
    baseUrl: () =>
      (process.env.MLX_HOST ?? "http://127.0.0.1:8000/v1").replace(/\/$/, ""),
  },
  "mlx-nothink": {
    baseUrl: () =>
      (process.env.MLX_HOST ?? "http://127.0.0.1:8000/v1").replace(/\/$/, ""),
    extraBody: { enable_thinking: false, reasoning_effort: "none" },
  },
};

const VALID_EFFORTS = new Set<ThinkingEffort>([
  "off",
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export function canonicalizeThinkingEffort(
  effort?: ThinkingEffort,
): ModelThinkingLevel | undefined {
  if (effort === undefined) return undefined;
  return effort === "none" ? "off" : effort;
}

/**
 * Parse `"provider:model[@effort]"` (splitting on the first `:` so Ollama tags
 * like `"ollama:gemma4:26b@off"` round-trip cleanly).
 */
export function parseModelSpecString(raw: string): ModelSpec {
  const trimmed = raw.trim();
  const colonIdx = trimmed.indexOf(":");
  if (colonIdx <= 0 || colonIdx === trimmed.length - 1) {
    throw new Error(`Expected provider:model[@effort], got "${raw}"`);
  }
  const provider = trimmed.slice(0, colonIdx);
  let rest = trimmed.slice(colonIdx + 1);
  let reasoningEffort: ThinkingEffort | undefined;

  const atIdx = rest.lastIndexOf("@");
  if (atIdx !== -1) {
    const suffix = rest.slice(atIdx + 1) as ThinkingEffort;
    if (!VALID_EFFORTS.has(suffix)) {
      throw new Error(
        `Unknown thinking effort "@${suffix}" in "${raw}". Expected one of: off, none, minimal, low, medium, high, xhigh, max.`,
      );
    }
    reasoningEffort = suffix === "none" ? "off" : suffix;
    rest = rest.slice(0, atIdx);
  }
  if (!rest) {
    throw new Error(`Expected model name after "${provider}:" in "${raw}"`);
  }
  return {
    provider,
    name: rest,
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

export function formatModelSpecString(spec: ModelSpec): string {
  const effort = canonicalizeThinkingEffort(spec.reasoningEffort);
  return `${spec.provider}:${spec.name}${effort ? `@${effort}` : ""}`;
}

export interface CatalogModelInfo {
  found: boolean;
  cost: {
    promptTokens: number;
    completionTokens: number;
    cachedInputTokens: number;
    cacheWriteTokens: number;
  } | null;
  contextWindow?: number;
  reasoning?: boolean;
  supportedThinkingLevels: string[];
}

export function getCatalogModelInfo(spec: ModelSpec): CatalogModelInfo {
  const piModels = getPiModels();
  const providerId = spec.provider === "togetherai" ? "together" : spec.provider;
  const found = piModels.getModel(providerId, spec.name);
  if (!found) {
    return {
      found: false,
      cost: null,
      supportedThinkingLevels: [],
    };
  }
  return {
    found: true,
    cost: {
      promptTokens: found.cost.input,
      completionTokens: found.cost.output,
      cachedInputTokens: found.cost.cacheRead,
      cacheWriteTokens: found.cost.cacheWrite,
    },
    contextWindow: found.contextWindow,
    reasoning: found.reasoning,
    supportedThinkingLevels: getSupportedThinkingLevels(found),
  };
}

function defaultClassifiersForProvider(
  providerId: string,
): Partial<Record<ClassifierApi, ProviderClassifier>> | undefined {
  if (providerId === "ollama") {
    return { "typesafe-system-one": typesafeSystemOneApi() };
  }
  if (
    providerId === "local" ||
    providerId === "local-lab" ||
    providerId === "llamacpp" ||
    providerId === "llamaswap"
  ) {
    return { "llama-cpp-classify": llamaCppClassifyApi() };
  }
  return undefined;
}

export function createPiAuthCredentialStore(
  authJsonPath?: string,
): CredentialStore {
  const inner = new InMemoryCredentialStore();
  let loaded = false;
  let loadPromise: Promise<void> | undefined;

  async function ensureLoaded(): Promise<void> {
    if (loaded) return;
    if (!loadPromise) {
      loadPromise = (async () => {
        const agentDir =
          process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
        const candidate = authJsonPath ?? join(agentDir, "auth.json");
        if (!existsSync(candidate)) {
          loaded = true;
          return;
        }
        try {
          const parsed = JSON.parse(readFileSync(candidate, "utf8")) as Record<
            string,
            unknown
          >;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [providerId, entry] of Object.entries(parsed)) {
              if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
                continue;
              }
              const cred = entry as { type?: unknown };
              if (cred.type === "api_key" || cred.type === "oauth") {
                await inner.modify(providerId, async () => cred as Credential);
              }
            }
          }
        } catch {
          // Ignore malformed auth.json
        } finally {
          loaded = true;
        }
      })();
    }
    await loadPromise;
  }

  return {
    async read(providerId: string, options?: AuthOperationOptions) {
      await ensureLoaded();
      return inner.read(providerId, options);
    },
    async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
      await ensureLoaded();
      return inner.list(options);
    },
    async modify(
      providerId: string,
      fn: (current: Credential | undefined) => Promise<Credential | undefined>,
      options?: AuthOperationOptions,
    ) {
      await ensureLoaded();
      return inner.modify(providerId, fn, options);
    },
    async delete(providerId: string, options?: AuthOperationOptions) {
      await ensureLoaded();
      return inner.delete(providerId, options);
    },
  };
}

export function loadPiModelsJsonInto(
  models: MutableModels,
  modelsJsonPath?: string,
): void {
  const agentDir =
    process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  const candidate = modelsJsonPath ?? join(agentDir, "models.json");
  if (!existsSync(candidate)) return;

  try {
    const parsed = JSON.parse(readFileSync(candidate, "utf8")) as {
      providers?: Record<
        string,
        {
          name?: string;
          baseUrl?: string;
          apiKey?: string;
          api?: string;
          headers?: Record<string, string>;
          compat?: OpenAICompletionsCompat;
          models?: Array<{
            id: string;
            type?: "chat" | "classifier";
            api?: string;
            name?: string;
            contextWindow?: number;
            maxTokens?: number;
            reasoning?: boolean;
            input?: ("text" | "image")[];
            cost?: typeof DEFAULT_COST;
          }>;
        }
      >;
    };
    if (!parsed?.providers || typeof parsed.providers !== "object") return;

    for (const [id, cfg] of Object.entries(parsed.providers)) {
      if (!cfg?.baseUrl) continue;
      const baseUrl = cfg.baseUrl.replace(/\/$/, "");
      const apiName = (cfg.api ?? "openai-completions") as
        | "openai-completions"
        | "anthropic-messages"
        | "google-generative-ai";
      const keyRef = cfg.apiKey?.trim();
      const auth =
        keyRef && /^[A-Z0-9_]+$/.test(keyRef) && process.env[keyRef] !== undefined
          ? { apiKey: envApiKeyAuth(`${id} API key`, [keyRef]) }
          : {
              apiKey: {
                name: `${id} API key`,
                resolve: async () => ({
                  source: "explicit" as const,
                  auth: {
                    apiKey:
                      (keyRef ? process.env[keyRef] ?? keyRef : undefined) ||
                      "local-keyless",
                    baseUrl,
                    ...(cfg.headers ? { headers: cfg.headers } : {}),
                  },
                }),
              },
            };

      const declaredModels = (cfg.models ?? []).map((m) =>
        m.type === "classifier"
          ? {
              type: "classifier" as const,
              id: m.id,
              name: m.name ?? m.id,
              api: (m.api ?? "typesafe-system-one") as ClassifierApi,
              provider: id,
              baseUrl,
              input: m.input ?? (["text"] as ("text" | "image")[]),
              cost: m.cost ?? DEFAULT_COST,
              contextWindow: m.contextWindow ?? 131072,
              ...(cfg.headers ? { headers: cfg.headers } : {}),
            }
          : {
              id: m.id,
              name: m.name ?? m.id,
              api: apiName,
              provider: id,
              baseUrl,
              input: m.input ?? (["text", "image"] as ("text" | "image")[]),
              cost: m.cost ?? DEFAULT_COST,
              reasoning: m.reasoning ?? true,
              contextWindow: m.contextWindow ?? 131072,
              maxTokens: m.maxTokens ?? 32768,
              ...(cfg.compat ? { compat: cfg.compat } : {}),
              ...(cfg.headers ? { headers: cfg.headers } : {}),
            },
      );

      const apiImpl =
        apiName === "anthropic-messages"
          ? anthropicMessagesApi()
          : apiName === "google-generative-ai"
            ? googleGenerativeAIApi()
            : openAICompletionsApi();
      const classifiers = defaultClassifiersForProvider(id);

      models.setProvider(
        createProvider({
          id,
          name: cfg.name ?? id,
          baseUrl,
          headers: cfg.headers,
          auth,
          models: declaredModels as Array<PiModel<PiApi> | ClassifierModel<ClassifierApi>>,
          api: apiImpl,
          ...(classifiers ? { classifiers } : {}),
        }),
      );
    }
  } catch {
    // Ignore malformed user models.json
  }
}

let sharedModels: MutableModels | undefined;
const registeredPlugins = new Map<string, PiProvider>();

export function getPiModels(): MutableModels {
  loadEnv();
  if (!sharedModels) {
    sharedModels = builtinModels({
      credentials: createPiAuthCredentialStore(),
      identity: { userAgent: { custom: "umwelten/0.7.1" }, attribution: null },
    });
    loadPiModelsJsonInto(sharedModels);
    for (const p of registeredPlugins.values()) {
      sharedModels.setProvider(p);
    }
  }
  return sharedModels;
}

export function registerPiProvider(provider: PiProvider): void {
  registeredPlugins.set(provider.id, provider);
  getPiModels().setProvider(provider);
}

export interface ResolvedPiInvocationTarget {
  models: MutableModels;
  piModel: PiModel<PiApi>;
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
}

function mergePayloadObjects(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base, ...patch };
  if (
    base.chat_template_kwargs &&
    patch.chat_template_kwargs &&
    typeof base.chat_template_kwargs === "object" &&
    typeof patch.chat_template_kwargs === "object" &&
    !Array.isArray(base.chat_template_kwargs) &&
    !Array.isArray(patch.chat_template_kwargs)
  ) {
    merged.chat_template_kwargs = {
      ...(base.chat_template_kwargs as Record<string, unknown>),
      ...(patch.chat_template_kwargs as Record<string, unknown>),
    };
  }
  return merged;
}

export async function resolvePiModel(
  spec: ModelSpec,
): Promise<ResolvedPiInvocationTarget> {
  loadEnv();
  const piModels = getPiModels();
  const providerId = spec.provider === "togetherai" ? "together" : spec.provider;
  const endpointDefaults = LOCAL_AND_EXCHANGE_ENDPOINTS[providerId];

  if (spec.baseUrl) {
    ensureLocalFetchDispatcher();
    const baseUrl = normalizeOpenAiBaseUrl(spec.baseUrl);
    const mergedExtraBody =
      endpointDefaults?.extraBody || spec.extraBody
        ? mergePayloadObjects(endpointDefaults?.extraBody ?? {}, spec.extraBody ?? {})
        : undefined;
    const cost = spec.costs
      ? {
          input: spec.costs.promptTokens,
          output: spec.costs.completionTokens,
          cacheRead: spec.costs.cachedInputTokens ?? spec.costs.promptTokens,
          cacheWrite: spec.costs.cacheWriteTokens ?? 0,
        }
      : DEFAULT_COST;
    return createAdHocTarget({
      providerId: spec.provider,
      modelId: spec.name,
      baseUrl,
      apiKey: endpointDefaults?.apiKey?.(),
      api: "openai-completions",
      headers: endpointDefaults?.headers?.(),
      extraBody: mergedExtraBody,
      cost,
    });
  }

  const piProvider = piModels.getProvider(providerId);
  if (piProvider) {
    const authCheck = await piModels.checkAuth(providerId);
    if (!authCheck) {
      throw new Error(`No credentials configured for provider "${providerId}"`);
    }
    if (LOCAL_PROVIDERS.has(providerId)) ensureLocalFetchDispatcher();
    const mergedExtraBody =
      endpointDefaults?.extraBody || spec.extraBody
        ? mergePayloadObjects(endpointDefaults?.extraBody ?? {}, spec.extraBody ?? {})
        : undefined;

    const exact = piModels.getModel(providerId, spec.name);
    if (exact) {
      return {
        models: piModels,
        piModel: exact,
        ...(mergedExtraBody ? { extraBody: mergedExtraBody } : {}),
      };
    }

    if (VARIANT_SUFFIX_RE.test(spec.name)) {
      const base = piModels.getModel(
        providerId,
        spec.name.replace(VARIANT_SUFFIX_RE, ""),
      );
      if (base) {
        return {
          models: piModels,
          piModel: { ...base, id: spec.name, name: spec.name },
          ...(mergedExtraBody ? { extraBody: mergedExtraBody } : {}),
        };
      }
    }

    // Unlisted / day-0 model slug on a configured Pi provider
    const resolvedAuth = await piModels.getAuth(providerId);
    const apiKey = resolvedAuth?.auth.apiKey ?? "";
    const baseUrl = (
      resolvedAuth?.auth.baseUrl ??
      piProvider.baseUrl ??
      ""
    ).replace(/\/$/, "");
    const cost = spec.costs
      ? {
          input: spec.costs.promptTokens,
          output: spec.costs.completionTokens,
          cacheRead: spec.costs.cachedInputTokens ?? spec.costs.promptTokens,
          cacheWrite: spec.costs.cacheWriteTokens ?? 0,
        }
      : DEFAULT_COST;
    return createAdHocTarget({
      providerId,
      modelId: spec.name,
      baseUrl,
      apiKey,
      api:
        providerId === "google"
          ? "google-generative-ai"
          : providerId === "anthropic" ||
              providerId === "minimax" ||
              providerId === "minimax-cn"
            ? "anthropic-messages"
            : "openai-completions",
      headers: resolvedAuth?.auth.headers as Record<string, string> | undefined,
      extraBody: mergedExtraBody,
      cost,
    });
  }

  const endpoint = LOCAL_AND_EXCHANGE_ENDPOINTS[spec.provider];
  if (endpoint) {
    ensureLocalFetchDispatcher();
    const headers = endpoint.headers?.();
    const mergedExtraBody =
      endpoint.extraBody || spec.extraBody
        ? mergePayloadObjects(endpoint.extraBody ?? {}, spec.extraBody ?? {})
        : undefined;
    const cost = spec.costs
      ? {
          input: spec.costs.promptTokens,
          output: spec.costs.completionTokens,
          cacheRead: spec.costs.cachedInputTokens ?? spec.costs.promptTokens,
          cacheWrite: spec.costs.cacheWriteTokens ?? 0,
        }
      : DEFAULT_COST;

    return createAdHocTarget({
      providerId: spec.provider,
      modelId: spec.name,
      baseUrl: endpoint.baseUrl(),
      apiKey: endpoint.apiKey?.(),
      api: "openai-completions",
      headers,
      extraBody: mergedExtraBody,
      cost,
    });
  }

  throw new Error(
    `Unsupported provider "${spec.provider}". Configure it in ~/.pi/agent/models.json or use a built-in Pi provider.`,
  );
}

function createAdHocTarget(input: {
  providerId: string;
  modelId: string;
  baseUrl: string;
  apiKey?: string;
  api: "openai-completions" | "google-generative-ai" | "anthropic-messages";
  headers?: Record<string, string>;
  extraBody?: Record<string, unknown>;
  cost?: typeof DEFAULT_COST;
}): ResolvedPiInvocationTarget {
  const piModel: PiModel<typeof input.api> = {
    id: input.modelId,
    name: input.modelId,
    api: input.api,
    provider: input.providerId,
    baseUrl: input.baseUrl,
    input: ["text", "image"],
    cost: input.cost ?? DEFAULT_COST,
    reasoning: true,
    contextWindow: input.api === "google-generative-ai" ? 1048576 : 131072,
    maxTokens: input.api === "anthropic-messages" ? 64000 : 32768,
    ...(input.api === "openai-completions"
      ? {
          compat: {
            supportsUsageInStreaming: true,
            maxTokensField: "max_tokens" as const,
            ...(input.providerId === "openrouter"
              ? { thinkingFormat: "openrouter" as const }
              : {}),
            ...(input.providerId === "mycel"
              ? { cacheControlFormat: "anthropic" as const }
              : {}),
          },
        }
      : {}),
    ...(input.headers ? { headers: input.headers } : {}),
  };

  const apiImpl =
    input.api === "anthropic-messages"
      ? anthropicMessagesApi()
      : input.api === "google-generative-ai"
        ? googleGenerativeAIApi()
        : openAICompletionsApi();

  const models = createModels({
    identity: { userAgent: { custom: "umwelten/0.7.1" }, attribution: null },
  });
  models.setProvider(
    createProvider({
      id: input.providerId,
      name: input.providerId,
      baseUrl: input.baseUrl,
      headers: input.headers,
      auth: {
        apiKey: {
          name: `${input.providerId} API key`,
          resolve: async () => ({
            source: "explicit",
            auth: {
              apiKey: input.apiKey || "local-keyless",
              baseUrl: input.baseUrl,
              ...(input.headers ? { headers: input.headers } : {}),
            },
          }),
        },
      },
      models: [piModel as PiModel<PiApi>],
      api: apiImpl,
    }),
  );

  return {
    models,
    piModel: piModel as PiModel<PiApi>,
    headers: input.headers,
    extraBody: input.extraBody,
  };
}

// ── Local Lab / Ollama / Mycel Default Discovery (Read-Only) ─────────────────

export const DEFAULT_LOCAL_LAB_MODEL = "qwen4-35b-a3b-llamacpp";
export const DEFAULT_OLLAMA_MODEL_PREFERENCE = [
  "inkling-2-mini:latest",
  "gemma4:26b",
  "gemma4:12b",
  "gemma4:31b",
  "gemma4:latest",
  "gpt-oss:latest",
] as const;

export async function probeLocalLabModels(
  baseUrl?: string,
  timeoutMs = 500,
): Promise<string[]> {
  const v1Base = normalizeOpenAiBaseUrl(
    baseUrl ?? process.env.LOCAL_LAB_URL ?? "http://127.0.0.1:8000/v1",
  );
  try {
    const res = await fetch(`${v1Base}/models`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      data?: Array<{ id?: unknown }>;
      models?: Array<{ id?: unknown; name?: unknown }>;
    };
    const ids: string[] = [];
    if (Array.isArray(body?.data)) {
      for (const item of body.data) {
        if (typeof item?.id === "string" && item.id.trim()) {
          ids.push(item.id.trim());
        }
      }
    } else if (Array.isArray(body?.models)) {
      for (const item of body.models) {
        const id = typeof item?.id === "string" ? item.id : item?.name;
        if (typeof id === "string" && id.trim()) {
          ids.push(id.trim());
        }
      }
    }
    return ids;
  } catch {
    return [];
  }
}

export async function probeOllamaModels(
  host?: string,
  timeoutMs = 500,
): Promise<string[]> {
  const base = (host ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434").replace(
    /\/$/,
    "",
  );
  try {
    const res = await fetch(`${base}/api/tags`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as {
      models?: Array<{ name?: unknown; model?: unknown }>;
    };
    if (!Array.isArray(body?.models)) return [];
    const ids: string[] = [];
    for (const item of body.models) {
      const name = typeof item?.name === "string" ? item.name : item?.model;
      if (typeof name === "string" && name.trim() && !/embed/i.test(name)) {
        ids.push(name.trim());
      }
    }
    return ids;
  } catch {
    return [];
  }
}

export function registerOpenAiCompatibleProviderOn(
  models: MutableModels,
  input: {
    providerId: string;
    name?: string;
    baseUrl: string;
    modelIds: string[];
    apiKey?: string;
    headers?: Record<string, string>;
    cacheControlFormat?: "anthropic";
  },
): void {
  if (LOCAL_PROVIDERS.has(input.providerId)) {
    ensureLocalFetchDispatcher();
  }
  const baseUrl = normalizeOpenAiBaseUrl(input.baseUrl);
  const existingProvider = models.getProvider(input.providerId);
  const existingModels = models.getModels(input.providerId);
  const existingClassifiers = models.getModelsOfType(
    "classifier",
    input.providerId,
  );
  const byId = new Map<string, PiModel<PiApi>>();
  for (const m of existingModels) {
    byId.set(m.id, m);
  }
  for (const rawId of input.modelIds) {
    const id = rawId.trim();
    if (!id || byId.has(id)) continue;
    byId.set(id, {
      id,
      name: id,
      api: "openai-completions",
      provider: input.providerId,
      baseUrl,
      input: ["text", "image"],
      cost: DEFAULT_COST,
      reasoning: true,
      contextWindow: 131072,
      maxTokens: 32768,
      compat: {
        supportsUsageInStreaming: true,
        maxTokensField: "max_tokens",
        ...(input.cacheControlFormat
          ? { cacheControlFormat: input.cacheControlFormat }
          : {}),
      },
      ...(input.headers ? { headers: input.headers } : {}),
    } as PiModel<PiApi>);
  }

  const effectiveHeaders = input.headers ?? existingProvider?.headers;
  const classifiers = defaultClassifiersForProvider(input.providerId);
  models.setProvider(
    createProvider({
      id: input.providerId,
      name: input.name ?? existingProvider?.name ?? input.providerId,
      baseUrl,
      ...(effectiveHeaders ? { headers: effectiveHeaders } : {}),
      auth: {
        apiKey: {
          name: `${input.providerId} API key`,
          resolve: async () => ({
            source: "explicit",
            auth: {
              apiKey: input.apiKey || "local-keyless",
              baseUrl,
              ...(effectiveHeaders ? { headers: effectiveHeaders } : {}),
            },
          }),
        },
      },
      models: [...Array.from(byId.values()), ...existingClassifiers],
      api: openAICompletionsApi(),
      ...(classifiers ? { classifiers } : {}),
    }),
  );
}

export async function ensureModelProviderOn(
  models: MutableModels,
  ref: { provider: string; modelId: string },
  options?: {
    localLabUrl?: string;
    ollamaHost?: string;
    mycelUrl?: string;
    mycelApiKey?: string;
  },
): Promise<void> {
  if (models.getModel(ref.provider, ref.modelId)) return;

  if (ref.provider === "mycel") {
    const baseUrl = normalizeOpenAiBaseUrl(
      options?.mycelUrl ?? process.env.MYCEL_URL ?? "https://mycel.thefocus.ai",
    );
    const apiKey = options?.mycelApiKey ?? process.env.MYCEL_API_KEY;
    const endUser =
      process.env.MYCEL_END_USER?.trim() || process.env.USER || "umwelten";
    registerOpenAiCompatibleProviderOn(models, {
      providerId: "mycel",
      name: "Mycel Exchange",
      baseUrl,
      modelIds: Array.from(new Set([ref.modelId, "default"])),
      apiKey,
      headers: { "X-Mycel-End-User": endUser },
      cacheControlFormat: "anthropic",
    });
    return;
  }

  const endpoint = LOCAL_AND_EXCHANGE_ENDPOINTS[ref.provider];
  if (!endpoint) return;

  const baseUrl =
    (ref.provider === "local" || ref.provider === "local-lab") &&
    options?.localLabUrl
      ? normalizeOpenAiBaseUrl(options.localLabUrl)
      : ref.provider === "ollama" && options?.ollamaHost
        ? normalizeOpenAiBaseUrl(options.ollamaHost)
        : endpoint.baseUrl();

  registerOpenAiCompatibleProviderOn(models, {
    providerId: ref.provider,
    baseUrl,
    modelIds: [ref.modelId],
    apiKey: endpoint.apiKey?.(),
    headers: endpoint.headers?.(),
  });
}

export type LocalProviderPreference = "auto" | "local-lab" | "ollama" | "off";

export function isLocalModelsEnabled(
  raw = process.env.UMWELTEN_LOCAL_MODELS,
): boolean {
  const norm = raw?.trim().toLowerCase();
  if (!norm) return true;
  return norm !== "false" && norm !== "0" && norm !== "off" && norm !== "no";
}

export function getLocalProviderPreference(
  raw = process.env.UMWELTEN_LOCAL_PROVIDER,
): LocalProviderPreference {
  const norm = raw?.trim().toLowerCase();
  if (!norm || norm === "auto") return "auto";
  if (norm === "off" || norm === "none" || norm === "false" || norm === "0") {
    return "off";
  }
  if (norm === "ollama") return "ollama";
  if (norm === "local" || norm === "local-lab") return "local-lab";
  return "auto";
}

export interface ResolvedDefaultRuntimeModel {
  provider: string;
  modelId: string;
  source: "explicit" | "env" | "local-lab" | "ollama" | "mycel";
  baseUrl?: string;
}

function pickPreferredOllamaModel(
  available: string[],
  preferredModel?: string,
): string {
  const explicit = preferredModel?.trim();
  if (explicit && available.includes(explicit)) return explicit;
  for (const preferred of DEFAULT_OLLAMA_MODEL_PREFERENCE) {
    if (available.includes(preferred)) return preferred;
  }
  const nonCloud = available.find((m) => !m.endsWith(":cloud"));
  return nonCloud ?? available[0]!;
}

export async function resolveDefaultRuntimeModel(
  models: MutableModels,
  options?: {
    explicitModel?: string | { provider: string; modelId: string };
    probeTimeoutMs?: number;
    localModels?: boolean;
    localProvider?: LocalProviderPreference;
    localLabUrl?: string;
    ollamaHost?: string;
    ollamaModel?: string;
    mycelUrl?: string;
    mycelApiKey?: string;
  },
): Promise<ResolvedDefaultRuntimeModel | undefined> {
  loadEnv();
  const timeoutMs = options?.probeTimeoutMs ?? 500;

  if (options?.explicitModel) {
    const ref =
      typeof options.explicitModel === "string"
        ? (() => {
            const spec = parseModelSpecString(options.explicitModel);
            return { provider: spec.provider, modelId: spec.name };
          })()
        : options.explicitModel;
    await ensureModelProviderOn(models, ref, options);
    return { ...ref, source: "explicit" };
  }

  const envModel = process.env.UMWELTEN_MODEL?.trim();
  if (envModel) {
    const spec = parseModelSpecString(envModel);
    const ref = { provider: spec.provider, modelId: spec.name };
    await ensureModelProviderOn(models, ref, options);
    return { ...ref, source: "env" };
  }

  const localEnabled = options?.localModels ?? isLocalModelsEnabled();
  const localProvider = options?.localProvider ?? getLocalProviderPreference();

  if (localEnabled && (localProvider === "auto" || localProvider === "local-lab")) {
    const localLabBase = normalizeOpenAiBaseUrl(
      options?.localLabUrl ?? process.env.LOCAL_LAB_URL ?? "http://127.0.0.1:8000/v1",
    );
    const labModels = await probeLocalLabModels(localLabBase, timeoutMs);
    if (labModels.length > 0) {
      registerOpenAiCompatibleProviderOn(models, {
        providerId: "local",
        name: "Local Model Lab",
        baseUrl: localLabBase,
        modelIds: labModels,
      });
      const modelId = labModels.includes(DEFAULT_LOCAL_LAB_MODEL)
        ? DEFAULT_LOCAL_LAB_MODEL
        : labModels[0]!;
      return {
        provider: "local",
        modelId,
        source: "local-lab",
        baseUrl: localLabBase,
      };
    }
  }

  if (localEnabled && (localProvider === "auto" || localProvider === "ollama")) {
    const ollamaHost = (
      options?.ollamaHost ??
      process.env.OLLAMA_HOST ??
      "http://127.0.0.1:11434"
    ).replace(/\/$/, "");
    const ollamaModels = await probeOllamaModels(ollamaHost, timeoutMs);
    if (ollamaModels.length > 0) {
      const ollamaBase = normalizeOpenAiBaseUrl(ollamaHost);
      registerOpenAiCompatibleProviderOn(models, {
        providerId: "ollama",
        name: "Ollama (local)",
        baseUrl: ollamaBase,
        modelIds: ollamaModels,
      });
      const modelId = pickPreferredOllamaModel(
        ollamaModels,
        options?.ollamaModel ?? process.env.OLLAMA_MODEL,
      );
      return {
        provider: "ollama",
        modelId,
        source: "ollama",
        baseUrl: ollamaBase,
      };
    }
  }

  const mycelApiKey = (options?.mycelApiKey ?? process.env.MYCEL_API_KEY)?.trim();
  if (mycelApiKey) {
    const mycelBase = normalizeOpenAiBaseUrl(
      options?.mycelUrl ?? process.env.MYCEL_URL ?? "https://mycel.thefocus.ai",
    );
    await ensureModelProviderOn(
      models,
      { provider: "mycel", modelId: "default" },
      options,
    );
    return {
      provider: "mycel",
      modelId: "default",
      source: "mycel",
      baseUrl: mycelBase,
    };
  }

  return undefined;
}

// ── Direct Pi Turn & Constrained-Sampling Execution ──────────────────────────

export function zodOrJsonToSchema(
  schema: z.ZodType | Record<string, unknown>,
): Record<string, unknown> {
  const maybeZod = schema as unknown as { safeParse?: unknown };
  if ("_zod" in schema || typeof maybeZod.safeParse === "function") {
    const js = z.toJSONSchema(schema as unknown as z.ZodType, {
      target: "draft-2020-12",
    }) as Record<string, unknown>;
    const { $schema: _ignored, ...rest } = js;
    return rest;
  }
  return schema as Record<string, unknown>;
}

function toPiTools(
  tools?: Record<string, ExecutableTool>,
  constrained?: boolean,
): PiAiTool[] | undefined {
  if (!tools || Object.keys(tools).length === 0) return undefined;
  return Object.entries(tools).map(([name, def]) => ({
    name,
    description: def.description,
    parameters: zodOrJsonToSchema(def.inputSchema) as unknown as TSchema,
    ...(constrained
      ? { constrainedSampling: { type: "json_schema" as const, strict: "prefer" as const } }
      : {}),
  }));
}

function splitThinkTags(
  text: string,
  existingReasoning?: string,
): { content: string; reasoning?: string } {
  const thinkRe = /<think>([\s\S]*?)<\/think>/gi;
  const extracted: string[] = [];
  const cleaned = text.replace(thinkRe, (_m, inner: string) => {
    if (inner.trim()) extracted.push(inner.trim());
    return "";
  });
  if (extracted.length === 0) return { content: text, reasoning: existingReasoning };
  return {
    content: cleaned.trimStart(),
    reasoning: [existingReasoning, ...extracted].filter(Boolean).join("\n") || undefined,
  };
}

export interface ThinkingStreamResolution {
  streamOptionsPatch: Record<string, unknown>;
  extraPayloadPatch: Record<string, unknown>;
  effectiveEffort: string;
}

const THINKING_BUDGETS: Record<Exclude<ModelThinkingLevel, "off">, number> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 16384,
  max: 16384,
};

function isLocalInvocationTarget(
  piModel: PiModel<PiApi>,
  providerId: string,
): boolean {
  if (LOCAL_PROVIDERS.has(providerId)) return true;
  const url = piModel.baseUrl ?? "";
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(
    url,
  );
}

function usesGoogleDiscreteThinkingLevel(modelId: string): boolean {
  const id = modelId.toLowerCase();
  return (
    /gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id) ||
    /gemini-(?:[4-9]|[1-9]\d)/.test(id) ||
    id === "gemini-flash-latest" ||
    id === "gemini-flash-lite-latest" ||
    /gemma-?4/.test(id)
  );
}

/**
 * Translate a provider-neutral `ThinkingEffort` into raw `models.stream()`
 * options + OpenAI-compatible payload knobs without ever injecting `maxTokens`.
 */
export function resolveThinkingStreamOptions(
  piModel: PiModel<PiApi>,
  providerId: string,
  requested?: ThinkingEffort,
): ThinkingStreamResolution {
  const canonical = canonicalizeThinkingEffort(requested);
  if (canonical === undefined) {
    return {
      streamOptionsPatch: {},
      extraPayloadPatch: {},
      effectiveEffort: "default",
    };
  }

  const isLocal = isLocalInvocationTarget(piModel, providerId);

  const resolveOff = (): ThinkingStreamResolution => {
    if (piModel.api === "google-generative-ai") {
      return {
        streamOptionsPatch: { thinking: { enabled: false } },
        extraPayloadPatch: {},
        effectiveEffort: clampThinkingLevel(piModel, "off"),
      };
    }
    if (piModel.api === "anthropic-messages") {
      return {
        streamOptionsPatch: { thinkingEnabled: false },
        extraPayloadPatch: {},
        effectiveEffort: "off",
      };
    }
    if (
      piModel.api === "openai-responses" ||
      piModel.api === "azure-openai-responses" ||
      piModel.api === "openai-codex-responses"
    ) {
      return {
        streamOptionsPatch: {},
        extraPayloadPatch: {},
        effectiveEffort: "off",
      };
    }
    if (piModel.api === "openai-completions") {
      if (providerId === "ollama") {
        return {
          streamOptionsPatch: {},
          extraPayloadPatch: { think: false, reasoning_effort: "none" },
          effectiveEffort: "off",
        };
      }
      if (providerId === "mlx" || providerId === "mlx-nothink") {
        return {
          streamOptionsPatch: {},
          extraPayloadPatch: { enable_thinking: false, reasoning_effort: "none" },
          effectiveEffort: "off",
        };
      }
      if (isLocal) {
        return {
          streamOptionsPatch: {},
          extraPayloadPatch: { chat_template_kwargs: { enable_thinking: false } },
          effectiveEffort: "off",
        };
      }
      return {
        streamOptionsPatch: {},
        extraPayloadPatch: {},
        effectiveEffort: clampThinkingLevel(piModel, "off"),
      };
    }
    return {
      streamOptionsPatch: {},
      extraPayloadPatch: {},
      effectiveEffort: clampThinkingLevel(piModel, "off"),
    };
  };

  if (canonical === "off") {
    return resolveOff();
  }

  const clamped = isLocal ? canonical : clampThinkingLevel(piModel, canonical);
  if (clamped === "off") {
    return resolveOff();
  }

  if (piModel.api === "google-generative-ai") {
    if (usesGoogleDiscreteThinkingLevel(piModel.id)) {
      const levelMap: Record<
        Exclude<ModelThinkingLevel, "off">,
        GoogleApiThinkingLevel
      > = {
        minimal: "MINIMAL",
        low: "LOW",
        medium: "MEDIUM",
        high: "HIGH",
        xhigh: "HIGH",
        max: "HIGH",
      };
      const level = levelMap[clamped];
      return {
        streamOptionsPatch: { thinking: { enabled: true, level } },
        extraPayloadPatch: {},
        effectiveEffort: level.toLowerCase(),
      };
    }
    return {
      streamOptionsPatch: {
        thinking: { enabled: true, budgetTokens: THINKING_BUDGETS[clamped] },
      },
      extraPayloadPatch: {},
      effectiveEffort: clamped,
    };
  }

  if (piModel.api === "anthropic-messages") {
    const forceAdaptive =
      (piModel.compat as { forceAdaptiveThinking?: boolean } | undefined)
        ?.forceAdaptiveThinking === true;
    if (forceAdaptive) {
      const mapped = piModel.thinkingLevelMap?.[clamped];
      const effort = (
        typeof mapped === "string"
          ? mapped
          : clamped === "minimal"
            ? "low"
            : clamped
      ) as AnthropicEffort;
      return {
        streamOptionsPatch: { thinkingEnabled: true, effort },
        extraPayloadPatch: {},
        effectiveEffort: effort,
      };
    }
    return {
      streamOptionsPatch: {
        thinkingEnabled: true,
        thinkingBudgetTokens: THINKING_BUDGETS[clamped],
      },
      extraPayloadPatch: {},
      effectiveEffort: clamped,
    };
  }

  if (
    piModel.api === "openai-responses" ||
    piModel.api === "azure-openai-responses" ||
    piModel.api === "openai-codex-responses"
  ) {
    return {
      streamOptionsPatch: { reasoningEffort: clamped },
      extraPayloadPatch: {},
      effectiveEffort: clamped,
    };
  }

  if (piModel.api === "openai-completions") {
    if (providerId === "ollama") {
      return {
        streamOptionsPatch: { reasoningEffort: clamped },
        extraPayloadPatch: { think: true, reasoning_effort: clamped },
        effectiveEffort: clamped,
      };
    }
    if (providerId === "mlx" || providerId === "mlx-nothink") {
      return {
        streamOptionsPatch: { reasoningEffort: clamped },
        extraPayloadPatch: { enable_thinking: true, reasoning_effort: clamped },
        effectiveEffort: clamped,
      };
    }
    if (isLocal) {
      return {
        streamOptionsPatch: { reasoningEffort: clamped },
        extraPayloadPatch: { chat_template_kwargs: { enable_thinking: true } },
        effectiveEffort: clamped,
      };
    }
    return {
      streamOptionsPatch: { reasoningEffort: clamped },
      extraPayloadPatch: {},
      effectiveEffort: clamped,
    };
  }

  return {
    streamOptionsPatch: { reasoningEffort: clamped },
    extraPayloadPatch: {},
    effectiveEffort: clamped,
  };
}

/**
 * Preserve provider-reported cost (e.g. OpenRouter `totalFromProvider: true`)
 * instead of clobbering it with `calculateCost()` static catalog rates.
 */
export function extractStepCostUsd(
  piModel: PiModel<PiApi>,
  usage: PiAssistantMessage["usage"],
): number {
  const cost = usage.cost as
    | { total?: number; totalFromProvider?: boolean }
    | undefined;
  if (cost?.totalFromProvider === true && Number.isFinite(cost.total)) {
    return cost.total as number;
  }
  const computed = piCalculateCost(piModel, usage);
  return computed?.total ?? cost?.total ?? 0;
}

export async function runPiTurn(input: RunPiTurnInput): Promise<PiTurnResult> {
  const started = Date.now();
  const target = await resolvePiModel(input.model);
  const thinking = resolveThinkingStreamOptions(
    target.piModel,
    input.model.provider,
    input.model.reasoningEffort,
  );
  const piTools = toPiTools(input.tools);
  const maxSteps = piTools ? (input.maxToolSteps ?? 12) : 1;

  const messages: PiMessage[] = input.messages
    ? [...input.messages]
    : input.prompt !== undefined
      ? [{ role: "user", content: input.prompt, timestamp: Date.now() }]
      : [];

  const toolCalls: ExecutedToolCall[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let reasoningTokens = 0;
  let costUsd = 0;
  let finalText = "";
  let finalReasoning: string | undefined;
  let stopReason: string | undefined;

  for (let step = 0; step < maxSteps; step++) {
    if (input.signal?.aborted) {
      const err =
        input.signal.reason instanceof Error
          ? input.signal.reason
          : new Error("The operation was aborted");
      err.name = "AbortError";
      throw err;
    }

    const piContext: PiContext = {
      ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
      messages,
      ...(piTools ? { tools: piTools } : {}),
    };

    const extraPayload = mergePayloadObjects(
      target.extraBody ?? {},
      thinking.extraPayloadPatch,
    );

    const streamOpts: PiStreamOptions & Record<string, unknown> = {
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      // CRITICAL: Only pass maxTokens when explicitly set by the caller!
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(target.headers ? { headers: target.headers } : {}),
      ...thinking.streamOptionsPatch,
      ...(Object.keys(extraPayload).length > 0
        ? {
            onPayload: (payload: unknown) =>
              payload && typeof payload === "object" && !Array.isArray(payload)
                ? mergePayloadObjects(
                    payload as Record<string, unknown>,
                    extraPayload,
                  )
                : undefined,
          }
        : {}),
    };

    // Always invoke raw models.stream() — never streamSimple(), which clamps maxTokens!
    const eventStream = target.models.stream(target.piModel, piContext, streamOpts);
    let assistantMsg: PiAssistantMessage | undefined;

    for await (const ev of eventStream) {
      if (ev.type === "text_delta") input.onTextDelta?.(ev.delta);
      else if (ev.type === "thinking_delta") input.onReasoningDelta?.(ev.delta);
      else if (ev.type === "error") {
        throw new Error(ev.error.errorMessage || `Stream ended with ${ev.reason}`);
      } else if (ev.type === "done") {
        assistantMsg = ev.message;
      }
    }
    if (!assistantMsg) assistantMsg = await eventStream.result();

    if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
      throw new Error(
        assistantMsg.errorMessage || `Model stopped with ${assistantMsg.stopReason}`,
      );
    }

    stopReason = assistantMsg.stopReason;
    promptTokens += assistantMsg.usage.input ?? 0;
    completionTokens += assistantMsg.usage.output ?? 0;
    cacheReadTokens += assistantMsg.usage.cacheRead ?? 0;
    cacheWriteTokens += assistantMsg.usage.cacheWrite ?? 0;
    costUsd += extractStepCostUsd(target.piModel, assistantMsg.usage);

    messages.push(assistantMsg);

    const rawText = assistantMsg.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    const rawThinking = assistantMsg.content
      .filter((b): b is Extract<typeof b, { type: "thinking" }> => b.type === "thinking")
      .map((b) => b.thinking)
      .join("\n");
    const split =
      input.model.provider === "google"
        ? { content: rawText, reasoning: rawThinking || undefined }
        : splitThinkTags(rawText, rawThinking || undefined);

    const rawUsageReasoning = (assistantMsg.usage as { reasoning?: number }).reasoning;
    reasoningTokens +=
      rawUsageReasoning !== undefined
        ? rawUsageReasoning
        : split.reasoning
          ? Math.ceil(split.reasoning.length / 4)
          : 0;

    finalText = split.content;
    if (split.reasoning) finalReasoning = split.reasoning;

    const pendingCalls = assistantMsg.content.filter(
      (b): b is Extract<typeof b, { type: "toolCall" }> => b.type === "toolCall",
    );
    if (pendingCalls.length === 0 || !input.tools) break;

    for (const tc of pendingCalls) {
      const def = input.tools[tc.name];
      if (!def) {
        const msg = `Tool "${tc.name}" is not registered`;
        toolCalls.push({
          toolCallId: tc.id,
          toolName: tc.name,
          input: tc.arguments,
          output: msg,
          isError: true,
        });
        messages.push({
          role: "toolResult",
          toolCallId: tc.id,
          toolName: tc.name,
          content: [{ type: "text", text: msg }],
          isError: true,
          timestamp: Date.now(),
        });
        continue;
      }

      try {
        const maybeZod = def.inputSchema as unknown as {
          parse?: (v: unknown) => unknown;
        };
        const parsedArgs =
          typeof maybeZod.parse === "function"
            ? maybeZod.parse(tc.arguments ?? {})
            : (tc.arguments ?? {});
        const out = await def.execute(parsedArgs, {
          toolCallId: tc.id,
          abortSignal: input.signal,
        });
        const text = typeof out === "string" ? out : JSON.stringify(out);
        toolCalls.push({
          toolCallId: tc.id,
          toolName: tc.name,
          input: parsedArgs,
          output: out,
          isError: false,
        });
        messages.push({
          role: "toolResult",
          toolCallId: tc.id,
          toolName: tc.name,
          content: [{ type: "text", text }],
          isError: false,
          timestamp: Date.now(),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        toolCalls.push({
          toolCallId: tc.id,
          toolName: tc.name,
          input: tc.arguments,
          output: msg,
          isError: true,
        });
        messages.push({
          role: "toolResult",
          toolCallId: tc.id,
          toolName: tc.name,
          content: [{ type: "text", text: msg }],
          isError: true,
          timestamp: Date.now(),
        });
      }
    }
  }

  return {
    content: finalText,
    ...(finalReasoning ? { reasoning: finalReasoning } : {}),
    messages,
    toolCalls,
    usage: {
      promptTokens,
      completionTokens,
      cacheReadTokens,
      cacheWriteTokens,
      reasoningTokens,
      total: promptTokens + completionTokens + cacheReadTokens + cacheWriteTokens,
    },
    costUsd,
    durationMs: Date.now() - started,
    stopReason,
    effectiveThinkingLevel: thinking.effectiveEffort,
  };
}

function extractFirstJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error(`No valid JSON object in output: ${trimmed.slice(0, 160)}`);
  }
}

export async function runPiStructuredObject<T>(input: {
  model: ModelSpec;
  schema: z.ZodType<T>;
  systemPrompt?: string;
  prompt: string;
  images?: Array<{ data: string; mimeType: string }>;
  messages?: PiMessage[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
}): Promise<{ object: T; rawText: string; turn: PiTurnResult }> {
  const jsonSchema = zodOrJsonToSchema(input.schema);
  let capturedArgs: unknown = undefined;

  const target = await resolvePiModel(input.model);
  const thinking = resolveThinkingStreamOptions(
    target.piModel,
    input.model.provider,
    input.model.reasoningEffort,
  );
  const extraPayload = mergePayloadObjects(
    target.extraBody ?? {},
    thinking.extraPayloadPatch,
  );
  const submitTool: PiAiTool = {
    name: "__structured_output",
    description:
      "Submit the structured JSON object matching the required schema.",
    parameters: jsonSchema as unknown as TSchema,
    constrainedSampling: { type: "json_schema", strict: "prefer" },
  };

  const sys = [
    input.systemPrompt,
    `Return a valid JSON object matching this JSON Schema by calling \`__structured_output\` (or outputting raw JSON):\n${JSON.stringify(jsonSchema)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const started = Date.now();
  const messages: PiMessage[] = input.messages
    ? [...input.messages]
    : input.images && input.images.length > 0
      ? [
          {
            role: "user",
            content: [
              { type: "text", text: input.prompt },
              ...input.images.map((img) => ({
                type: "image" as const,
                data: img.data,
                mimeType: img.mimeType,
              })),
            ],
            timestamp: Date.now(),
          },
        ]
      : [{ role: "user", content: input.prompt, timestamp: Date.now() }];

  const eventStream = target.models.stream(
    target.piModel,
    { systemPrompt: sys, messages, tools: [submitTool] },
    {
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      ...(target.headers ? { headers: target.headers } : {}),
      ...thinking.streamOptionsPatch,
      ...(Object.keys(extraPayload).length > 0
        ? {
            onPayload: (payload: unknown) =>
              payload && typeof payload === "object" && !Array.isArray(payload)
                ? mergePayloadObjects(
                    payload as Record<string, unknown>,
                    extraPayload,
                  )
                : undefined,
          }
        : {}),
    },
  );
  const assistantMsg = await eventStream.result();
  if (assistantMsg.stopReason === "error" || assistantMsg.stopReason === "aborted") {
    throw new Error(
      assistantMsg.errorMessage || `Model stopped with ${assistantMsg.stopReason}`,
    );
  }

  const tc = assistantMsg.content.find(
    (b): b is Extract<typeof b, { type: "toolCall" }> =>
      b.type === "toolCall" && b.name === "__structured_output",
  );
  if (tc) capturedArgs = tc.arguments;

  const rawText = assistantMsg.content
    .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  const candidate =
    capturedArgs !== undefined ? capturedArgs : extractFirstJson(rawText);
  const object = input.schema.parse(candidate);
  const serialized = JSON.stringify(object);
  const stepCostUsd = extractStepCostUsd(target.piModel, assistantMsg.usage);
  const reasoningTokens =
    (assistantMsg.usage as { reasoning?: number }).reasoning ?? 0;

  return {
    object,
    rawText: serialized,
    turn: {
      content: serialized,
      messages: [...messages, assistantMsg],
      toolCalls: [],
      usage: {
        promptTokens: assistantMsg.usage.input ?? 0,
        completionTokens: assistantMsg.usage.output ?? 0,
        cacheReadTokens: assistantMsg.usage.cacheRead ?? 0,
        cacheWriteTokens: assistantMsg.usage.cacheWrite ?? 0,
        reasoningTokens,
        total: assistantMsg.usage.totalTokens ?? 0,
      },
      costUsd: stepCostUsd,
      durationMs: Date.now() - started,
      stopReason: assistantMsg.stopReason,
    },
  };
}

// ── Native Pi Classifier Discovery & Execution ───────────────────────────────

export const DEFAULT_CLASSIFIER_MODEL_PREFERENCE: ReadonlyArray<
  readonly [provider: string, modelId: string]
> = [
  ["openrouter", "cloudflare/clef-flash"],
  ["openrouter", "typesafe/jev-1.14"],
  ["openrouter", "perplexity/pplx-decider-flash-v1.3:free"],
  ["github-copilot", "gpt-6-luna-decisions"],
  ["openai", "gpt-6-luna"],
  ["typesafe", "jev-latest"],
  ["cloudflare-workers-ai", "@cf/cloudflare/clef-flash"],
  ["vercel-ai-gateway", "typesafe-ai/jev-1.14.0"],
];

const LLAMA_CPP_CLASSIFY_PROVIDERS = new Set([
  "local",
  "local-lab",
  "llamacpp",
  "llamaswap",
]);

export async function resolveDefaultClassifierModel(
  models: MutableModels = getPiModels(),
): Promise<
  | {
      provider: string;
      modelId: string;
      model: ClassifierModel<ClassifierApi>;
    }
  | undefined
> {
  loadEnv();
  const available = await models.getAvailableOfType("classifier");
  if (available.length === 0) return undefined;

  for (const [provider, modelId] of DEFAULT_CLASSIFIER_MODEL_PREFERENCE) {
    const match = available.find(
      (m) => m.provider === provider && m.id === modelId,
    );
    if (match) {
      return { provider: match.provider, modelId: match.id, model: match };
    }
  }
  const first = available[0]!;
  return { provider: first.provider, modelId: first.id, model: first };
}

function registerLocalClassifierModelOn(
  models: MutableModels,
  input: {
    providerId: string;
    modelId: string;
    api: ClassifierApi;
    baseUrl: string;
    modelInput: ("text" | "image")[];
    classifiers: Partial<Record<ClassifierApi, ProviderClassifier>>;
  },
): ClassifierModel<ClassifierApi> {
  ensureLocalFetchDispatcher();
  const baseUrl = normalizeOpenAiBaseUrl(input.baseUrl);
  const existingProvider = models.getProvider(input.providerId);
  const existingChatModels = models.getModels(input.providerId);
  const existingClassifiers = models.getModelsOfType(
    "classifier",
    input.providerId,
  );
  const classifierModel: ClassifierModel<ClassifierApi> = {
    type: "classifier",
    id: input.modelId,
    name: input.modelId,
    api: input.api,
    provider: input.providerId,
    baseUrl,
    input: input.modelInput,
    cost: DEFAULT_COST,
    contextWindow: 131072,
  };
  const dedupedClassifiers = [
    ...existingClassifiers.filter((m) => m.id !== input.modelId),
    classifierModel,
  ];

  models.setProvider(
    createProvider({
      id: input.providerId,
      name: existingProvider?.name ?? input.providerId,
      baseUrl,
      ...(existingProvider?.headers ? { headers: existingProvider.headers } : {}),
      auth: existingProvider?.auth ?? {
        apiKey: {
          name: `${input.providerId} API key`,
          resolve: async () => ({
            source: "explicit",
            auth: { apiKey: "local-keyless", baseUrl },
          }),
        },
      },
      models: [...existingChatModels, ...dedupedClassifiers],
      api: openAICompletionsApi(),
      classifiers: input.classifiers,
    }),
  );
  return classifierModel;
}

export async function resolvePiClassifierModel(
  spec: ModelSpec,
  models: MutableModels = getPiModels(),
): Promise<{
  models: MutableModels;
  classifierModel: ClassifierModel<ClassifierApi>;
}> {
  loadEnv();
  const providerId = spec.provider === "togetherai" ? "together" : spec.provider;

  const existing = models.getModelOfType("classifier", providerId, spec.name);
  if (existing) {
    const authCheck = await models.checkAuth(providerId);
    if (!authCheck) {
      throw new Error(`No credentials configured for provider "${providerId}"`);
    }
    if (LOCAL_PROVIDERS.has(providerId)) ensureLocalFetchDispatcher();
    return {
      models,
      classifierModel: spec.baseUrl
        ? { ...existing, baseUrl: normalizeOpenAiBaseUrl(spec.baseUrl) }
        : existing,
    };
  }

  if (providerId === "ollama") {
    const baseUrl =
      spec.baseUrl ?? process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434";
    const classifierModel = registerLocalClassifierModelOn(models, {
      providerId: "ollama",
      modelId: spec.name,
      api: "typesafe-system-one",
      baseUrl,
      modelInput: ["text", "image"],
      classifiers: { "typesafe-system-one": typesafeSystemOneApi() },
    });
    return { models, classifierModel };
  }

  if (LLAMA_CPP_CLASSIFY_PROVIDERS.has(providerId)) {
    const endpoint = LOCAL_AND_EXCHANGE_ENDPOINTS[providerId];
    const baseUrl =
      spec.baseUrl ?? endpoint?.baseUrl() ?? "http://127.0.0.1:8000/v1";
    const classifierModel = registerLocalClassifierModelOn(models, {
      providerId,
      modelId: spec.name,
      api: "llama-cpp-classify",
      baseUrl,
      modelInput: ["text"],
      classifiers: { "llama-cpp-classify": llamaCppClassifyApi() },
    });
    return { models, classifierModel };
  }

  throw new Error(
    `No Pi classifier model registered for "${spec.provider}:${spec.name}"`,
  );
}

export async function runPiClassify(input: {
  model: ModelSpec;
  context: ClassifierContext;
  temperature?: number;
  sessionId?: string;
  signal?: AbortSignal;
  fetch?: ModelsClassifierOptions["fetch"];
  models?: MutableModels;
}): Promise<ClassifierResult> {
  const { models, classifierModel } = await resolvePiClassifierModel(
    input.model,
    input.models,
  );
  return models.classify(classifierModel, input.context, {
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
}
