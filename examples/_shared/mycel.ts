import {
  createProvider,
  type Api as PiApi,
  type Model as PiModel,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { getPiModels, type ModelSpec } from "@umwelten/pi";

const DEFAULT_COST = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
};

export async function listMycelModels(
  apiKey?: string,
  baseUrl?: string,
): Promise<ModelSpec[]> {
  const base = (
    baseUrl ??
    process.env.MYCEL_URL ??
    "http://localhost:7438"
  ).replace(/\/$/, "");
  const res = await fetch(`${base}/v1/models`, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
  });
  const data = (await res.json()) as {
    data?: Array<{
      id: string;
      pricing?: { prompt?: number; completion?: number };
      context_length?: number;
      max_completion_tokens?: number;
    }>;
    error?: unknown;
  };
  if (!res.ok || !Array.isArray(data?.data)) {
    throw new Error(
      `Exchange API error: ${String(data?.error ?? res.statusText ?? "unexpected response format")}`,
    );
  }
  return data.data.map((m) => ({
    provider: "mycel",
    name: m.id,
    contextLength: m.context_length,
    maxOutputTokens: m.max_completion_tokens,
    costs: {
      promptTokens: m.pricing?.prompt ?? 0,
      completionTokens: m.pricing?.completion ?? 0,
    },
  }));
}

function mycelCompletionsApi() {
  const completions = openAICompletionsApi();
  const streamSimple: typeof completions.streamSimple = (model, context, streamOptions) =>
    completions.streamSimple(
      model,
      context,
      streamOptions?.maxTokens
        ? streamOptions
        : {
            ...streamOptions,
            onPayload: async (payload, payloadModel) => {
              const next = ((await streamOptions?.onPayload?.(payload, payloadModel)) ??
                payload) as Record<string, unknown>;
              const { max_tokens: _cap, max_completion_tokens: _cap2, ...rest } = next;
              return rest;
            },
          },
    );
  return { ...completions, streamSimple };
}

export async function registerMycelProviderOn(
  targetModels: MutableModels = getPiModels(),
  options?: {
    apiKey?: string;
    baseUrl?: string;
    endUser?: string;
    extraModelIds?: string[];
  },
): Promise<void> {
  const rawBase = (
    options?.baseUrl ??
    process.env.MYCEL_URL ??
    "http://localhost:7438"
  ).replace(/\/$/, "");
  const baseUrl = rawBase.endsWith("/v1") ? rawBase : `${rawBase}/v1`;
  const apiKey = options?.apiKey ?? process.env.MYCEL_API_KEY;
  const endUser =
    options?.endUser?.trim() ||
    process.env.MYCEL_END_USER?.trim() ||
    process.env.USER ||
    "umwelten-example";

  const headers = { "X-Mycel-End-User": endUser };
  const discovered = new Map<
    string,
    { cost: typeof DEFAULT_COST; contextLength?: number; maxOutputTokens?: number }
  >();
  discovered.set("default", { cost: DEFAULT_COST });
  for (const id of options?.extraModelIds ?? []) {
    discovered.set(id, { cost: DEFAULT_COST });
  }

  if (apiKey || process.env.MYCEL_URL) {
    try {
      const cat = await listMycelModels(apiKey, rawBase);
      for (const entry of cat) {
        discovered.set(entry.name, {
          cost: {
            input: entry.costs?.promptTokens ?? 0,
            output: entry.costs?.completionTokens ?? 0,
            cacheRead: entry.costs?.promptTokens ?? 0,
            cacheWrite: 0,
          },
          contextLength: entry.contextLength,
          maxOutputTokens: entry.maxOutputTokens,
        });
      }
    } catch {
      // Keep seed model IDs when catalogue is temporarily unreachable at boot
    }
  }

  const piModelList: PiModel<"openai-completions">[] = Array.from(
    discovered.entries(),
  ).map(([id, { cost, contextLength, maxOutputTokens }]) => ({
    id,
    name: id,
    api: "openai-completions",
    provider: "mycel",
    baseUrl,
    input: ["text", "image"],
    cost,
    reasoning: true,
    contextWindow: contextLength ?? 0,
    maxTokens: maxOutputTokens ?? 0,
    compat: {
      supportsUsageInStreaming: true,
      maxTokensField: "max_tokens",
      cacheControlFormat: "anthropic",
    },
    headers,
  }));

  targetModels.setProvider(
    createProvider({
      id: "mycel",
      name: "Mycel Exchange",
      baseUrl,
      headers,
      auth: {
        apiKey: {
          name: "Mycel API key",
          resolve: async () => ({
            source: "explicit",
            auth: {
              apiKey: apiKey || "local-keyless",
              baseUrl,
              headers,
            },
          }),
        },
      },
      models: piModelList as PiModel<PiApi>[],
      api: mycelCompletionsApi(),
    }),
  );
}
