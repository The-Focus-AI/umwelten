/**
 * Lab 37 — Fast Session Submodels (`is_over`, `topic_shift`, `auto_title`)
 *
 * Benchmarks fast native Pi `classify()` / System One decision models
 * (`openrouter:cloudflare/clef-flash`, `github-copilot:gpt-6-luna-decisions`,
 * `ollama:clef-flash:latest`, `mycel:cloudflare/clef-flash`, or structured chat fallback)
 * on `is_over` and `topic_shift` in a single shared-state pass, plus a fast chat
 * submodel for `auto_title` generation.
 *
 * Usage:
 *   pnpm exec tsx examples/37-session-submodels/run.ts --smoke
 *   pnpm exec tsx examples/37-session-submodels/run.ts
 *   pnpm exec tsx examples/37-session-submodels/run.ts --decision-model ollama:inkling-2-mini:latest@off --title-model ollama:inkling-2-mini:latest@off
 */

import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createProvider, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
  brierScore,
  createJevBackend,
  createLlmJudgmentBackend,
  createPiClassifyBackend,
  JudgmentError,
  type JudgmentBackend,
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
  runPiTurn,
  type ModelSpec,
} from "@umwelten/pi";
import { SESSION_CASES, type SessionCase } from "./fixtures.js";

export const SESSION_JUDGMENT_QUESTIONS = {
  is_over: {
    kind: "choice",
    instructions: "What is the current turn/conversation status at the end of this transcript?",
    options: {
      finished: "The user thanked/wrapped up or confirmed everything is done; no further action needed.",
      waiting_on_user: "The assistant asked a question, offered options, or requested confirmation from the user.",
      waiting_on_agent: "The user just made a request or asked a question awaiting an agent response.",
    },
  },
  topic_shift: {
    kind: "binary",
    instructions: "Did the final user message introduce a brand-new unrelated topic or explicitly pivot away from the earlier conversation?",
    criteria: {
      true: "The last user turn switches to a different, unrelated subject.",
      false: "The last user turn continues, wraps up, or refines the existing topic (or there is only one turn).",
    },
  },
} as const satisfies JudgmentQuestions;

function formatBackendError(err: unknown): { summary: string; needsPull: boolean } {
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
  const summary = detail ? `${msg}: ${detail}` : msg;
  const needsPull = /not found|format/i.test(summary);
  return { summary, needsPull };
}

async function resolveAutoFastModel(): Promise<string> {
  const resolved = await resolveDefaultRuntimeModel(getPiModels());
  if (resolved) {
    return `${resolved.provider}:${resolved.modelId}@off`;
  }
  return "ollama:inkling-2-mini:latest@off";
}

