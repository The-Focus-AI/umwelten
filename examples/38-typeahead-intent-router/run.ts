/**
 * Lab 38 — Live Type-Ahead Intent Router
 *
 * Starts with a blank centered text box on `@umwelten/substrate` Shell. As you type,
 * a fast native Pi `classify()` router (`openrouter:cloudflare/clef-flash`,
 * `github-copilot:gpt-6-luna-decisions`, `ollama:clef-flash:latest`, or an
 * auto-discovered local Ollama fallback) evaluates which submodel and clarifying
 * question to display live, then streams the response from the selected submodel.
 *
 * Usage:
 *   pnpm exec tsx examples/38-typeahead-intent-router/run.ts --smoke
 *   pnpm exec tsx examples/38-typeahead-intent-router/run.ts
 *   pnpm exec tsx examples/38-typeahead-intent-router/run.ts --decision-model ollama:inkling-2-mini:latest@off
 */

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createProvider, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  createJevBackend,
  createLlmJudgmentBackend,
  JudgmentError,
  type JudgmentQuestions,
} from "@umwelten/evaluation";
import {
  getPiModels,
  loadEnv,
  parseModelSpecString,
  registerPiProvider,
  resolveDefaultClassifierModel,
  resolveDefaultRuntimeModel,
  resolvePiClassifierModel,
  runPiClassify,
  runPiTurn,
  type ClassifierQuestion,
  type ModelSpec,
} from "@umwelten/pi";
import ts from "typescript";
import {
  createShellHandler,
  validateShellComponentSource,
} from "../../packages/substrate/serve/serve-shell.js";

const hereDir = dirname(fileURLToPath(import.meta.url));
const componentsDir = join(hereDir, "components");

const transpile = async (source: string): Promise<string> =>
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;

export type IntentId =
  | "weather"
  | "data_chart"
  | "deep_engineering"
  | "background_subtask"
  | "automation_schedule"
  | "research"
  | "quick_answer";

export interface IntentRoute {
  id: IntentId;
  label: string;
  widget:
    | "weather-card"
    | "svg-chart"
    | "code-blueprint"
    | "worker-monitor"
    | "cron-grid"
    | "research-matrix"
    | "instant-pill";
  accent: string;
  submodel: string;
  mode: string;
  question: string | null;
  chips: string[];
  samplePrompts: string[];
}

