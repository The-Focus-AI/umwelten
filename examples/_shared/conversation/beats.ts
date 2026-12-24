import {
  BEAT_CLASSIFIER_QUESTIONS,
  generateIntentTitle,
  heuristicClassifyBeat,
  type ClassifiedBeatItem,
} from "@umwelten/agent";
import type { JudgmentBackend } from "@umwelten/evaluation";
import { parseModelSpecString, runPiTurn } from "@umwelten/pi";
import { z } from "zod";
import type { History } from "./router.js";

function choice(key: string) {
  const question = BEAT_CLASSIFIER_QUESTIONS[key];
  if (question.type !== "choice") throw new Error(`Expected choice: ${key}`);
  return {
    kind: "choice" as const,
    instructions: question.instructions,
    options: question.criteria,
  };
}

export const beatQuestions = {
  turn_status: choice("turn_status"),
  quality: choice("quality"),
  has_open_loops: {
    kind: "binary",
    instructions: BEAT_CLASSIFIER_QUESTIONS.has_open_loops.instructions,
  },
  topic_shift: {
    kind: "choice",
    instructions:
      "Compare the latest user request with the previous intent. Both are already in the same thread. What changed?",
    options: {
      pivot:
        "New subtopic, alternative approach, change of subject or different task within the larger discussion.",
      continuation:
        "Same task with a clarification, refinement, or changed parameter, or the first request.",
    },
  },
} as const;

export type OpenQuestion = { question: string; source: number };

const situation = z.object({
  goal: z.string().trim().min(1),
  known: z.string().trim().min(1),
  waitingFor: z.string().nullable(),
  through: z.string().date().nullable(),
});
export type Situation = z.infer<typeof situation>;

const changes = z.object({
  situation,
  keep: z.array(z.number().int().nonnegative()).max(2),
  add: z
    .array(
      z
        .string()
        .trim()
        .min(4)
        .max(160)
        .regex(/[?？]$/),
    )
    .max(2),
});

export function questionTracker(model: string) {
  return async (turn: Turn, previous: OpenQuestion[], prior?: Situation) => {
    const answer = turn.answer ?? "";
    const result = await runPiTurn({
      model: parseModelSpecString(model),
      signal: AbortSignal.timeout(30000),
      systemPrompt: `Update a thread brief from conversation data. Return only JSON {"situation":{"goal":"...","known":"...","waitingFor":null,"through":null},"keep":[],"add":[]}.
Write the user's overall goal as a short verb phrase, preserving it across follow-ups. In known, summarize the last supported findings in one or two short sentences. Distinguish projections from confirmation, and correct prior assumptions. In waitingFor name a concrete change that could affect the decision (including relevant external conditions), or null. Never imply active monitoring. Set through to the last relevant calendar day YYYY-MM-DD only for a dated or clearly time-limited goal. Resolve relative dates against sentAt, preserve the original window across follow-ups, and use null if unknown or ongoing.
Track up to two concrete unknowns. Keep zero-based indexes of previous questions still open. Remove answered, abandoned or superseded questions. Add only new, self-contained questions under 160 characters ending in ? about missing evidence or decisions. Ignore generic offers of help.`,
      prompt: JSON.stringify({
        sentAt: turn.sentAt,
        prior,
        previous: previous.map((q) => q.question),
        request: turn.text.slice(0, 1500),
        reply:
          answer.length > 5000
            ? `${answer.slice(0, 3500)} […] ${answer.slice(-1500)}`
            : answer,
      }),
    });
    const delta = changes.parse(
      JSON.parse(
        result.content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""),
      ),
    );
    if (delta.keep.some((i) => i >= previous.length))
      throw new Error("Unknown question index");
    const open = previous.filter((_, i) => delta.keep.includes(i));
    for (const question of delta.add) {
      if (open.length < 2 && !open.some((q) => q.question === question))
        open.push({ question, source: turn.id });
    }
    return { openQuestions: open, situation: delta.situation };
  };
}

type Turn = Pick<
  History["turns"][number],
  "id" | "text" | "answer" | "tools" | "sentAt"
> & { beat?: { intent: string } };
export function beatAnalyzer(backend: JudgmentBackend, model: string) {
  return async (turn: Turn, prior: Turn[]) => {
    const state = {
      previousIntent:
        prior.at(-1)?.beat?.intent ??
        prior.at(-1)?.text.slice(0, 180) ??
        "(first beat)",
      prompt: turn.text.slice(0, 1200),
      answer: turn.answer?.slice(0, 1500) ?? "",
      tools: turn.tools ?? [],
    };
    const title = generateIntentTitle({
      prompt: state.prompt,
      answer: state.answer,
      model,
    });
    let signals;
    try {
      const { answers, metadata } = await backend.judge(
        { state, questions: beatQuestions },
        { signal: AbortSignal.timeout(7000) },
      );
      signals = {
        topicShift: answers.topic_shift.probabilities.pivot,
        turnStatus: answers.turn_status.selected,
        quality: answers.quality.selected,
        hasOpenLoops: answers.has_open_loops.probabilityTrue,
        backend: metadata.model,
      };
    } catch {
      const item = (t: Turn, index: number): ClassifiedBeatItem => ({
        index: index + 1,
        key: String(t.id),
        prompt: t.text,
        answer: t.answer ?? "",
        toolCalls: t.tools?.length ?? 0,
        status: "finished",
        qa: [],
      });
      signals = heuristicClassifyBeat(
        item(turn, prior.length),
        prior.map(item),
      );
    }
    const intent = await title;
    return {
      ...signals,
      intent: intent.title,
      titleSource: intent.backend,
      shift: prior.length > 0 && signals.topicShift >= 0.65,
      state,
    };
  };
}