function registerSmokeClassifyProvider(): ModelSpec {
  registerPiProvider(
    createProvider({
      id: "faux-classify",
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
          api: "faux-classify",
          provider: "faux-classify",
          baseUrl: "http://127.0.0.1:1/v1",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 8192,
        },
      ],
      classifiers: {
        "faux-classify": {
          async classify(model, context) {
            const transcript = String((context.state as { state?: unknown }).state ?? "");
            const matched = SESSION_CASES.find((c) => c.transcript === transcript);
            const expectedOver = matched?.expectedOver ?? "waiting_on_agent";
            const expectedShift = matched?.expectedTopicShift ?? false;

            const overProbs = {
              finished: expectedOver === "finished" ? 0.88 : 0.06,
              waiting_on_user: expectedOver === "waiting_on_user" ? 0.88 : 0.06,
              waiting_on_agent: expectedOver === "waiting_on_agent" ? 0.88 : 0.06,
            };
            const sum = overProbs.finished + overProbs.waiting_on_user + overProbs.waiting_on_agent;
            overProbs[expectedOver] = Number((overProbs[expectedOver] + (1 - sum)).toFixed(4));

            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: {
                is_over: {
                  type: "choice",
                  choice: expectedOver,
                  probabilities: overProbs,
                  confidence: 0.82,
                },
                topic_shift: {
                  type: "bool",
                  probability: expectedShift ? 0.91 : 0.08,
                },
              },
              usage: {
                input: 95,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 95,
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
  return { provider: "faux-classify", name: "clef-smoke" };
}

function createSmokeTitleModel(): ModelSpec {
  const faux = fauxProvider({
    provider: "faux-title",
    models: [{ id: "titler-1" }],
  });
  faux.setResponses(
    SESSION_CASES.map((c) =>
      fauxAssistantMessage(
        `${c.topicKeywords.slice(0, 3).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ")} Summary`,
      ),
    ),
  );
  registerPiProvider(faux.provider);
  return { provider: "faux-title", name: "titler-1" };
}

async function resolveDecisionBackend(
  spec: string,
  smoke: boolean,
): Promise<{
  backend: JudgmentBackend;
  label: string;
  isNativeClassifier: boolean;
}> {
  if (smoke) {
    const model = registerSmokeClassifyProvider();
    return {
      backend: createPiClassifyBackend(model),
      label: "faux-classify:clef-smoke (smoke)",
      isNativeClassifier: true,
    };
  }
  if (spec.startsWith("mycel:")) {
    const model = spec.slice("mycel:".length);
    return {
      backend: createJevBackend({
        model,
        endUser: process.env.MYCEL_END_USER ?? "umwelten-lab37",
      }),
      label: spec,
      isNativeClassifier: false,
    };
  }
  const parsed = parseModelSpecString(spec);
  try {
    await resolvePiClassifierModel(parsed);
    return {
      backend: createPiClassifyBackend(parsed),
      label: `${spec} (pi classify)`,
      isNativeClassifier: true,
    };
  } catch {
    return {
      backend: createLlmJudgmentBackend(parsed),
      label: spec,
      isNativeClassifier: false,
    };
  }
}

async function generateTitle(model: ModelSpec, transcript: string): Promise<{ title: string; ms: number }> {
  const t0 = performance.now();
  const res = await runPiTurn({
    model,
    systemPrompt:
      "Generate a crisp 3 to 6 word conversation title reflecting the latest topic. Output ONLY the plain title, no quotes or trailing punctuation.",
    prompt: transcript,
  });
  const title = res.content.trim().replace(/^["'`]+|["'`.,:;!?]+$/g, "").split(/\r?\n/)[0] ?? "";
  return { title, ms: performance.now() - t0 };
}

export interface Lab37Result {
  backendLabel: string;
  titleModelLabel: string;
  overAccuracy: number;
  shiftAccuracy: number;
  overBrier: number;
  shiftBrier: number;
  avgDecisionMs: number;
  avgTitleMs: number;
  titleWordCompliance: number;
  titleKeywordHitRate: number;
}

export async function runBenchmark(opts: {
  smoke: boolean;
  decisionModel?: string;
  titleModel?: string;
  fallbackDecisionModel?: string;
}): Promise<Lab37Result> {
  if (!opts.smoke) loadEnv();

  const autoFastModel =
    !opts.smoke && (!opts.fallbackDecisionModel || !opts.titleModel || !opts.decisionModel)
      ? await resolveAutoFastModel()
      : undefined;
  const fallbackDecisionModel = opts.fallbackDecisionModel ?? autoFastModel ?? "ollama:inkling-2-mini:latest@off";
  const resolvedTitleModel = opts.titleModel ?? autoFastModel ?? "ollama:inkling-2-mini:latest@off";

  let decisionSpec = opts.decisionModel;
  if (!opts.smoke && !decisionSpec) {
    const nativeClassifier = await resolveDefaultClassifierModel(getPiModels());
    decisionSpec = nativeClassifier
      ? `${nativeClassifier.provider}:${nativeClassifier.modelId}`
      : fallbackDecisionModel;
  }

  let { backend, label: backendLabel, isNativeClassifier } = await resolveDecisionBackend(
    decisionSpec ?? "faux-classify:clef-smoke",
    opts.smoke,
  );
  const titleModelSpec = opts.smoke ? createSmokeTitleModel() : parseModelSpecString(resolvedTitleModel);
  const titleModelLabel = opts.smoke ? "faux-title:titler-1 (smoke)" : resolvedTitleModel;

  let overHits = 0;
  let shiftHits = 0;
  let overBrierSum = 0;
  let shiftBrierSum = 0;
  let decisionMsSum = 0;
  let titleMsSum = 0;
  let wordCompliance = 0;
  let keywordHits = 0;

  const rows: Array<{
    id: string;
    over: string;
    expOver: string;
    pShift: string;
    expShift: boolean;
    title: string;
    decMs: number;
    titMs: number;
  }> = [];

  for (let i = 0; i < SESSION_CASES.length; i++) {
    const c: SessionCase = SESSION_CASES[i]!;
    let judgeRes;
    try {
      judgeRes = await backend.judge({
        state: c.transcript,
        questions: SESSION_JUDGMENT_QUESTIONS,
      });
    } catch (err) {
      if (i === 0 && isNativeClassifier && !opts.smoke) {
        const { summary, needsPull } = formatBackendError(err);
        const pullHint =
          needsPull && backendLabel.startsWith("ollama:")
            ? " Run 'ollama pull clef-flash:latest' for native System One."
            : "";
        console.warn(
          `[lab37] ${backendLabel} unavailable (${summary}).${pullHint} Falling back to ${fallbackDecisionModel}.`,
        );
        isNativeClassifier = false;
        backendLabel = `${fallbackDecisionModel} (fallback)`;
        backend = createLlmJudgmentBackend(parseModelSpecString(fallbackDecisionModel));
        judgeRes = await backend.judge({
          state: c.transcript,
          questions: SESSION_JUDGMENT_QUESTIONS,
        });
      } else {
        throw err;
      }
    }

    const overAns = judgeRes.answers.is_over;
    const shiftAns = judgeRes.answers.topic_shift;
    decisionMsSum += judgeRes.metadata.durationMs;

    const overCorrect = overAns.selected === c.expectedOver;
    if (overCorrect) overHits += 1;

    const overKeys = ["finished", "waiting_on_user", "waiting_on_agent"] as const;
    const overProbs = overKeys.map((k) => overAns.probabilities[k]);
    overBrierSum += brierScore(overProbs, overKeys.indexOf(c.expectedOver));

    const pShift = shiftAns.probabilityTrue;
    const shiftCorrect = (pShift >= 0.5) === c.expectedTopicShift;
    if (shiftCorrect) shiftHits += 1;
    shiftBrierSum += brierScore([1 - pShift, pShift], c.expectedTopicShift ? 1 : 0);

    const { title, ms: titMs } = await generateTitle(titleModelSpec, c.transcript);
    titleMsSum += titMs;

    const words = title.split(/\s+/).filter(Boolean);
    if (words.length >= 2 && words.length <= 7) wordCompliance += 1;
    const lower = title.toLowerCase();
    if (c.topicKeywords.some((kw) => lower.includes(kw.toLowerCase()))) {
      keywordHits += 1;
    }

    rows.push({
      id: c.id,
      over: `${overAns.selected}${overCorrect ? "" : "!"}`,
      expOver: c.expectedOver,
      pShift: pShift.toFixed(2),
      expShift: c.expectedTopicShift,
      title,
      decMs: Math.round(judgeRes.metadata.durationMs),
      titMs: Math.round(titMs),
    });
  }

  const n = SESSION_CASES.length;
  console.log(`\nLab 37 — Fast Session Submodels (${n} transcripts)`);
  console.log(`Decision backend : ${backendLabel}`);
  console.log(`Title submodel   : ${titleModelLabel}\n`);

  for (const r of rows) {
    console.log(
      `${r.id.padEnd(30)} over=${r.over.padEnd(17)} p(shift)=${r.pShift} (exp ${String(r.expShift).padEnd(5)}) ${String(r.decMs).padStart(4)}ms | "${r.title}" (${r.titMs}ms)`,
    );
  }

  const summary: Lab37Result = {
    backendLabel,
    titleModelLabel,
    overAccuracy: overHits / n,
    shiftAccuracy: shiftHits / n,
    overBrier: overBrierSum / n,
    shiftBrier: shiftBrierSum / n,
    avgDecisionMs: decisionMsSum / n,
    avgTitleMs: titleMsSum / n,
    titleWordCompliance: wordCompliance / n,
    titleKeywordHitRate: keywordHits / n,
  };

  console.log("\nScorecard:");
  console.log(
    `  is_over     : ${(summary.overAccuracy * 100).toFixed(0)}% acc · Brier ${summary.overBrier.toFixed(3)} · avg ${Math.round(summary.avgDecisionMs)}ms/transcript`,
  );
  console.log(
    `  topic_shift : ${(summary.shiftAccuracy * 100).toFixed(0)}% acc · Brier ${summary.shiftBrier.toFixed(3)}`,
  );
  console.log(
    `  auto_title  : ${(summary.titleWordCompliance * 100).toFixed(0)}% <=7w · ${(summary.titleKeywordHitRate * 100).toFixed(0)}% keyword hit · avg ${Math.round(summary.avgTitleMs)}ms/title`,
  );

  return summary;
}

const isDirectMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectMain) {
  const { values } = parseArgs({
    options: {
      smoke: { type: "boolean", default: false },
      "decision-model": { type: "string" },
      "fallback-decision-model": { type: "string" },
      "title-model": { type: "string" },
    },
  });

  runBenchmark({
    smoke: values.smoke,
    decisionModel: values["decision-model"],
    fallbackDecisionModel: values["fallback-decision-model"],
    titleModel: values["title-model"],
  })
    .then((res) => {
      if (values.smoke) {
        assert.equal(res.overAccuracy, 1, "smoke is_over accuracy must be 100%");
        assert.equal(res.shiftAccuracy, 1, "smoke topic_shift accuracy must be 100%");
        assert.equal(res.titleWordCompliance, 1, "smoke title word count must be <= 7 words");
        assert.equal(res.titleKeywordHitRate, 1, "smoke title keyword hit rate must be 100%");
        console.log("\nPASS Lab 37 smoke assertions passed");
      }
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