export function buildIntentRoutes(
  fastModel: string,
  reasoningModel: string,
): Record<IntentId, IntentRoute> {
  return {
    weather: {
      id: "weather",
      label: "Weather Forecast",
      widget: "weather-card",
      accent: "#0ea5e9",
      submodel: fastModel,
      mode: "live_weather",
      question: "Which forecast window or city?",
      chips: ["Current prompt", "New York", "San Francisco", "Tokyo", "5-Day"],
      samplePrompts: [
        "What's the weather in New York today?",
        "Will it rain in San Francisco this afternoon?",
      ],
    },
    data_chart: {
      id: "data_chart",
      label: "Metrics & Charts",
      widget: "svg-chart",
      accent: "#10b981",
      submodel: fastModel,
      mode: "visualization",
      question: "Chart type and window:",
      chips: ["Line · 7d", "Bar · 7d", "Area · 30d"],
      samplePrompts: [
        "Plot our weekly API p95 latency and request volume over the last 7 days",
        "Graph monthly active users vs revenue as a bar chart",
      ],
    },
    deep_engineering: {
      id: "deep_engineering",
      label: "Deep Engineering",
      widget: "code-blueprint",
      accent: "#2563eb",
      submodel: reasoningModel,
      mode: "reasoning",
      question: "How should the coding agent approach this?",
      chips: ["Plan first", "Edit directly", "Write tests first"],
      samplePrompts: [
        "Refactor the OAuth redirect check in TypeScript to allow RFC 8252 loopback ports",
        "Fix duplicate message bubbles during SSE token streaming",
      ],
    },
    background_subtask: {
      id: "background_subtask",
      label: "Background Subtask",
      widget: "worker-monitor",
      accent: "#f59e0b",
      submodel: reasoningModel,
      mode: "async_subtask",
      question: "Run this asynchronously and alert you when finished?",
      chips: ["Run in background + alert", "Run inline now"],
      samplePrompts: [
        "Run the full integration test suite in the background and alert me when it finishes",
        "Audit all workspace packages for unused exports as a background subtask",
      ],
    },
    automation_schedule: {
      id: "automation_schedule",
      label: "Automation Schedule",
      widget: "cron-grid",
      accent: "#8b5cf6",
      submodel: fastModel,
      mode: "cron",
      question: "How often should this automation run?",
      chips: ["Weekdays at 9am", "Every 6 hours", "Daily at 8am", "On every PR"],
      samplePrompts: [
        "Check open GitHub PRs every weekday morning at 9am and post a summary",
        "Monitor staging health endpoints every 6 hours on a cron schedule",
      ],
    },
    research: {
      id: "research",
      label: "Deep Research",
      widget: "research-matrix",
      accent: "#ec4899",
      submodel: reasoningModel,
      mode: "research",
      question: "What depth of sources do you want?",
      chips: ["Quick 3-bullet brief", "Full primary-source comparison"],
      samplePrompts: [
        "Compare OpenRouter Clef Flash vs Ollama System One latency and calibration",
        "Investigate RFC 9728 vs CIMD metadata requirements in MCP specs",
      ],
    },
    quick_answer: {
      id: "quick_answer",
      label: "Quick Answer",
      widget: "instant-pill",
      accent: "#64748b",
      submodel: fastModel,
      mode: "instant",
      question: null,
      chips: [],
      samplePrompts: [
        "What port does PostgreSQL listen on by default?",
        "How do I list listening TCP ports on macOS with lsof?",
      ],
    },
  };
}

export const INTENT_ROUTES: Record<IntentId, IntentRoute> = buildIntentRoutes(
  "ollama:inkling-2-mini:latest@off",
  "ollama:inkling-2-mini:latest",
);

const ROUTER_CLASSIFIER_QUESTIONS: Record<string, ClassifierQuestion> = {
  intent: {
    type: "choice",
    instructions: "Classify what the user is asking for so we can render the right visual widget and submodel.",
    criteria: {
      weather: "Weather forecast, current temperature, rain/snow, wind, or climate in a city or location.",
      data_chart: "Plotting, graphing, charting metrics, latency trends, revenue, or time-series visualizations.",
      deep_engineering: "Code changes, debugging, refactoring, architecture design, or PR review.",
      background_subtask: "Explicitly asks to audit, run a long test suite, or spin up a background task.",
      automation_schedule: "Wants a recurring cron schedule, daily digest, or periodic monitor.",
      research: "Wants to compare options, investigate docs/APIs, or synthesize sources.",
      quick_answer: "Simple non-weather factual question, quick definition, shell command syntax, or short greeting.",
    },
  },
  needs_clarification: {
    type: "bool",
    instructions: "Would showing an interactive control panel or clarifying prompt improve execution before running?",
    criteria: {
      true: "The request is open-ended, multi-step, visual, or could take different approaches/parameters.",
      false: "The request is direct and unambiguous enough to answer immediately.",
    },
  },
};

