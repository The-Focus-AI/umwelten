/**
 * System 1 Classifier-First Beats Handler (`runtime/classifier-beats.ts`)
 *
 * Fast 4-signal native classification (`turn_status`, `topic_shift`, `quality`,
 * `has_open_loops`) + auto intent thread titling:
 *   1. Mycel `/v1/decisions` (`cloudflare/clef-flash` default — 0 output tokens)
 *   2. Native Pi `runPiClassify` when a Pi classifier model is configured
 *   3. Fast calibrated deterministic fallback (`heuristicClassifyBeat`)
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { contentText, type MutableModels } from "@earendil-works/pi-ai";
import {
  getPiModels,
  parseModelSpecString,
  runPiClassify,
  runPiTurn,
  type ClassifierQuestion,
} from "@umwelten/pi";

export type TurnStatus = "finished" | "waiting_on_user" | "waiting_on_agent";
export type BeatQuality = "satisfied" | "partial" | "needs_work";

export interface BeatClassification {
  turnStatus: TurnStatus;
  turnStatusProbs: Record<TurnStatus, number>;
  topicShift: number;
  quality: BeatQuality;
  qualityProbs: Record<BeatQuality, number>;
  hasOpenLoops: number;
  backend: string;
  durationMs: number;
}

export interface BeatQaItem {
  question: string;
  answer: string;
  durationMs: number;
}

export interface ClassifiedBeatItem {
  index: number;
  key: string;
  prompt: string;
  answer: string;
  toolCalls: number;
  status: "running" | "finished";
  answerEntryId?: string;
  error?: string;
  classification?: BeatClassification;
  title?: string;
  qa: BeatQaItem[];
}

export interface RawConversationBeat {
  index: number;
  prompt: string;
  answer: string;
  toolCalls: number;
  answerEntryId?: string;
  status: "running" | "finished";
  error?: string;
}

export const DEFAULT_CLASSIFIER_MODEL = "mycel:cloudflare/clef-flash";
export const DEFAULT_MYCEL_DECISION_MODEL = DEFAULT_CLASSIFIER_MODEL;

export const BEAT_CLASSIFIER_QUESTIONS: Record<string, ClassifierQuestion> = {
  turn_status: {
    type: "choice",
    instructions: "What is the conversation status at the end of this beat?",
    criteria: {
      finished:
        "The assistant completed the ask or the user confirmed/wrapped up; no pending agent work.",
      waiting_on_user:
        "The assistant asked a question, proposed options, or requested confirmation/input from the user.",
      waiting_on_agent:
        "The request is unanswered, errored mid-task, or still awaits an agent reply.",
    },
  },
  topic_shift: {
    type: "bool",
    instructions:
      "Comparing the current beat against the prior beats summary, did the user pivot to a brand-new unrelated topic?",
    criteria: {
      true: "The current user message switches to an unrelated subject (or starts a new task domain).",
      false: "The current beat continues the same task/topic, or is the very first beat.",
    },
  },
  quality: {
    type: "choice",
    instructions:
      "Did the assistant reply accurately and concretely address the user's request with evidence?",
    criteria: {
      satisfied:
        "Directly answered or implemented what was asked with clear output or verification.",
      partial:
        "Moved the task forward but missed part of the request or left minor verification pending.",
      needs_work:
        "Errored, refused unnecessarily, hallucinated, or failed to address the ask.",
    },
  },
  has_open_loops: {
    type: "bool",
    instructions:
      "Are there unresolved follow-ups, failing tests, unverified claims, or explicit next steps still open after this beat?",
    criteria: {
      true: "Concrete follow-up actions, unresolved errors, or unanswered questions remain.",
      false: "Everything requested in this beat is cleanly resolved and verified.",
    },
  },
};

const MYCEL_DECISIONS_WIRE_QUESTIONS = {
  turn_status: {
    type: "choice",
    instructions: BEAT_CLASSIFIER_QUESTIONS.turn_status!.instructions,
    criteria: (
      BEAT_CLASSIFIER_QUESTIONS.turn_status as { criteria: Record<string, string> }
    ).criteria,
  },
  topic_shift: {
    type: "noul",
    instructions: BEAT_CLASSIFIER_QUESTIONS.topic_shift!.instructions,
    criteria: (
      BEAT_CLASSIFIER_QUESTIONS.topic_shift as { criteria: Record<string, string> }
    ).criteria,
  },
  quality: {
    type: "choice",
    instructions: BEAT_CLASSIFIER_QUESTIONS.quality!.instructions,
    criteria: (
      BEAT_CLASSIFIER_QUESTIONS.quality as { criteria: Record<string, string> }
    ).criteria,
  },
  has_open_loops: {
    type: "noul",
    instructions: BEAT_CLASSIFIER_QUESTIONS.has_open_loops!.instructions,
    criteria: (
      BEAT_CLASSIFIER_QUESTIONS.has_open_loops as {
        criteria: Record<string, string>;
      }
    ).criteria,
  },
};

export const INTENT_TITLE_SYSTEM_PROMPT = [
  "Generate a concise 3 to 6 word title summarizing the user's intent for this chat thread.",
  "Output ONLY the title text — no quotes, no markdown, no labels like 'Title:', and no trailing period.",
].join(" ");

export function cleanThreadTitle(raw: string, maxLen = 72): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? "";
  let cleaned = firstLine
    .replace(/^(?:title|topic|subject)\s*:\s*/i, "")
    .replace(/^["'`“”‘’*#_\-\s]+/, "")
    .replace(/["'`“”‘’*_\s.!?;:]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length > maxLen) {
    cleaned = `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }
  return cleaned;
}

export function heuristicIntentTitle(prompt: string): string {
  const cleaned = prompt
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "Untitled thread";
  const firstSentence = cleaned.split(/[.!?\n]/)[0]?.trim() || cleaned;
  const words = firstSentence.split(/\s+/).slice(0, 7).join(" ");
  const normalized = cleanThreadTitle(words, 60);
  return normalized || "Untitled thread";
}

export interface GenerateIntentTitleOptions {
  prompt: string;
  answer?: string;
  model?: string;
  models?: MutableModels;
  mycelUrl?: string;
  mycelApiKey?: string;
  fetch?: typeof fetch;
  getMycelHeaders?: () => Record<string, string>;
}

export interface GeneratedIntentTitle {
  title: string;
  backend: string;
  durationMs: number;
}

/**
 * Summarize a conversation turn's intent into a short thread title using a
 * cheap/fast model, falling back cleanly to `heuristicIntentTitle`.
 */
export async function generateIntentTitle(
  options: GenerateIntentTitleOptions,
): Promise<GeneratedIntentTitle> {
  const t0 = performance.now();
  const promptText = options.prompt.trim();
  if (!promptText) {
    return {
      title: "Untitled thread",
      backend: "heuristic",
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    };
  }

  const rawModel = options.model?.trim();
  if (rawModel && rawModel !== "default") {
    const userContext = [
      `User message:\n${promptText.slice(0, 900)}`,
      ...(options.answer?.trim()
        ? [`Assistant reply:\n${options.answer.trim().slice(0, 600)}`]
        : []),
    ].join("\n\n");

    const mycelBase = (options.mycelUrl ?? "").trim().replace(/\/$/, "");
    const mycelKey = (options.mycelApiKey ?? "").trim();
    if (rawModel.startsWith("mycel:") && mycelBase && mycelKey) {
      try {
        const fn = options.fetch ?? globalThis.fetch;
        const modelName = rawModel.replace(/^mycel:/, "");
        const res = await fn(`${mycelBase}/v1/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${mycelKey}`,
            ...(options.getMycelHeaders?.() ?? {}),
          },
          body: JSON.stringify({
            model: modelName,
            messages: [
              { role: "system", content: INTENT_TITLE_SYSTEM_PROMPT },
              { role: "user", content: userContext },
            ],
            temperature: 0.2,
            max_tokens: 40,
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (res.ok) {
          const payload = (await res.json()) as {
            choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
          };
          const rawContent = payload.choices?.[0]?.message?.content;
          const text =
            typeof rawContent === "string"
              ? rawContent
              : Array.isArray(rawContent)
                ? rawContent.map((p) => p?.text ?? "").join("")
                : "";
          const title = cleanThreadTitle(text);
          if (title) {
            return {
              title,
              backend: rawModel,
              durationMs: Math.max(1, Math.round(performance.now() - t0)),
            };
          }
        }
      } catch {
        // Fall through to registered model or heuristic
      }
    }

    try {
      const parsed = parseModelSpecString(rawModel);
      const registered = options.models?.getModel(parsed.provider, parsed.name);
      if (registered && options.models) {
        const reply = await options.models
          .stream(registered, {
            systemPrompt: INTENT_TITLE_SYSTEM_PROMPT,
            messages: [
              { role: "user", content: userContext, timestamp: Date.now() },
            ],
          })
          .result();
        const title = cleanThreadTitle(contentText(reply.content));
        if (title) {
          return {
            title,
            backend: rawModel,
            durationMs: Math.max(1, Math.round(performance.now() - t0)),
          };
        }
      } else {
        const turn = await runPiTurn({
          model: parsed,
          systemPrompt: INTENT_TITLE_SYSTEM_PROMPT,
          prompt: userContext,
        });
        const title = cleanThreadTitle(turn.content);
        if (title) {
          return {
            title,
            backend: rawModel,
            durationMs: Math.max(1, Math.round(performance.now() - t0)),
          };
        }
      }
    } catch {
      // Fall through cleanly to heuristic title
    }
  }

  return {
    title: heuristicIntentTitle(promptText),
    backend: "heuristic",
    durationMs: Math.max(1, Math.round(performance.now() - t0)),
  };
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

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.byteLength;
    if (total > 256 * 1024) throw new Error("Payload too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function truncateText(text: string, max: number): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
}

function clampProb(v: unknown, fallback = 0): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, Number(n.toFixed(4))));
}

/**
 * Deterministic calibrated System 1 fallback classifier for offline/mock environments.
 */
export function heuristicClassifyBeat(
  beat: ClassifiedBeatItem,
  priorBeats: ClassifiedBeatItem[],
  durationMs = 1,
): BeatClassification {
  const prompt = String(beat.prompt ?? "").toLowerCase();
  const answer = String(beat.answer ?? "").trim();
  const answerLc = answer.toLowerCase();
  const beatErr = String(beat.error ?? "").trim();
  const hasPrior = priorBeats.length > 0;

  const isWaitingUser =
    !beatErr &&
    Boolean(answer) &&
    (/\?[\s"']*$/.test(answer) ||
      /\b(want me to|would you like|should i|which option|let me know if you want|please confirm)\b/i.test(
        answerLc,
      ));

  const priorWords = new Set(
    priorBeats
      .slice(-2)
      .flatMap((p) =>
        String(p.prompt ?? "")
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length >= 4),
      ),
  );
  const curWords = prompt.split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  const overlap = curWords.filter((w) => priorWords.has(w)).length;
  const explicitShift =
    /\b(also|switching topics|different question|unrelated|by the way|next question)\b/i.test(
      prompt,
    );
  const isTopicShift =
    hasPrior &&
    beat.index > 1 &&
    (explicitShift ||
      (priorWords.size >= 3 && curWords.length >= 3 && overlap === 0));

  const hasErrorSignal =
    Boolean(beatErr) ||
    /\b(failed with exit code|unhandled error|exception:|could not find)\b/i.test(
      answerLc,
    );
  const hasPartialSignal =
    !hasErrorSignal &&
    /\b(todo|pending|remaining step|not yet verified|follow-up needed)\b/i.test(
      answerLc,
    );

  const turnStatus: TurnStatus =
    beatErr || !answer
      ? "waiting_on_agent"
      : isWaitingUser
        ? "waiting_on_user"
        : "finished";

  const turnStatusProbs: Record<TurnStatus, number> =
    turnStatus === "finished"
      ? { finished: 0.91, waiting_on_user: 0.05, waiting_on_agent: 0.04 }
      : turnStatus === "waiting_on_user"
        ? { finished: 0.08, waiting_on_user: 0.87, waiting_on_agent: 0.05 }
        : { finished: 0.05, waiting_on_user: 0.06, waiting_on_agent: 0.89 };

  const quality: BeatQuality =
    hasErrorSignal || !answer
      ? "needs_work"
      : hasPartialSignal
        ? "partial"
        : "satisfied";

  const qualityProbs: Record<BeatQuality, number> =
    quality === "satisfied"
      ? { satisfied: 0.9, partial: 0.07, needs_work: 0.03 }
      : quality === "partial"
        ? { satisfied: 0.18, partial: 0.74, needs_work: 0.08 }
        : { satisfied: 0.04, partial: 0.08, needs_work: 0.88 };

  const hasOpenLoops = beatErr
    ? 0.94
    : isWaitingUser || hasPartialSignal
      ? 0.79
      : 0.09;

  return {
    turnStatus,
    turnStatusProbs,
    topicShift: isTopicShift ? 0.84 : 0.08,
    quality,
    qualityProbs,
    hasOpenLoops,
    backend: "calibrated-heuristic",
    durationMs: Math.max(1, Math.round(durationMs)),
  };
}

export interface CreateClassifierBeatsHandlerOptions {
  agentId: string;
  getServerUrl?: () => string | undefined;
  getDefaultConversationId: () => number | undefined;
  getChatModel: () => string;
  /** Optional cheap/fast model spec for generating short intent-based thread titles on beat 1 / topic shift. */
  getTitleModel?: () => string | undefined;
  /** Optional callback invoked whenever a beat produces an auto-generated thread title. */
  onTitleGenerated?: (
    convId: string,
    title: string,
    meta: { beatIndex: number; backend: string },
  ) => void | Promise<void>;
  loadRawBeats?: (requestedConvId?: string) => Promise<{
    conversationId: number | string;
    busy: boolean;
    lastError?: string;
    beats: RawConversationBeat[];
  }>;
  bearerToken?: string;
  decisionModel?: string;
  mycelUrl?: string;
  mycelApiKey?: string;
  getMycelHeaders?: () => Record<string, string>;
  models?: MutableModels;
  fetch?: typeof fetch;
}

export type ClassifierBeatsHandler = ((
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
) => Promise<boolean>) & {
  /** Classify all finished uncached beats (and generate intent titles) for a conversation. */
  classifyConversation: (conversationId?: number | string) => Promise<void>;
};

export function createClassifierBeatsHandler(
  options: CreateClassifierBeatsHandlerOptions,
): ClassifierBeatsHandler {
  const models = options.models ?? getPiModels();
  const mycelUrl = (options.mycelUrl ?? process.env.MYCEL_URL ?? "")
    .trim()
    .replace(/\/$/, "");
  const mycelApiKey = (
    options.mycelApiKey ??
    process.env.MYCEL_API_KEY ??
    ""
  ).trim();
  const configuredDecisionModel = (
    options.decisionModel?.trim() ||
    (mycelUrl && mycelApiKey ? DEFAULT_CLASSIFIER_MODEL : "")
  );

  const classificationCache = new Map<string, BeatClassification>();
  const titleCache = new Map<string, string>();
  const qaCache = new Map<string, BeatQaItem[]>();
  const inflightPromises = new Map<string, Promise<unknown>>();

  const cacheKey = (convId: string, beatKey: string) =>
    `live::${convId}::${beatKey}`;

  async function classifyViaMycelDecisions(
    modelName: string,
    statePayload: Record<string, string | number | boolean>,
  ): Promise<BeatClassification> {
    const t0 = performance.now();
    const fn = options.fetch ?? globalThis.fetch;
    const res = await fn(`${mycelUrl}/v1/decisions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${mycelApiKey}`,
        "x-mycel-end-user": `agent:${options.agentId}`,
        ...(options.getMycelHeaders?.() ?? {}),
      },
      body: JSON.stringify({
        model: modelName,
        state: statePayload,
        questions: MYCEL_DECISIONS_WIRE_QUESTIONS,
      }),
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      throw new Error(`Mycel /v1/decisions HTTP ${res.status}`);
    }
    const raw = (await res.json()) as {
      model?: string;
      answers?: Record<string, any>;
    };
    const ans = raw.answers ?? {};
    const ts = ans.turn_status;
    const shift = ans.topic_shift;
    const qual = ans.quality;
    const open = ans.has_open_loops;
    if (!ts || !qual || shift === undefined || open === undefined) {
      throw new Error("Incomplete /v1/decisions answer payload");
    }
    const turnProbs: Record<TurnStatus, number> = {
      finished: clampProb(ts.probabilities?.finished, 0),
      waiting_on_user: clampProb(ts.probabilities?.waiting_on_user, 0),
      waiting_on_agent: clampProb(ts.probabilities?.waiting_on_agent, 0),
    };
    const qualProbs: Record<BeatQuality, number> = {
      satisfied: clampProb(qual.probabilities?.satisfied, 0),
      partial: clampProb(qual.probabilities?.partial, 0),
      needs_work: clampProb(qual.probabilities?.needs_work, 0),
    };
    return {
      turnStatus: (ts.choice as TurnStatus) || "finished",
      turnStatusProbs: turnProbs,
      topicShift: clampProb(shift.noul ?? shift.probability, 0),
      quality: (qual.choice as BeatQuality) || "satisfied",
      qualityProbs: qualProbs,
      hasOpenLoops: clampProb(open.noul ?? open.probability, 0),
      backend: `mycel:${raw.model || modelName}`,
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    };
  }

  async function classifySingleBeat(
    convId: string,
    beat: ClassifiedBeatItem,
    priorBeats: ClassifiedBeatItem[],
    opts: { force?: boolean; includeTitle?: boolean } = {},
  ): Promise<{ classification: BeatClassification; title?: string }> {
    const ck = cacheKey(convId, beat.key);
    let classification = !opts.force ? classificationCache.get(ck) : undefined;

    if (!classification) {
      const t0 = performance.now();
      const priorSummary = priorBeats
        .slice(-2)
        .map((p) => `Beat #${p.index} user: ${truncateText(p.prompt, 140)}`)
        .join(" | ");
      const statePayload: Record<string, string | number | boolean> = {
        beatIndex: beat.index,
        priorBeatsSummary: priorSummary || "(first beat)",
        prompt: truncateText(beat.prompt, 1200),
        toolCalls: beat.toolCalls,
        answer: truncateText(beat.answer || "(no text reply)", 1500),
        ...(beat.error ? { error: truncateText(beat.error, 400) } : {}),
      };

      if (
        mycelUrl &&
        mycelApiKey &&
        (!configuredDecisionModel || configuredDecisionModel.startsWith("mycel:"))
      ) {
        const modelId = (
          configuredDecisionModel || DEFAULT_CLASSIFIER_MODEL
        ).replace(/^mycel:/, "");
        try {
          classification = await classifyViaMycelDecisions(
            modelId,
            statePayload,
          );
        } catch {
          // Fall through cleanly if offline or server lacks /v1/decisions
        }
      } else if (configuredDecisionModel) {
        try {
          const parsed = parseModelSpecString(configuredDecisionModel);
          const res = await runPiClassify({
            model: parsed,
            models,
            context: {
              state: statePayload,
              questions: BEAT_CLASSIFIER_QUESTIONS,
            },
          });
          if (res.stopReason === "stop") {
            const tsAns = res.answers.turn_status;
            const shiftAns = res.answers.topic_shift;
            const qualAns = res.answers.quality;
            const openAns = res.answers.has_open_loops;
            if (
              tsAns?.type === "choice" &&
              shiftAns?.type === "bool" &&
              qualAns?.type === "choice" &&
              openAns?.type === "bool"
            ) {
              classification = {
                turnStatus: tsAns.choice as TurnStatus,
                turnStatusProbs: tsAns.probabilities as Record<
                  TurnStatus,
                  number
                >,
                topicShift: shiftAns.probability,
                quality: qualAns.choice as BeatQuality,
                qualityProbs: qualAns.probabilities as Record<
                  BeatQuality,
                  number
                >,
                hasOpenLoops: openAns.probability,
                backend: `${configuredDecisionModel} (pi classify)`,
                durationMs: Math.max(1, Math.round(performance.now() - t0)),
              };
            }
          }
        } catch {
          // Fall back to calibrated heuristic below
        }
      }

      if (!classification) {
        classification = heuristicClassifyBeat(
          beat,
          priorBeats,
          performance.now() - t0,
        );
      }
      classificationCache.set(ck, classification);
    }

    let title = titleCache.get(ck);
    if (
      opts.includeTitle &&
      !title &&
      (beat.index === 1 || classification.topicShift >= 0.65)
    ) {
      const generated = await generateIntentTitle({
        prompt: beat.prompt,
        answer: beat.answer,
        model: options.getTitleModel?.(),
        models,
        mycelUrl,
        mycelApiKey,
        fetch: options.fetch,
        getMycelHeaders: options.getMycelHeaders,
      });
      title = generated.title || heuristicIntentTitle(beat.prompt);
      titleCache.set(ck, title);
      if (options.onTitleGenerated) {
        void Promise.resolve(
          options.onTitleGenerated(convId, title, {
            beatIndex: beat.index,
            backend: generated.backend,
          }),
        ).catch(() => {});
      }
    }

    return { classification, title };
  }

  async function loadLiveConversationBeats(
    requestedConvId?: string,
    opts: { autoClassify?: boolean; waitForClassify?: boolean } = {},
  ): Promise<{
    conversationId: number | string;
    busy: boolean;
    lastError?: string;
    beats: ClassifiedBeatItem[];
  }> {
    const targetConv =
      requestedConvId && requestedConvId.trim() && requestedConvId !== "root"
        ? requestedConvId.trim()
        : options.getDefaultConversationId() !== undefined
          ? String(options.getDefaultConversationId())
          : "";

    let convId = targetConv || "root";
    let rawBeats: RawConversationBeat[];
    let busy: boolean;
    let lastError: string | undefined;

    if (options.loadRawBeats) {
      const loaded = await options.loadRawBeats(targetConv || undefined);
      convId = String(loaded.conversationId ?? (targetConv || "root"));
      rawBeats = Array.isArray(loaded.beats) ? loaded.beats : [];
      busy = Boolean(loaded.busy);
      lastError = loaded.lastError;
    } else {
      const baseUrl = options.getServerUrl?.();
      if (!baseUrl) {
        return { conversationId: "root", busy: false, beats: [] };
      }
      const qs = targetConv
        ? `?conversationId=${encodeURIComponent(targetConv)}`
        : "";
      const headers: Record<string, string> = options.bearerToken
        ? { authorization: `Bearer ${options.bearerToken}` }
        : {};

      const [beatsRes, stateRes] = await Promise.all([
        globalThis.fetch(`${baseUrl}/api/beats${qs}`, { headers }),
        globalThis.fetch(`${baseUrl}/api/state${qs}`, { headers }),
      ]);
      if (!beatsRes.ok) {
        throw new Error(`GET /api/beats returned HTTP ${beatsRes.status}`);
      }
      const beatsData = (await beatsRes.json()) as {
        conversationId?: number | string;
        beats?: RawConversationBeat[];
      };
      const stateData = stateRes.ok
        ? ((await stateRes.json().catch(() => ({}))) as {
            busy?: boolean;
            error?: string;
          })
        : {};
      convId = String(beatsData.conversationId ?? (targetConv || "root"));
      rawBeats = Array.isArray(beatsData.beats) ? beatsData.beats : [];
      busy = Boolean(stateData.busy);
      lastError = stateData.error;
    }

    const beats: ClassifiedBeatItem[] = rawBeats.map((b) => {
      const beatKey = b.answerEntryId
        ? `entry-${b.answerEntryId}`
        : b.error
          ? `err-${b.index}`
          : `live-${b.index}`;
      const ck = cacheKey(convId, beatKey);
      return {
        index: b.index,
        key: beatKey,
        prompt: b.prompt,
        answer: b.answer,
        toolCalls: b.toolCalls,
        status: b.status,
        ...(b.answerEntryId ? { answerEntryId: b.answerEntryId } : {}),
        ...(b.error ? { error: b.error } : {}),
        ...(classificationCache.get(ck)
          ? { classification: classificationCache.get(ck) }
          : {}),
        ...(titleCache.get(ck) ? { title: titleCache.get(ck) } : {}),
        qa: qaCache.get(ck) ?? [],
      };
    });

    if (opts.autoClassify !== false) {
      const pending: Promise<unknown>[] = [];
      for (let i = 0; i < beats.length; i++) {
        const b = beats[i]!;
        if (b.status !== "finished" || (!b.answerEntryId && !b.answer && !b.error)) {
          continue;
        }
        const ck = cacheKey(convId, b.key);
        if (classificationCache.has(ck)) continue;
        const existingInflight = inflightPromises.get(ck);
        if (existingInflight) {
          if (opts.waitForClassify) pending.push(existingInflight);
          continue;
        }
        const prior = beats.slice(0, i);
        const p = classifySingleBeat(convId, b, prior, { includeTitle: true })
          .catch(() => {})
          .finally(() => {
            inflightPromises.delete(ck);
          });
        inflightPromises.set(ck, p);
        if (opts.waitForClassify) pending.push(p);
      }
      if (opts.waitForClassify && pending.length > 0) {
        await Promise.allSettled(pending);
      }
    }

    return {
      conversationId: Number.isFinite(Number(convId)) ? Number(convId) : convId,
      busy,
      ...(lastError ? { lastError } : {}),
      beats,
    };
  }

  const handler = (async (req, res, pathname, url) => {
    if (req.method === "GET" && pathname === "/api/clf-beats/config") {
      const mode =
        mycelUrl && mycelApiKey && (!configuredDecisionModel || configuredDecisionModel.startsWith("mycel:"))
          ? "mycel-decisions"
          : configuredDecisionModel
            ? "pi-classify"
            : "heuristic";
      sendJson(res, 200, {
        classifier: {
          model: configuredDecisionModel || "calibrated-heuristic",
          mode,
        },
        questions: BEAT_CLASSIFIER_QUESTIONS,
      });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/clf-beats/live") {
      try {
        const requestedConv = url.searchParams.get("conversationId") ?? undefined;
        const live = await loadLiveConversationBeats(requestedConv);
        sendJson(res, 200, live);
      } catch (err) {
        sendJson(res, 500, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/clf-beats/classify") {
      try {
        const body = await readJsonBody(req);
        const requestedConv =
          body.conversationId !== undefined
            ? String(body.conversationId)
            : typeof body.sessionId === "string"
              ? body.sessionId
              : undefined;
        const force = body.force === true;
        const includeTitle = body.includeTitle !== false;
        const requestedIndices = Array.isArray(body.beatIndices)
          ? new Set(body.beatIndices.map((n) => Number(n)))
          : null;

        const live = await loadLiveConversationBeats(requestedConv, {
          autoClassify: false,
        });
        const convId = String(live.conversationId);
        const beats = live.beats;
        const targets = beats.filter((b) => {
          if (b.status !== "finished") return false;
          if (requestedIndices && !requestedIndices.has(b.index)) return false;
          if (!force && b.classification) return false;
          return true;
        });

        let cursor = 0;
        const workers = Array.from(
          { length: Math.min(3, Math.max(1, targets.length)) },
          async () => {
            while (cursor < targets.length) {
              const target = targets[cursor++]!;
              const idxPos = beats.findIndex((x) => x.index === target.index);
              const prior = idxPos > 0 ? beats.slice(0, idxPos) : [];
              const { classification, title } = await classifySingleBeat(
                convId,
                target,
                prior,
                { force, includeTitle },
              );
              target.classification = classification;
              if (title) target.title = title;
            }
          },
        );
        await Promise.all(workers);

        sendJson(res, 200, {
          conversationId: live.conversationId,
          classifiedCount: targets.length,
          beats,
        });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/clf-beats/ask") {
      try {
        const body = await readJsonBody(req);
        const requestedConv =
          body.conversationId !== undefined
            ? String(body.conversationId)
            : typeof body.sessionId === "string"
              ? body.sessionId
              : undefined;
        const beatIndex = Number(body.beatIndex);
        const question = String(body.question ?? "").trim();
        if (!question || !Number.isFinite(beatIndex)) {
          sendJson(res, 400, { error: "beatIndex and question are required" });
          return true;
        }

        const live = await loadLiveConversationBeats(requestedConv, {
          autoClassify: false,
        });
        const convId = String(live.conversationId);
        const beat = live.beats.find((b) => b.index === beatIndex);
        if (!beat) {
          sendJson(res, 404, { error: `Beat #${beatIndex} not found` });
          return true;
        }

        const t0 = performance.now();
        let answerText = "";
        try {
          const chatModel = options.getChatModel();
          if (!chatModel || chatModel === "default") {
            throw new Error("No chat model configured for side Q&A");
          }
          const turn = await runPiTurn({
            model: parseModelSpecString(chatModel),
            systemPrompt:
              "Answer the user's side question strictly from this conversation beat. Be concise, direct, and grounded only in the observed beat.",
            prompt: [
              `Beat #${beat.index}`,
              `User prompt:\n${beat.prompt}`,
              `Tool calls executed: ${beat.toolCalls}`,
              `Assistant reply:\n${beat.answer}`,
              `Side question: ${question}`,
            ].join("\n\n"),
          });
          answerText = turn.content.trim() || "(no answer)";
        } catch (err) {
          answerText = `Could not run side question: ${err instanceof Error ? err.message : String(err)}`;
        }

        const entry: BeatQaItem = {
          question,
          answer: answerText,
          durationMs: Math.max(1, Math.round(performance.now() - t0)),
        };
        const ck = cacheKey(convId, beat.key);
        const existing = qaCache.get(ck) ?? [];
        existing.push(entry);
        qaCache.set(ck, existing);

        sendJson(res, 200, { beatIndex, answer: entry.answer, qa: existing });
      } catch (err) {
        sendJson(res, 400, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return true;
    }

    return false;
  }) as ClassifierBeatsHandler;

  handler.classifyConversation = async (conversationId?: number | string) => {
    await loadLiveConversationBeats(
      conversationId !== undefined ? String(conversationId) : undefined,
      { autoClassify: true, waitForClassify: true },
    );
  };

  return handler;
}
