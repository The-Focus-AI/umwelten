/**
 * Lab 39 — Classifier-First Beats Explorer (Live + Historical Sessions)
 *
 * Recreates `Session & Beats` around fast native Pi `models.classify()`
 * (`openrouter:cloudflare/clef-flash` via `~/.pi/agent/auth.json`) instead of
 * `spec-distill` prose forks:
 *   - Automatic 4-signal classification per finished beat:
 *     `turn_status`, `topic_shift`, `quality`, and `has_open_loops`
 *   - Works across both live `serveAgent` conversations AND historical sessions
 *     from `@umwelten/sessions` (Pi JSONL, Pi Durable, Claude Code, Cursor)
 *   - Zero `spec-distill`: pure classifier pulse + inline SVG beat strip +
 *     optional free-form System 2 side question per beat
 *
 * Usage:
 *   pnpm exec tsx examples/39-classifier-beats/run.ts --smoke
 *   pnpm exec tsx examples/39-classifier-beats/run.ts --workspace . --port 7439
 *   pnpm exec tsx examples/39-classifier-beats/run.ts --decision-model github-copilot:gpt-6-luna-decisions
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { serveAgent, type RunningAgentServer } from "@umwelten/agent";
import {
  createJevBackend,
  createLlmJudgmentBackend,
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
  tool,
  type ClassifierQuestion,
} from "@umwelten/pi";
import { z } from "zod";
import {
  getAdapterRegistry,
  messagesToBeats,
  type ConversationBeat,
  type NormalizedMessage,
  type NormalizedSession,
  type SessionSource,
} from "@umwelten/sessions";
import { validateShellComponentSource } from "../../packages/substrate/serve/serve-shell.js";

const hereDir = dirname(fileURLToPath(import.meta.url));
const componentsDir = join(hereDir, "components");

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

export interface ExplorerBeat {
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

export interface SessionSummaryItem {
  id: string;
  source: SessionSource;
  title: string;
  modified: string;
  messageCount: number;
  projectPath?: string;
  projectName?: string;
  location?: "local" | "cloud";
  gitBranch?: string;
}

export const BEAT_CLASSIFIER_QUESTIONS: Record<string, ClassifierQuestion> = {
  turn_status: {
    type: "choice",
    instructions: "What is the conversation status at the end of this beat?",
    criteria: {
      finished: "The assistant completed the ask or the user confirmed/wrapped up; no pending agent work.",
      waiting_on_user: "The assistant asked a question, proposed options, or requested confirmation/input from the user.",
      waiting_on_agent: "The request is unanswered, errored mid-task, or still awaits an agent reply.",
    },
  },
  topic_shift: {
    type: "bool",
    instructions: "Comparing the current beat against the prior beats summary, did the user pivot to a brand-new unrelated topic?",
    criteria: {
      true: "The current user message switches to an unrelated subject (or starts a new task domain).",
      false: "The current beat continues the same task/topic, or is the very first beat.",
    },
  },
  quality: {
    type: "choice",
    instructions: "Did the assistant reply accurately and concretely address the user's request with evidence?",
    criteria: {
      satisfied: "Directly answered or implemented what was asked with clear output or verification.",
      partial: "Moved the task forward but missed part of the request or left minor verification pending.",
      needs_work: "Errored, refused unnecessarily, hallucinated, or failed to address the ask.",
    },
  },
  has_open_loops: {
    type: "bool",
    instructions: "Are there unresolved follow-ups, failing tests, unverified claims, or explicit next steps still open after this beat?",
    criteria: {
      true: "Concrete follow-up actions, unresolved errors, or unanswered questions remain.",
      false: "Everything requested in this beat is cleanly resolved and verified.",
    },
  },
};

const FALLBACK_JUDGMENT_QUESTIONS = {
  turn_status: {
    kind: "choice",
    instructions: BEAT_CLASSIFIER_QUESTIONS.turn_status.instructions,
    options: (BEAT_CLASSIFIER_QUESTIONS.turn_status as { criteria: Record<string, string> }).criteria,
  },
  topic_shift: {
    kind: "binary",
    instructions: BEAT_CLASSIFIER_QUESTIONS.topic_shift.instructions,
    criteria: (BEAT_CLASSIFIER_QUESTIONS.topic_shift as { criteria: { true: string; false: string } }).criteria,
  },
  quality: {
    kind: "choice",
    instructions: BEAT_CLASSIFIER_QUESTIONS.quality.instructions,
    options: (BEAT_CLASSIFIER_QUESTIONS.quality as { criteria: Record<string, string> }).criteria,
  },
  has_open_loops: {
    kind: "binary",
    instructions: BEAT_CLASSIFIER_QUESTIONS.has_open_loops.instructions,
    criteria: (BEAT_CLASSIFIER_QUESTIONS.has_open_loops as { criteria: { true: string; false: string } }).criteria,
  },
} as const satisfies JudgmentQuestions;

function buildSmokeFixtures(): NormalizedSession[] {
  const now = Date.now();
  const s1Messages: NormalizedMessage[] = [
    {
      id: "s1-u1",
      role: "user",
      content: "Tighten the OAuth redirect check in TypeScript to allow RFC 8252 loopback ephemeral ports.",
      timestamp: new Date(now - 600_000).toISOString(),
    },
    {
      id: "s1-t1",
      role: "tool",
      content: "Edited packages/protocols/src/mcp/client/oauth.ts",
      tool: { name: "edit", duration: 180 },
      timestamp: new Date(now - 590_000).toISOString(),
    },
    {
      id: "s1-a1",
      role: "assistant",
      content:
        "Updated `matchesRedirectUri()` to accept any loopback port on `127.0.0.1` / `[::1]` per RFC 8252 and verified all OAuth unit tests pass (14/14).",
      timestamp: new Date(now - 580_000).toISOString(),
    },
    {
      id: "s1-u2",
      role: "user",
      content: "Should we also cherry-pick that into the release-0.9 branch or wait for main?",
      timestamp: new Date(now - 420_000).toISOString(),
    },
    {
      id: "s1-a2",
      role: "assistant",
      content:
        "Good call — want me to cherry-pick `a831f0c` into `release-0.9` now, or hold until after PR #598 CI finishes?",
      timestamp: new Date(now - 400_000).toISOString(),
    },
    {
      id: "s1-u3",
      role: "user",
      content: "Switching topics: our Fly.io Docker image grew to 1.4 GB. Why is pnpm store ending up in the runtime stage?",
      timestamp: new Date(now - 240_000).toISOString(),
    },
    {
      id: "s1-t3",
      role: "tool",
      content: "Inspected Dockerfile multi-stage layers",
      tool: { name: "read_file", duration: 60 },
      timestamp: new Date(now - 230_000).toISOString(),
    },
    {
      id: "s1-a3",
      role: "assistant",
      content:
        "Your final runner stage runs `COPY --from=builder /app .` before pruning `.pnpm-store`. Add `pnpm deploy --prod /out` in the builder and copy only `/out` into distroless — cuts image size to ~210 MB.",
      timestamp: new Date(now - 220_000).toISOString(),
    },
  ];

  const s2Messages: NormalizedMessage[] = [
    {
      id: "s2-u1",
      role: "user",
      content: "Wire Mycel speech-to-text transcription into the Lab 36 Voice Workbench microphone button.",
      timestamp: new Date(now - 1_200_000).toISOString(),
    },
    {
      id: "s2-t1",
      role: "tool",
      content: "Updated examples/36-threads-voice-workbench/run.ts",
      tool: { name: "edit", duration: 240 },
      timestamp: new Date(now - 1_190_000).toISOString(),
    },
    {
      id: "s2-a1",
      role: "assistant",
      content:
        "Replaced browser `SpeechRecognition` with 16 kHz mono WAV capture posted to `/api/audio/transcribe` (Mycel `/v1/audio/transcriptions`), and passed `pnpm exec tsx examples/36-threads-voice-workbench/run.ts --smoke`.",
      timestamp: new Date(now - 1_180_000).toISOString(),
    },
  ];

  return [
    {
      id: "pi:fixture-oauth-docker",
      source: "pi",
      sourceId: "fixture-oauth-docker",
      projectPath: process.cwd(),
      gitBranch: "main",
      created: new Date(now - 600_000).toISOString(),
      modified: new Date(now - 220_000).toISOString(),
      messages: s1Messages,
      messageCount: s1Messages.length,
      firstPrompt: s1Messages[0]!.content,
    },
    {
      id: "claude-code:fixture-voice-stt",
      source: "claude-code",
      sourceId: "fixture-voice-stt",
      projectPath: process.cwd(),
      gitBranch: "feat/voice",
      created: new Date(now - 1_200_000).toISOString(),
      modified: new Date(now - 1_180_000).toISOString(),
      messages: s2Messages,
      messageCount: s2Messages.length,
      firstPrompt: s2Messages[0]!.content,
    },
  ];
}

function registerSmokeClassifyProvider(): string {
  registerPiProvider(
    createProvider({
      id: "faux-beats-classify",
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
          api: "faux-beats-classify",
          provider: "faux-beats-classify",
          baseUrl: "http://127.0.0.1:1/v1",
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 8192,
        },
      ],
      classifiers: {
        "faux-beats-classify": {
          async classify(model, context) {
            const st = context.state as {
              beatIndex?: number;
              prompt?: string;
              answer?: string;
              error?: string;
              toolCalls?: number;
              priorBeatsSummary?: string;
            };
            const prompt = String(st.prompt ?? "").toLowerCase();
            const answer = String(st.answer ?? "").toLowerCase();
            const beatErr = String(st.error ?? "").trim();
            const idx = Number(st.beatIndex ?? 1);
            const hasPrior = Boolean(String(st.priorBeatsSummary ?? "").trim());

            const isWaitingUser =
              !beatErr &&
              /\b(want me to|which|or hold|should i|confirm)\b|\?$/i.test(answer.trim());
            const isTopicShift =
              hasPrior &&
              idx > 1 &&
              /\b(switching topics|docker|fly\.io|different question|unrelated|recipe)\b/i.test(prompt);
            const hasOpen =
              Boolean(beatErr) ||
              isWaitingUser ||
              /\b(pending|todo|ci finishes|hold until|partial)\b/i.test(answer);

            const turnStatus: TurnStatus = beatErr
              ? "waiting_on_agent"
              : isWaitingUser
                ? "waiting_on_user"
                : answer.trim()
                  ? "finished"
                  : "waiting_on_agent";
            const turnProbs: Record<TurnStatus, number> = {
              finished: turnStatus === "finished" ? 0.9 : 0.05,
              waiting_on_user: turnStatus === "waiting_on_user" ? 0.88 : 0.06,
              waiting_on_agent: turnStatus === "waiting_on_agent" ? 0.88 : 0.05,
            };
            const sumT = turnProbs.finished + turnProbs.waiting_on_user + turnProbs.waiting_on_agent;
            turnProbs[turnStatus] = Number((turnProbs[turnStatus] + (1 - sumT)).toFixed(4));

            const quality: BeatQuality =
              !beatErr && answer.trim() ? "satisfied" : "needs_work";
            const qProbs: Record<BeatQuality, number> = {
              satisfied: quality === "satisfied" ? 0.91 : 0.04,
              partial: 0.06,
              needs_work: quality === "needs_work" ? 0.9 : 0.03,
            };

            return {
              api: model.api,
              provider: model.provider,
              model: model.id,
              answers: {
                turn_status: {
                  type: "choice",
                  choice: turnStatus,
                  probabilities: turnProbs,
                  confidence: 0.84,
                },
                topic_shift: {
                  type: "bool",
                  probability: isTopicShift ? 0.92 : 0.07,
                },
                quality: {
                  type: "choice",
                  choice: quality,
                  probabilities: qProbs,
                  confidence: 0.86,
                },
                has_open_loops: {
                  type: "bool",
                  probability: beatErr ? 0.94 : hasOpen ? 0.81 : 0.09,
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
  return "faux-beats-classify:clef-smoke";
}

function registerSmokeChatModel(): string {
  const faux = fauxProvider({
    provider: "faux-beats-chat",
    models: [{ id: "chat-smoke" }],
  });
  faux.setResponses([
    (_ctx) => fauxAssistantMessage("Updated the OAuth loopback handler and verified all unit tests pass."),
    (_ctx) => fauxAssistantMessage("Docker Image Shrink Guide"),
    (_ctx) => fauxAssistantMessage("Side note: yes, all unit assertions in that beat ran and passed."),
    (_ctx) => fauxAssistantMessage("Live agent reply completed with tests passing."),
    (_ctx) => fauxAssistantMessage("OAuth Loopback Handler Fix"),
    (_ctx) =>
      fauxAssistantMessage([], {
        stopReason: "error",
        errorMessage: "Simulated tool timeout",
      }),
  ]);
  registerPiProvider(faux.provider);
  return "faux-beats-chat:chat-smoke";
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

function truncateText(text: string, max: number): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max - 3)}...`;
}

function conversationBeatToExplorer(b: ConversationBeat): ExplorerBeat {
  const userMsg = b.messages.find((m) => m.role === "user");
  const assistantTexts = b.messages
    .filter((m) => m.role === "assistant" && m.content.trim())
    .map((m) => m.content.trim());
  const fullPrompt = userMsg?.content?.trim() || b.userPreview;
  const fullAnswer = assistantTexts.at(-1) || b.assistantPreview || "";
  const idx = b.index + 1;
  return {
    index: idx,
    key: `beat-${idx}`,
    prompt: fullPrompt,
    answer: fullAnswer,
    toolCalls: b.toolCount,
    status: fullAnswer ? "finished" : "running",
    qa: [],
  };
}

export async function startClassifierBeatsWorkbench(opts: {
  port: number;
  workspaceDir: string;
  decisionModel?: string;
  titleModel?: string;
  model?: string;
  smoke?: boolean;
}) {
  if (!opts.smoke) loadEnv();

  const smokeFixtures = opts.smoke ? buildSmokeFixtures() : [];
  let autoBase = "ollama:inkling-2-mini:latest";
  if (opts.smoke) {
    autoBase = registerSmokeChatModel();
  } else {
    const resolved = await resolveDefaultRuntimeModel(getPiModels());
    if (resolved) autoBase = `${resolved.provider}:${resolved.modelId}`;
  }

  const chatModelSpec = opts.model ?? autoBase;
  const resolvedTitleModel = opts.titleModel ?? (opts.smoke ? autoBase : `${autoBase}@off`);
  const fallbackClassifierSpec = opts.smoke ? autoBase : `${autoBase}@off`;

  let resolvedDecisionModel = opts.decisionModel;
  if (opts.smoke) {
    resolvedDecisionModel = registerSmokeClassifyProvider();
  } else if (!resolvedDecisionModel) {
    const clf = await resolveDefaultClassifierModel(getPiModels());
    resolvedDecisionModel = clf ? `${clf.provider}:${clf.modelId}` : fallbackClassifierSpec;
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

  // Per-session caches keyed by `${source}::${sessionId}::${beatKey}`
  const classificationCache = new Map<string, BeatClassification>();
  const titleCache = new Map<string, string>();
  const qaCache = new Map<string, BeatQaItem[]>();
  const inflightLiveKeys = new Set<string>();
  let srv!: RunningAgentServer;

  // Server-side historical session catalog cache (prevents re-scanning disk on every keystroke/filter)
  const SESSION_CATALOG_TTL_MS = 30_000;
  let catalogCache: { items: SessionSummaryItem[]; loadedAt: number } | null = null;
  let catalogInflight: Promise<{ items: SessionSummaryItem[]; loadedAt: number }> | null = null;
  const normalizedWorkspaceDir = resolve(opts.workspaceDir).replace(/\/$/, "");

  function matchesWorkspace(projectPath: string | undefined): boolean {
    if (!projectPath) return false;
    const norm = resolve(projectPath).replace(/\/$/, "");
    return norm === normalizedWorkspaceDir || norm.startsWith(`${normalizedWorkspaceDir}/`);
  }

  async function getSessionCatalog(
    forceRefresh = false,
  ): Promise<{ items: SessionSummaryItem[]; loadedAt: number }> {
    if (!forceRefresh && catalogCache && Date.now() - catalogCache.loadedAt < SESSION_CATALOG_TTL_MS) {
      return catalogCache;
    }
    if (!forceRefresh && catalogInflight) {
      return catalogInflight;
    }

    const loadPromise = (async () => {
      const registry = getAdapterRegistry();
      const bySource = await registry.discoverAllSessions({ limit: 250 });
      const items: SessionSummaryItem[] = [];
      for (const [src, result] of bySource.entries()) {
        for (const entry of result.sessions) {
          items.push({
            id: entry.id,
            source: src,
            title: truncateText(entry.firstPrompt || entry.sourceId, 90),
            modified: entry.modified,
            messageCount: entry.messageCount,
            projectPath: entry.projectPath,
            projectName: entry.projectPath ? basename(entry.projectPath) : undefined,
            location: entry.location ?? "local",
            gitBranch: entry.gitBranch,
          });
        }
      }
      items.sort((a, b) => (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0));
      const snap = { items, loadedAt: Date.now() };
      catalogCache = snap;
      return snap;
    })();

    catalogInflight = loadPromise;
    try {
      return await loadPromise;
    } finally {
      if (catalogInflight === loadPromise) {
        catalogInflight = null;
      }
    }
  }

  function cacheKey(source: string, sessionId: string, beatKey: string): string {
    return `${source}::${sessionId}::${beatKey}`;
  }

  async function classifyBeat(
    source: string,
    sessionId: string,
    beat: ExplorerBeat,
    priorBeats: ExplorerBeat[],
    options: { force?: boolean; includeTitle?: boolean } = {},
  ): Promise<{ classification: BeatClassification; title?: string }> {
    const key = cacheKey(source, sessionId, beat.key);
    let classification: BeatClassification | undefined = !options.force
      ? classificationCache.get(key)
      : undefined;

    const priorSummary = priorBeats
      .slice(-2)
      .map((p) => `Beat #${p.index} user: ${truncateText(p.prompt, 140)}`)
      .join(" | ");

    if (!classification) {
      const statePayload = {
        beatIndex: beat.index,
        priorBeatsSummary: priorSummary || "(first beat)",
        prompt: truncateText(beat.prompt, 1200),
        toolCalls: beat.toolCalls,
        answer: truncateText(beat.answer || "(no text reply)", 1500),
        ...(beat.error ? { error: truncateText(beat.error, 400) } : {}),
      };
      const t0 = performance.now();

      if (classifierMode === "pi-classify") {
        try {
          const res = await runPiClassify({
            model: parseModelSpecString(resolvedDecisionModel!),
            context: {
              state: statePayload,
              questions: BEAT_CLASSIFIER_QUESTIONS,
            },
          });
          if (res.stopReason !== "stop") {
            throw new Error(res.errorMessage || `Classify stopped with ${res.stopReason}`);
          }
          const tsAns = res.answers.turn_status;
          const shiftAns = res.answers.topic_shift;
          const qualAns = res.answers.quality;
          const openAns = res.answers.has_open_loops;
          if (
            tsAns?.type !== "choice" ||
            shiftAns?.type !== "bool" ||
            qualAns?.type !== "choice" ||
            openAns?.type !== "bool"
          ) {
            throw new Error("Unexpected classifier answer shape");
          }
          classification = {
            turnStatus: tsAns.choice as TurnStatus,
            turnStatusProbs: tsAns.probabilities as Record<TurnStatus, number>,
            topicShift: shiftAns.probability,
            quality: qualAns.choice as BeatQuality,
            qualityProbs: qualAns.probabilities as Record<BeatQuality, number>,
            hasOpenLoops: openAns.probability,
            backend: `${resolvedDecisionModel!} (pi classify)`,
            durationMs: Math.round(performance.now() - t0),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[lab39] ${resolvedDecisionModel} unavailable (${msg}); falling back to ${fallbackClassifierSpec}`);
          classifierMode = "llm";
        }
      }

      if (!classification) {
        const backend =
          classifierMode === "mycel"
            ? createJevBackend({
                model: resolvedDecisionModel!.slice("mycel:".length),
                endUser: process.env.MYCEL_END_USER ?? "umwelten-lab39",
              })
            : createLlmJudgmentBackend(parseModelSpecString(fallbackClassifierSpec));
        const res = await backend.judge({
          state: statePayload,
          questions: FALLBACK_JUDGMENT_QUESTIONS,
        });
        classification = {
          turnStatus: res.answers.turn_status.selected as TurnStatus,
          turnStatusProbs: res.answers.turn_status.probabilities as Record<TurnStatus, number>,
          topicShift: res.answers.topic_shift.probabilityTrue,
          quality: res.answers.quality.selected as BeatQuality,
          qualityProbs: res.answers.quality.probabilities as Record<BeatQuality, number>,
          hasOpenLoops: res.answers.has_open_loops.probabilityTrue,
          backend: classifierMode === "mycel" ? resolvedDecisionModel! : fallbackClassifierSpec,
          durationMs: Math.round(res.metadata.durationMs),
        };
      }

      classificationCache.set(key, classification);
    }

    const finalClassification = classification!;

    let title = titleCache.get(key);
    const shouldGenerateTitle =
      options.includeTitle &&
      !title &&
      (beat.index === 1 || finalClassification.topicShift >= 0.65);
    if (shouldGenerateTitle) {
      try {
        const turn = await runPiTurn({
          model: parseModelSpecString(resolvedTitleModel),
          systemPrompt:
            "Generate a crisp 3 to 6 word topic title for this conversation turn. Output ONLY the plain title, no quotes or trailing punctuation.",
          prompt: `User: ${truncateText(beat.prompt, 600)}\nAssistant: ${truncateText(beat.answer, 400)}`,
        });
        const cleaned = turn.content
          .trim()
          .replace(/^["'`]+|["'`.,:;!?]+$/g, "")
          .split(/\r?\n/)[0];
        if (cleaned) {
          title = cleaned;
          titleCache.set(key, cleaned);
          if (source === "live" && srv) {
            await srv.setThreadTitle(sessionId, cleaned, { source: "auto" }).catch(() => {});
          }
        }
      } catch {
        // Title generation is best-effort
      }
    }

    return { classification: finalClassification, title };
  }

  async function loadLiveBeats(): Promise<{
    conversationId: number | string;
    busy: boolean;
    lastError?: string;
    beats: ExplorerBeat[];
  }> {
    const res = await fetch(`${srv.url}/api/state`);
    if (!res.ok) throw new Error(`GET /api/state returned HTTP ${res.status}`);
    const data = (await res.json()) as {
      conversationId?: number | string;
      busy?: boolean;
      error?: string;
      beats?: Array<{
        index: number;
        prompt: string;
        answer: string;
        toolCalls: number;
        answerEntryId?: string;
        status: "running" | "finished";
        error?: string;
      }>;
    };
    const convId = String(data.conversationId ?? "root");
    const rawBeats = Array.isArray(data.beats) ? data.beats : [];
    const beats: ExplorerBeat[] = rawBeats.map((b) => {
      const beatKey = b.answerEntryId
        ? `entry-${b.answerEntryId}`
        : b.error
          ? `err-${b.index}`
          : `live-${b.index}`;
      const ck = cacheKey("live", convId, beatKey);
      return {
        index: b.index,
        key: beatKey,
        prompt: b.prompt,
        answer: b.answer,
        toolCalls: b.toolCalls,
        status: b.status,
        ...(b.answerEntryId ? { answerEntryId: b.answerEntryId } : {}),
        ...(b.error ? { error: b.error } : {}),
        ...(classificationCache.get(ck) ? { classification: classificationCache.get(ck) } : {}),
        ...(titleCache.get(ck) ? { title: titleCache.get(ck) } : {}),
        qa: qaCache.get(ck) ?? [],
      };
    });

    // Auto-classify newly finished beats non-blocking (including errored beats)
    for (let i = 0; i < beats.length; i++) {
      const b = beats[i]!;
      if (b.status !== "finished" || (!b.answerEntryId && !b.answer && !b.error)) continue;
      const ck = cacheKey("live", convId, b.key);
      if (classificationCache.has(ck) || inflightLiveKeys.has(ck)) continue;
      inflightLiveKeys.add(ck);
      const prior = beats.slice(0, i);
      void classifyBeat("live", convId, b, prior, { includeTitle: true })
        .catch(() => {})
        .finally(() => inflightLiveKeys.delete(ck));
    }

    return {
      conversationId: convId,
      busy: Boolean(data.busy),
      ...(data.error ? { lastError: data.error } : {}),
      beats,
    };
  }

  async function loadHistoricalSessionBeats(
    source: string,
    sessionId: string,
  ): Promise<{ session: SessionSummaryItem; totalBeats: number; beats: ExplorerBeat[] } | null> {
    let session: NormalizedSession | null = null;
    if (opts.smoke) {
      session = smokeFixtures.find((s) => s.source === source && s.id === sessionId) ?? null;
    } else {
      const registry = getAdapterRegistry();
      const adapter = registry.get(source as SessionSource);
      if (adapter) {
        session = await adapter.getSession(sessionId);
      }
    }
    if (!session) return null;

    const allConverted = messagesToBeats(session.messages).map(conversationBeatToExplorer);
    const totalBeats = allConverted.length;
    const recent = allConverted.slice(-25).map((b) => {
      const ck = cacheKey(source, session!.id, b.key);
      return {
        ...b,
        ...(classificationCache.get(ck) ? { classification: classificationCache.get(ck) } : {}),
        ...(titleCache.get(ck) ? { title: titleCache.get(ck) } : {}),
        qa: qaCache.get(ck) ?? [],
      };
    });

    return {
      session: {
        id: session.id,
        source: session.source,
        title: truncateText(session.firstPrompt || session.sourceId, 90),
        modified: session.modified,
        messageCount: session.messageCount,
        projectPath: session.projectPath,
        gitBranch: session.gitBranch,
      },
      totalBeats,
      beats: recent,
    };
  }

  const extraApiHandler = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/clf-beats/config") {
      sendJson(res, 200, {
        classifier: {
          model: resolvedDecisionModel,
          mode: classifierMode,
          fallback: fallbackClassifierSpec,
        },
        titleModel: resolvedTitleModel,
        questions: BEAT_CLASSIFIER_QUESTIONS,
      });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/clf-beats/sessions") {
      const t0 = performance.now();
      const sourceFilter = (url.searchParams.get("source") ?? "").trim();
      const queryFilter = (url.searchParams.get("q") ?? "").trim().toLowerCase();
      const scope = url.searchParams.get("scope") === "workspace" ? "workspace" : "all";
      const sort = (url.searchParams.get("sort") ?? "recent").trim();
      const refresh = url.searchParams.get("refresh") === "1";
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 60)));

      let items: SessionSummaryItem[];
      if (opts.smoke) {
        items = smokeFixtures.map((s) => ({
          id: s.id,
          source: s.source,
          title: truncateText(s.firstPrompt, 90),
          modified: s.modified,
          messageCount: s.messageCount,
          projectPath: s.projectPath,
          projectName: s.projectPath ? basename(s.projectPath) : undefined,
          location: "local" as const,
          gitBranch: s.gitBranch,
        }));
      } else {
        const catalog = await getSessionCatalog(refresh);
        items = catalog.items;
      }

      if (scope === "workspace") {
        items = items.filter((s) => matchesWorkspace(s.projectPath));
      }

      if (queryFilter) {
        items = items.filter(
          (s) =>
            s.title.toLowerCase().includes(queryFilter) ||
            s.id.toLowerCase().includes(queryFilter) ||
            s.source.toLowerCase().includes(queryFilter) ||
            (s.projectPath?.toLowerCase().includes(queryFilter) ?? false) ||
            (s.projectName?.toLowerCase().includes(queryFilter) ?? false) ||
            (s.gitBranch?.toLowerCase().includes(queryFilter) ?? false),
        );
      }

      const countsBySource: Record<string, number> = {};
      for (const s of items) {
        countsBySource[s.source] = (countsBySource[s.source] ?? 0) + 1;
      }
      const totalAvailable = items.length;
      const availableSources = Object.keys(countsBySource).sort(
        (a, b) => (countsBySource[b] ?? 0) - (countsBySource[a] ?? 0) || a.localeCompare(b),
      );

      if (sourceFilter && sourceFilter !== "all") {
        items = items.filter((s) => s.source === sourceFilter);
      }

      const sorted = [...items].sort((a, b) => {
        if (sort === "messages") {
          return b.messageCount - a.messageCount || (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0);
        }
        if (sort === "oldest") {
          return (Date.parse(a.modified) || 0) - (Date.parse(b.modified) || 0);
        }
        return (Date.parse(b.modified) || 0) - (Date.parse(a.modified) || 0);
      });

      sendJson(res, 200, {
        sessions: sorted.slice(0, limit),
        scope,
        sort,
        workspaceName: basename(opts.workspaceDir),
        totalAvailable,
        countsBySource,
        availableSources,
        durationMs: Math.round(performance.now() - t0),
      });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/clf-beats/live") {
      const live = await loadLiveBeats();
      sendJson(res, 200, live);
      return true;
    }

    if (req.method === "GET" && pathname === "/api/clf-beats/history") {
      const source = url.searchParams.get("source") ?? "";
      const sessionId = url.searchParams.get("sessionId") ?? "";
      if (!source || !sessionId) {
        sendJson(res, 400, { error: "source and sessionId are required" });
        return true;
      }
      const loaded = await loadHistoricalSessionBeats(source, sessionId);
      if (!loaded) {
        sendJson(res, 404, { error: `Session not found: ${source}:${sessionId}` });
        return true;
      }
      sendJson(res, 200, loaded);
      return true;
    }

    if (req.method === "POST" && pathname === "/api/clf-beats/classify") {
      const body = await readJsonBody(req);
      const source = String(body.source ?? "live");
      let sessionId = String(body.sessionId ?? "");
      const includeTitle = body.includeTitle !== false;
      const force = body.force === true;
      const requestedIndices = Array.isArray(body.beatIndices)
        ? new Set(body.beatIndices.map((n) => Number(n)))
        : null;

      let beats: ExplorerBeat[];
      if (source === "live") {
        const live = await loadLiveBeats();
        sessionId = sessionId || String(live.conversationId);
        beats = live.beats;
      } else {
        const loaded = await loadHistoricalSessionBeats(source, sessionId);
        if (!loaded) {
          sendJson(res, 404, { error: `Session not found: ${source}:${sessionId}` });
          return true;
        }
        beats = loaded.beats;
      }

      const targets = beats.filter((b) => {
        if (b.status !== "finished") return false;
        if (requestedIndices && !requestedIndices.has(b.index)) return false;
        if (!force && b.classification) return false;
        return true;
      });

      // Bounded concurrency = 3
      let cursor = 0;
      const workers = Array.from({ length: Math.min(3, Math.max(1, targets.length)) }, async () => {
        while (cursor < targets.length) {
          const target = targets[cursor++]!;
          const idxPos = beats.findIndex((x) => x.index === target.index);
          const prior = idxPos > 0 ? beats.slice(0, idxPos) : [];
          const { classification, title } = await classifyBeat(source, sessionId, target, prior, {
            force,
            includeTitle,
          });
          target.classification = classification;
          if (title) target.title = title;
        }
      });
      await Promise.all(workers);

      sendJson(res, 200, { source, sessionId, classifiedCount: targets.length, beats });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/clf-beats/ask") {
      const body = await readJsonBody(req);
      const source = String(body.source ?? "live");
      let sessionId = String(body.sessionId ?? "");
      const beatIndex = Number(body.beatIndex);
      const question = String(body.question ?? "").trim();
      if (!question || !Number.isFinite(beatIndex)) {
        sendJson(res, 400, { error: "beatIndex and question are required" });
        return true;
      }

      let beats: ExplorerBeat[];
      if (source === "live") {
        const live = await loadLiveBeats();
        sessionId = sessionId || String(live.conversationId);
        beats = live.beats;
      } else {
        const loaded = await loadHistoricalSessionBeats(source, sessionId);
        if (!loaded) {
          sendJson(res, 404, { error: `Session not found: ${source}:${sessionId}` });
          return true;
        }
        beats = loaded.beats;
      }

      const beat = beats.find((b) => b.index === beatIndex);
      if (!beat) {
        sendJson(res, 404, { error: `Beat #${beatIndex} not found` });
        return true;
      }

      const turn = await runPiTurn({
        model: parseModelSpecString(chatModelSpec),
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

      const entry: BeatQaItem = {
        question,
        answer: turn.content.trim() || "(no answer)",
        durationMs: Math.round(turn.durationMs),
      };
      const ck = cacheKey(source, sessionId, beat.key);
      const existing = qaCache.get(ck) ?? [];
      existing.push(entry);
      qaCache.set(ck, existing);

      sendJson(res, 200, { beatIndex, qa: existing });
      return true;
    }

    return false;
  };

  srv = await serveAgent({
    id: "classifier-beats-explorer",
    name: "Classifier Beats Explorer",
    description: "Classifier-first live & historical conversation beat viewer powered by native Pi models.classify()",
    workspaceDir: opts.workspaceDir,
    readOnlyWorkspace: true,
    storage: new MemoryStorage(),
    model: chatModelSpec,
    port: opts.port,
    sandbox: false,
    instructions: "You are a helpful coding assistant. Answer concisely and verify changes.",
    tools: {
      set_thread_title: tool({
        description:
          "Set or update the title of the current (or specified) conversation thread to a concise 3–6 word summary of the user's intent.",
        inputSchema: z.object({
          title: z.string().min(1).max(120).describe("Concise 3–6 word intent title."),
          conversationId: z
            .union([z.string(), z.number()])
            .optional()
            .describe("Optional conversation ID to rename (defaults to the active thread)."),
        }),
        async execute({ title, conversationId }) {
          const updated = await srv.setThreadTitle(conversationId, title, { source: "agent" });
          return { ok: true, ...updated };
        },
      }),
    },
    extraApiHandler,
    shell: {
      components: [
        {
          id: "workbench-layout",
          config: {
            storageKey: "umw.workbench.lab39.v1",
            leftTitle: "Sessions",
            defaultLeftCollapsed: false,
            defaultLeftWidth: 268,
            defaultRightCollapsed: false,
            defaultRightWidth: 440,
            hideDefaultNav: true,
            order: {
              chat: 10,
              "custom:session-transcript": 20,
              "custom:classifier-beats": 10,
            },
          },
        },
        {
          id: "chat",
          config: {
            hideThreadControls: true,
          },
        },
      ],
      customDir: componentsDir,
    },
  });

  if (!opts.smoke) {
    void getSessionCatalog(false).catch(() => {});
  }

  return {
    srv,
    decisionModel: resolvedDecisionModel!,
    titleModel: resolvedTitleModel,
    async close() {
      await srv.close();
    },
  };
}

async function runSmoke(): Promise<void> {
  const tmpWs = await mkdtemp(join(tmpdir(), "umw-lab39-smoke-"));
  await mkdir(tmpWs, { recursive: true });
  await writeFile(join(tmpWs, "README.md"), "# Lab 39 Smoke\n", "utf8");

  const app = await startClassifierBeatsWorkbench({
    port: 0,
    workspaceDir: tmpWs,
    smoke: true,
  });

  try {
    const baseUrl = app.srv.url;

    // 1. Manifest + no legacy spec-distill beats
    const manifest = (await (await fetch(`${baseUrl}/shell/manifest.json`)).json()) as {
      entries: Array<{ id: string }>;
    };
    const ids = new Set(manifest.entries.map((e) => e.id));
    for (const reqId of [
      "workbench-layout",
      "chat",
      "custom:session-picker",
      "custom:session-transcript",
      "custom:classifier-beats",
    ]) {
      assert.ok(ids.has(reqId), `manifest missing ${reqId}`);
    }
    assert.ok(!ids.has("beats"), "legacy spec-distill beats component must not be mounted");
    console.log("PASS shell manifest mounts classifier-beats without spec-distill beats");

    // 2. Contract check custom components
    const files = (await readdir(componentsDir)).filter((f) => f.endsWith(".js"));
    for (const file of files) {
      const src = await readFile(join(componentsDir, file), "utf8");
      const v = validateShellComponentSource(file, src);
      assert.ok(v.ok, `${file} failed contract validation: ${JSON.stringify(v)}`);
    }
    console.log(`PASS all ${files.length} Lab 39 components pass contract validation`);

    // 3. Historical sessions discovery
    const sessJson = (await (await fetch(`${baseUrl}/api/clf-beats/sessions`)).json()) as {
      sessions: SessionSummaryItem[];
    };
    assert.equal(sessJson.sessions.length, 2, "expected 2 smoke fixture sessions");
    const targetSession = sessJson.sessions.find((s) => s.id === "pi:fixture-oauth-docker");
    assert.ok(targetSession, "missing fixture-oauth-docker");
    console.log(`PASS /api/clf-beats/sessions returned ${sessJson.sessions.length} historical sessions`);

    // 4. Deterministic beats extraction via messagesToBeats
    const histRes = await fetch(
      `${baseUrl}/api/clf-beats/history?source=${encodeURIComponent(targetSession.source)}&sessionId=${encodeURIComponent(targetSession.id)}`,
    );
    assert.equal(histRes.status, 200);
    const histJson = (await histRes.json()) as { totalBeats: number; beats: ExplorerBeat[] };
    assert.equal(histJson.totalBeats, 3);
    assert.equal(histJson.beats.length, 3);
    console.log(`PASS /api/clf-beats/history returned ${histJson.beats.length} beats`);

    // 5. Native Pi Provider.classifiers classification + topic shift + title
    const clfRes = await fetch(`${baseUrl}/api/clf-beats/classify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: targetSession.source,
        sessionId: targetSession.id,
        includeTitle: true,
      }),
    });
    assert.equal(clfRes.status, 200);
    const clfJson = (await clfRes.json()) as { classifiedCount: number; beats: ExplorerBeat[] };
    assert.equal(clfJson.classifiedCount, 3);
    assert.equal(clfJson.beats[0]?.classification?.turnStatus, "finished");
    assert.equal(clfJson.beats[1]?.classification?.turnStatus, "waiting_on_user");
    assert.ok((clfJson.beats[2]?.classification?.topicShift ?? 0) >= 0.5, "beat 3 must detect topic shift");
    assert.ok(clfJson.beats[2]?.title, "topic shift beat must generate auto-title");
    console.log(
      `PASS /api/clf-beats/classify detected status/topic_shift (${clfJson.beats[2]!.classification!.topicShift}) + title "${clfJson.beats[2]!.title}"`,
    );

    // 6. Optional free-form side question without spec-distill
    const askRes = await fetch(`${baseUrl}/api/clf-beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        source: targetSession.source,
        sessionId: targetSession.id,
        beatIndex: 1,
        question: "Did unit tests pass in this beat?",
      }),
    });
    assert.equal(askRes.status, 200);
    const askJson = (await askRes.json()) as { qa: BeatQaItem[] };
    assert.equal(askJson.qa.length, 1);
    assert.ok(askJson.qa[0]!.answer.length > 0);
    console.log(`PASS /api/clf-beats/ask answered side question (${askJson.qa.length} qa)`);

    // 7. Live chat turn triggers non-blocking classification on /api/clf-beats/live
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Run OAuth tests and confirm done." }),
    });
    assert.equal(chatRes.status, 202);
    let liveClfBeat: ExplorerBeat | undefined;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const liveJson = (await (await fetch(`${baseUrl}/api/clf-beats/live`)).json()) as {
        beats: ExplorerBeat[];
      };
      const first = liveJson.beats[0];
      if (first?.status === "finished" && first.classification) {
        liveClfBeat = first;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(liveClfBeat?.classification, "live chat beat must auto-classify");
    assert.ok(liveClfBeat?.title, "live beat #1 must generate auto-title");
    console.log(
      `PASS live /api/clf-beats/live auto-classified finished beat (${liveClfBeat.classification.turnStatus}, ${liveClfBeat.classification.quality}, title="${liveClfBeat.title}")`,
    );

    // 7b. Live beat auto-title writes back to thread metadata, `set_thread_title` is registered, and user PATCH locks against auto overwrite
    const toolNames = app.srv.agent.registry
      .snapshot()
      .tools()
      .map((entry) => entry.tool.name);
    assert.ok(toolNames.includes("set_thread_title"), "set_thread_title tool must be registered");

    const stateAfterAuto = (await (await fetch(`${baseUrl}/api/state`)).json()) as {
      conversationId: number;
      conversations: Array<{ id: number; title: string; titleSource?: string }>;
    };
    const activeConv = stateAfterAuto.conversations.find(
      (c) => c.id === stateAfterAuto.conversationId,
    );
    assert.equal(activeConv?.title, liveClfBeat.title, "live thread title must reflect auto-title");
    assert.equal(activeConv?.titleSource, "auto");

    const patchRes = await fetch(`${baseUrl}/api/threads/${stateAfterAuto.conversationId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "OAuth verification run" }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()) as {
      title: string;
      titleSource: string;
      updated: boolean;
    };
    assert.equal(patched.title, "OAuth verification run");
    assert.equal(patched.titleSource, "user");
    assert.equal(patched.updated, true);

    const autoBlocked = await app.srv.setThreadTitle(
      stateAfterAuto.conversationId,
      "Auto overwrite attempt",
      { source: "auto" },
    );
    assert.equal(autoBlocked.updated, false, "auto title must not overwrite pinned user title");
    assert.equal(autoBlocked.title, "OAuth verification run");
    console.log(
      `PASS thread title auto-writeback + set_thread_title tool + PATCH /api/threads/:id lock`,
    );

    // 8. Errored beat surfaces beat.error + lastError and still auto-classifies cleanly
    const errChatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "Trigger a failing step." }),
    });
    assert.equal(errChatRes.status, 202);
    let errClfBeat: ExplorerBeat | undefined;
    const errDeadline = Date.now() + 8000;
    while (Date.now() < errDeadline) {
      const liveJson = (await (await fetch(`${baseUrl}/api/clf-beats/live`)).json()) as {
        beats: ExplorerBeat[];
      };
      const second = liveJson.beats[1];
      if (second?.status === "finished" && second.error && second.classification) {
        errClfBeat = second;
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(errClfBeat?.error, "errored beat must surface error");
    assert.equal(errClfBeat?.classification?.quality, "needs_work");
    assert.ok((errClfBeat?.classification?.hasOpenLoops ?? 0) >= 0.5);
    console.log(
      `PASS live errored beat surfaced ("${errClfBeat.error}") and classified (${errClfBeat.classification.quality})`,
    );
  } finally {
    await app.close();
    await rm(tmpWs, { recursive: true, force: true });
  }
}

const isDirectMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectMain) {
  const { values } = parseArgs({
    options: {
      smoke: { type: "boolean", default: false },
      port: { type: "string", default: "7439" },
      workspace: { type: "string", default: process.cwd() },
      "decision-model": { type: "string" },
      "title-model": { type: "string" },
      model: { type: "string" },
    },
  });

  if (values.smoke) {
    runSmoke().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  } else {
    startClassifierBeatsWorkbench({
      port: Number(values.port),
      workspaceDir: resolve(values.workspace),
      decisionModel: values["decision-model"],
      titleModel: values["title-model"],
      model: values.model,
    }).then((app) => {
      console.log(`Lab 39 Classifier Beats Explorer running at ${app.srv.url}/shell/`);
      console.log(`Classifier : ${app.decisionModel}`);
      console.log(`Title model: ${app.titleModel}`);
      for (const sig of ["SIGINT", "SIGTERM"] as const) {
        process.once(sig, () => void app.close().then(() => process.exit(0)));
      }
    });
  }
}