const ROUTER_FALLBACK_QUESTIONS = {
  intent: {
    kind: "choice",
    instructions: "Classify what the user is asking for so we can render the right visual widget and submodel.",
    options: {
      weather: "Weather forecast, current temperature, rain/snow, wind, or climate in a city or location.",
      data_chart: "Plotting, graphing, charting metrics, latency trends, revenue, or time-series visualizations.",
      deep_engineering: "Code changes, debugging, refactoring, architecture design, or PR review.",
      background_subtask: "Explicitly asks to audit, run a long test suite, or spin up a background task.",
      automation_schedule: "Wants a recurring cron schedule, daily digest, or periodic monitor.",
      research: "Wants to compare options, investigate docs/APIs, or synthesize sources.",
      quick_answer: "Simple non-weather factual question, quick definition, shell command syntax, or short greeting.",
    },
  },
  needs_clarification: {
    kind: "binary",
    instructions: "Would showing an interactive control panel or clarifying prompt improve execution before running?",
    criteria: {
      true: "The request is open-ended, multi-step, visual, or could take different approaches/parameters.",
      false: "The request is direct and unambiguous enough to answer immediately.",
    },
  },
} as const satisfies JudgmentQuestions;

function formatBackendError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const raw =
    err instanceof JudgmentError && typeof err.details?.raw === "string"
      ? err.details.raw.trim()
      : "";
  let detail = raw;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (typeof parsed.error === "string" && parsed.error.trim()) {
        detail = parsed.error.trim();
      }
    } catch {
      // Keep raw text when not JSON.
    }
  }
  return detail ? `${msg}: ${detail}` : msg;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
  });
  res.end(json);
}

function registerSmokeClassifier(): string {
  registerPiProvider(
    createProvider({
      id: "faux-router-classify",
      auth: {
        apiKey: {
          name: "keyless",
          resolve: async () => ({ source: "explicit", auth: { apiKey: "none" } }),
        },
      },
      models: [
        {
          type: "classifier",
          id: "clef-smoke",
          name: "clef-smoke",
          api: "faux-router-classify",
          provider: "faux-router-classify",
          baseUrl: "http://127.0.0.1:1/v1",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 8192,
        },
      ],
      classifiers: {
        "faux-router-classify": {
          async classify(model, context) {
            const rawText = String((context.state as { text?: unknown }).text ?? "").toLowerCase();
            let best: IntentId = "quick_answer";
            if (/\b(weather|rain|snow|forecast|temperature|sunny|humid)\b/.test(rawText)) best = "weather";
            else if (/\b(plot|graph|chart|latency|metrics|bar chart|sparkline|revenue)\b/.test(rawText)) {
              best = "data_chart";
            } else if (/\b(audit|subtask|background|test suite)\b/.test(rawText)) {
              best = "background_subtask";
            } else if (/\b(every|daily|cron|morning|schedule|monitor)\b/.test(rawText)) {
              best = "automation_schedule";
            } else if (/\b(compare|research|benchmark|docs|investigate)\b/.test(rawText)) {
              best = "research";
            } else if (/\b(refactor|bug|fix|oauth|implement|code|typescript|endpoint)\b/.test(rawText)) {
              best = "deep_engineering";
            }

            const keys = Object.keys(INTENT_ROUTES) as IntentId[];
            const probabilities = Object.fromEntries(
              keys.map((k) => [k, k === best ? 0.82 : 0.03]),
            ) as Record<IntentId, number>;

            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: {
                intent: {
                  type: "choice",
                  choice: best,
                  probabilities,
                  confidence: 0.8,
                },
                needs_clarification: {
                  type: "bool",
                  probability: best === "quick_answer" ? 0.12 : 0.86,
                },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            };
          },
        },
      },
    }),
  );
  return "faux-router-classify:clef-smoke";
}

interface WeatherWidgetPayload {
  location: string;
  tempF: number;
  feelsLikeF: number;
  windMph: number;
  humidity: number;
  condition: string;
  icon: "sun" | "partly" | "cloud" | "rain" | "snow" | "storm";
  hourly: Array<{ hour: string; tempF: number }>;
  source: "open-meteo" | "smoke" | "fallback";
}

