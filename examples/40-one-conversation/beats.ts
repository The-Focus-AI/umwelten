import {
  BEAT_CLASSIFIER_QUESTIONS,
  generateIntentTitle,
  heuristicClassifyBeat,
  type ClassifiedBeatItem,
} from "@umwelten/agent";
import type { JudgmentBackend } from "@umwelten/evaluation";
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

type Turn = Pick<
  History["turns"][number],
  "id" | "text" | "answer" | "tools"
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