function extractCityFromQuery(raw: string): string {
  const q = raw.trim();
  if (!q) return "New York";
  const inMatch =
    /\b(?:in|for|at)\s+([A-Za-z][A-Za-z\s.'-]{1,36}?)(?:\s+(?:today|tonight|tomorrow|this|now|right|forecast|weather|\?)|[?,!.]|$)/i.exec(
      q,
    );
  if (inMatch?.[1]) return inMatch[1].trim();
  if (q.length <= 28 && !/[?]/.test(q) && !/\b(weather|rain|forecast|temp|temperature|today|will)\b/i.test(q)) {
    return q;
  }
  return "New York";
}

function wmoCondition(code: number): {
  condition: string;
  icon: WeatherWidgetPayload["icon"];
} {
  if (code === 0) return { condition: "Clear Sky", icon: "sun" };
  if (code <= 2) return { condition: "Partly Cloudy", icon: "partly" };
  if (code <= 48) return { condition: "Overcast", icon: "cloud" };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { condition: "Rain Showers", icon: "rain" };
  }
  if ((code >= 71 && code <= 77) || (code >= 85 && code <= 86)) {
    return { condition: "Snow", icon: "snow" };
  }
  if (code >= 95) return { condition: "Thunderstorm", icon: "storm" };
  return { condition: "Cloudy", icon: "cloud" };
}

function formatHourTick(iso: string): string {
  const m = /T(\d{2}):/.exec(iso);
  if (!m) return iso.slice(-5);
  const h = Number(m[1]);
  if (h === 0) return "12a";
  if (h < 12) return `${h}a`;
  if (h === 12) return "12p";
  return `${h - 12}p`;
}

async function fetchWeatherWidget(queryText: string, smoke?: boolean): Promise<WeatherWidgetPayload> {
  const city = extractCityFromQuery(queryText);
  if (smoke) {
    return {
      location: `${city}, US`,
      tempF: 54,
      feelsLikeF: 51,
      windMph: 9,
      humidity: 62,
      condition: "Partly Cloudy",
      icon: "partly",
      hourly: [
        { hour: "11a", tempF: 52 },
        { hour: "12p", tempF: 54 },
        { hour: "1p", tempF: 56 },
        { hour: "2p", tempF: 57 },
        { hour: "3p", tempF: 57 },
        { hour: "4p", tempF: 55 },
        { hour: "5p", tempF: 52 },
        { hour: "6p", tempF: 49 },
      ],
      source: "smoke",
    };
  }

  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
      { signal: AbortSignal.timeout(3500) },
    );
    if (!geoRes.ok) throw new Error(`Geocoding HTTP ${geoRes.status}`);
    const geo = (await geoRes.json()) as {
      results?: Array<{ name: string; country_code?: string; latitude: number; longitude: number }>;
    };
    const place = geo.results?.[0];
    if (!place) throw new Error(`No location match for ${city}`);

    const wxRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&hourly=temperature_2m&temperature_unit=fahrenheit&wind_speed_unit=mph&forecast_days=1&timezone=auto`,
      { signal: AbortSignal.timeout(3500) },
    );
    if (!wxRes.ok) throw new Error(`Forecast HTTP ${wxRes.status}`);
    const wx = (await wxRes.json()) as {
      current?: {
        time?: string;
        temperature_2m?: number;
        apparent_temperature?: number;
        relative_humidity_2m?: number;
        weather_code?: number;
        wind_speed_10m?: number;
      };
      hourly?: {
        time?: string[];
        temperature_2m?: number[];
      };
    };
    const cur = wx.current ?? {};
    const times = wx.hourly?.time ?? [];
    const temps = wx.hourly?.temperature_2m ?? [];
    const curHourPrefix = typeof cur.time === "string" ? cur.time.slice(0, 13) : "";
    let startIdx = times.findIndex((t) => curHourPrefix && t >= curHourPrefix);
    if (startIdx < 0) startIdx = 0;
    const hourly = times.slice(startIdx, startIdx + 8).map((t, idx) => ({
      hour: formatHourTick(t),
      tempF: Math.round(temps[startIdx + idx] ?? cur.temperature_2m ?? 60),
    }));
    const wmo = wmoCondition(Number(cur.weather_code ?? 2));
    return {
      location: place.country_code ? `${place.name}, ${place.country_code}` : place.name,
      tempF: Math.round(Number(cur.temperature_2m ?? 60)),
      feelsLikeF: Math.round(Number(cur.apparent_temperature ?? cur.temperature_2m ?? 60)),
      windMph: Math.round(Number(cur.wind_speed_10m ?? 6)),
      humidity: Math.round(Number(cur.relative_humidity_2m ?? 55)),
      condition: wmo.condition,
      icon: wmo.icon,
      hourly,
      source: "open-meteo",
    };
  } catch {
    return {
      location: city,
      tempF: 58,
      feelsLikeF: 56,
      windMph: 8,
      humidity: 58,
      condition: "Partly Cloudy (offline)",
      icon: "partly",
      hourly: [
        { hour: "11a", tempF: 55 },
        { hour: "12p", tempF: 58 },
        { hour: "1p", tempF: 60 },
        { hour: "2p", tempF: 61 },
        { hour: "3p", tempF: 60 },
        { hour: "4p", tempF: 58 },
        { hour: "5p", tempF: 55 },
        { hour: "6p", tempF: 52 },
      ],
      source: "fallback",
    };
  }
}

export async function startTypeAheadRouter(opts: {
  port: number;
  decisionModel?: string;
  fallbackDecisionModel?: string;
  smoke?: boolean;
}) {
  if (!opts.smoke) loadEnv();

  let autoBase = "ollama:inkling-2-mini:latest";
  if (!opts.smoke) {
    const resolved = await resolveDefaultRuntimeModel(getPiModels());
    if (resolved) {
      autoBase = `${resolved.provider}:${resolved.modelId}`;
    }
  }
  const fastSubmodel = `${autoBase}@off`;
  const resolvedFallback = opts.fallbackDecisionModel ?? fastSubmodel;
  const routes = opts.smoke ? INTENT_ROUTES : buildIntentRoutes(fastSubmodel, autoBase);

  let resolvedDecisionModel = opts.decisionModel;
  if (opts.smoke) {
    resolvedDecisionModel = registerSmokeClassifier();
  } else if (!resolvedDecisionModel) {
    const clf = await resolveDefaultClassifierModel(getPiModels());
    resolvedDecisionModel = clf ? `${clf.provider}:${clf.modelId}` : resolvedFallback;
  }

  let classifierMode: "pi-classify" | "mycel" | "llm" = "llm";
  if (opts.smoke) {
    classifierMode = "pi-classify";
  } else if (resolvedDecisionModel.startsWith("mycel:")) {
    classifierMode = "mycel";
  } else {
    try {
      await resolvePiClassifierModel(parseModelSpecString(resolvedDecisionModel));
      classifierMode = "pi-classify";
    } catch {
      classifierMode = "llm";
    }
  }

  let smokeModelSpec: ModelSpec | undefined;
  if (opts.smoke) {
    const faux = fauxProvider({ provider: "faux-router", models: [{ id: "router-smoke" }] });
    faux.setResponses([
      fauxAssistantMessage("Smoke response from routed submodel."),
      fauxAssistantMessage("Smoke response from routed submodel."),
    ]);
    registerPiProvider(faux.provider);
    smokeModelSpec = { provider: "faux-router", name: "router-smoke" };
  }

  let activeNotice: string | undefined;

  async function classifyWithFallback(
    text: string,
    signal: AbortSignal,
  ): Promise<{
    intent: IntentId;
    confidence: number;
    probabilities: Record<IntentId, number>;
    needsClarification: boolean;
    clarificationScore: number;
    label: string;
    durationMs: number;
  }> {
    const t0 = performance.now();

    if (classifierMode === "pi-classify") {
      try {
        const res = await runPiClassify({
          model: parseModelSpecString(resolvedDecisionModel!),
          context: {
            state: { text },
            questions: ROUTER_CLASSIFIER_QUESTIONS,
          },
          signal,
        });
        if (res.stopReason !== "stop") {
          throw new Error(res.errorMessage || `Classify stopped with ${res.stopReason}`);
        }
        const intentAns = res.answers.intent;
        const clarAns = res.answers.needs_clarification;
        if (intentAns?.type !== "choice" || clarAns?.type !== "bool") {
          throw new Error("Classifier returned unexpected answer types");
        }
        const selected = intentAns.choice as IntentId;
        const probs = intentAns.probabilities as Record<IntentId, number>;
        return {
          intent: selected,
          confidence: probs[selected] ?? intentAns.confidence,
          probabilities: probs,
          needsClarification: clarAns.probability >= 0.5,
          clarificationScore: clarAns.probability,
          label: `${resolvedDecisionModel!} (pi classify)`,
          durationMs: performance.now() - t0,
        };
      } catch (err) {
        if (signal.aborted) throw err;
        const summary = formatBackendError(err);
        classifierMode = "llm";
        activeNotice = `${resolvedDecisionModel} unavailable (${summary}); using ${resolvedFallback}`;
        console.warn(`[lab38] ${activeNotice}`);
      }
    }

    const fallbackSpec = classifierMode === "mycel" ? resolvedDecisionModel! : resolvedFallback;
    const backend =
      classifierMode === "mycel"
        ? createJevBackend({
            model: resolvedDecisionModel!.slice("mycel:".length),
            endUser: process.env.MYCEL_END_USER ?? "umwelten-lab38",
          })
        : createLlmJudgmentBackend(parseModelSpecString(fallbackSpec));

    const judged = await backend.judge(
      { state: text, questions: ROUTER_FALLBACK_QUESTIONS },
      { signal },
    );
    const intentAns = judged.answers.intent;
    const clarAns = judged.answers.needs_clarification;
    return {
      intent: intentAns.selected,
      confidence: intentAns.probabilities[intentAns.selected],
      probabilities: intentAns.probabilities,
      needsClarification: clarAns.probabilityTrue >= 0.5,
      clarificationScore: clarAns.probabilityTrue,
      label: fallbackSpec,
      durationMs: judged.metadata.durationMs,
    };
  }

  const shellHandler = createShellHandler({
    prefix: "/shell",
    builtInComponents: [
      {
        id: "workbench-layout",
        config: {
          storageKey: "umw.workbench.lab38.v1",
          leftTitle: "Intent Router",
          defaultLeftCollapsed: true,
          defaultRightCollapsed: false,
          defaultRightWidth: 420,
          hideCenterTabs: true,
        },
      },
    ],
    customComponentsDir: componentsDir,
    transpile,
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    try {
      if (pathname === "/") {
        res.writeHead(302, { Location: "/shell/" });
        res.end();
        return;
      }
      if (await shellHandler(req, res)) return;

      if (req.method === "GET" && pathname === "/api/inventory") {
        const intentCriteria =
          (ROUTER_CLASSIFIER_QUESTIONS.intent as { criteria: Record<string, string> }).criteria;
        sendJson(res, 200, {
          classifier: {
            model: resolvedDecisionModel!,
            mode: classifierMode,
            fallback: resolvedFallback,
          },
          questions: ROUTER_CLASSIFIER_QUESTIONS,
          routes: Object.values(routes).map((r) => ({
            ...r,
            submodel: opts.smoke ? "faux-router:router-smoke" : r.submodel,
            criteria: intentCriteria[r.id] ?? "",
          })),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/widget/weather") {
        const q = url.searchParams.get("q") ?? "New York";
        const weather = await fetchWeatherWidget(q, opts.smoke);
        sendJson(res, 200, weather);
        return;
      }

      if (req.method === "POST" && pathname === "/api/classify") {
        const body = await readJsonBody(req);
        const text = String(body.text ?? "").trim();
        if (!text) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }

        const ac = new AbortController();
        req.on("close", () => ac.abort());

        let classified;
        try {
          classified = await classifyWithFallback(text, ac.signal);
        } catch (err) {
          if (ac.signal.aborted) return;
          throw err;
        }

        const route = routes[classified.intent];
        const routedSubmodel = opts.smoke ? "faux-router:router-smoke" : route.submodel;

        sendJson(res, 200, {
          intent: classified.intent,
          confidence: classified.confidence,
          probabilities: classified.probabilities,
          needsClarification: classified.needsClarification,
          clarificationScore: classified.clarificationScore,
          route: { ...route, submodel: routedSubmodel },
          backend: classified.label,
          durationMs: Math.round(classified.durationMs),
          ...(activeNotice ? { notice: activeNotice } : {}),
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/run") {
        const body = await readJsonBody(req);
        const text = String(body.text ?? "").trim();
        const intentRaw = String(body.intent ?? "quick_answer") as IntentId;
        const clarification = typeof body.clarification === "string" ? body.clarification.trim() : "";
        const route = routes[intentRaw] ?? routes.quick_answer;
        const targetSubmodel = opts.smoke
          ? smokeModelSpec!
          : parseModelSpecString(typeof body.submodel === "string" && body.submodel ? body.submodel : route.submodel);

        if (!text) {
          sendJson(res, 400, { error: "text is required" });
          return;
        }

        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const emit = (event: string, data: unknown) => {
          if (!res.writableEnded) {
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          }
        };

        const ac = new AbortController();
        req.on("close", () => ac.abort());

        emit("status", {
          phase: "streaming",
          label: `Running on ${targetSubmodel.provider}:${targetSubmodel.name}…`,
        });

        let fullText = "";
        try {
          const prompt = clarification
            ? `${text}\n\n[User preference: ${clarification}]`
            : text;
          const turn = await runPiTurn({
            model: targetSubmodel,
            systemPrompt: `You are serving the "${route.label}" (${route.mode}) route. Be concise, direct, and actionable.`,
            prompt,
            signal: ac.signal,
            onTextDelta(delta) {
              fullText += delta;
              emit("delta", { delta, fullText });
            },
          });
          emit("done", {
            reply: turn.content || fullText,
            model: `${targetSubmodel.provider}:${targetSubmodel.name}`,
            durationMs: Math.round(turn.durationMs),
          });
        } catch (err) {
          if (!ac.signal.aborted) {
            emit("error", { message: err instanceof Error ? err.message : String(err) });
          }
        } finally {
          if (!res.writableEnded) res.end();
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!res.headersSent) sendJson(res, 500, { error: message });
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port, "127.0.0.1", resolve));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : opts.port;
  const baseUrl = `http://127.0.0.1:${actualPort}`;

  return {
    baseUrl,
    decisionModel: resolvedDecisionModel!,
    fallbackDecisionModel: resolvedFallback,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function runSmoke(): Promise<void> {
  const app = await startTypeAheadRouter({
    port: 0,
    smoke: true,
  });

  try {
    const shellRes = await fetch(`${app.baseUrl}/shell/`);
    assert.equal(shellRes.status, 200);

    const manifest = (await (await fetch(`${app.baseUrl}/shell/manifest.json`)).json()) as {
      entries: Array<{ id: string }>;
    };
    assert.ok(
      manifest.entries.some((e) => e.id === "workbench-layout"),
      "manifest missing workbench-layout",
    );
    assert.ok(
      manifest.entries.some((e) => e.id === "custom:typeahead-router"),
      "manifest missing custom:typeahead-router",
    );
    assert.ok(
      manifest.entries.some((e) => e.id === "custom:route-inventory"),
      "manifest missing custom:route-inventory",
    );
    console.log("PASS shell serves workbench-layout + typeahead-router + route-inventory manifest");

    const files = (await readdir(componentsDir)).filter((f) => f.endsWith(".js"));
    for (const file of files) {
      const src = await readFile(join(componentsDir, file), "utf8");
      const v = validateShellComponentSource(file, src);
      assert.ok(v.ok, `${file} failed contract validation: ${JSON.stringify(v)}`);
    }
    console.log(`PASS all ${files.length} Lab 38 components pass contract validation`);

    const invRes = await fetch(`${app.baseUrl}/api/inventory`);
    assert.equal(invRes.status, 200);
    const inv = (await invRes.json()) as {
      classifier: { model: string; mode: string; fallback: string };
      routes: Array<IntentRoute & { criteria: string }>;
    };
    assert.ok(inv.classifier.model, "inventory classifier.model must be populated");
    assert.equal(inv.routes.length, 7, "inventory must expose all 7 routes");
    for (const r of inv.routes) {
      assert.ok(r.widget.length > 0, `route ${r.id} missing widget`);
      assert.ok(r.criteria.length > 0, `route ${r.id} missing criteria`);
      assert.ok(r.samplePrompts.length >= 2, `route ${r.id} needs >= 2 samplePrompts`);
    }
    console.log(`PASS /api/inventory returned all ${inv.routes.length} routes (${inv.classifier.model})`);

    const wxRes = await fetch(
      `${app.baseUrl}/api/widget/weather?q=${encodeURIComponent("What's the weather in Tokyo today?")}`,
    );
    assert.equal(wxRes.status, 200);
    const wx = (await wxRes.json()) as WeatherWidgetPayload;
    assert.ok(wx.location.includes("Tokyo"), `expected Tokyo location, got ${wx.location}`);
    assert.ok(typeof wx.tempF === "number" && wx.hourly.length >= 6);
    console.log(`PASS /api/widget/weather returned ${wx.location} (${wx.tempF}F, ${wx.hourly.length}h)`);

    const cw = (await (
      await fetch(`${app.baseUrl}/api/classify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "What's the weather in Seattle today?" }),
      })
    ).json()) as { intent: string; route: IntentRoute };
    assert.equal(cw.intent, "weather");
    assert.equal(cw.route.widget, "weather-card");
    console.log(`PASS classify routed weather prompt -> ${cw.route.widget}`);

    const c1 = (await (
      await fetch(`${app.baseUrl}/api/classify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Refactor the OAuth redirect check in typescript" }),
      })
    ).json()) as {
      intent: string;
      confidence: number;
      route: IntentRoute;
      needsClarification: boolean;
    };
    assert.equal(c1.intent, "deep_engineering");
    assert.ok(c1.confidence > 0.5);
    assert.ok(c1.route.question && c1.route.chips.length > 0);
    console.log(
      `PASS classify routed engineering prompt -> ${c1.route.submodel} (${c1.route.chips.length} chips)`,
    );

    const runRes = await fetch(`${app.baseUrl}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Refactor the OAuth redirect check",
        intent: c1.intent,
        clarification: c1.route.chips[0],
      }),
    });
    assert.equal(runRes.status, 200);
    const sse = await runRes.text();
    assert.ok(sse.includes("event: status") && sse.includes("event: done"));
    console.log("PASS /api/run streamed SSE response from routed submodel");
  } finally {
    await app.close();
  }
}

const isDirectMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectMain) {
  const { values } = parseArgs({
    options: {
      smoke: { type: "boolean", default: false },
      port: { type: "string", default: "7438" },
      "decision-model": { type: "string" },
      "fallback-decision-model": { type: "string" },
    },
  });

  if (values.smoke) {
    runSmoke().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  } else {
    startTypeAheadRouter({
      port: Number(values.port),
      decisionModel: values["decision-model"],
      fallbackDecisionModel: values["fallback-decision-model"],
    }).then((app) => {
      console.log(`Lab 38 Type-Ahead Intent Router running at ${app.baseUrl}/shell/`);
      console.log(`Classifier: ${app.decisionModel} (fallback: ${app.fallbackDecisionModel})`);
      for (const sig of ["SIGINT", "SIGTERM"] as const) {
        process.once(sig, () => void app.close().then(() => process.exit(0)));
      }
    });
  }
}
