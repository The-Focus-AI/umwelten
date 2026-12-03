/**
 * Beat Lens: projection of a DurableHabitat conversation into discrete Beats
 * plus tool-less fork side-questions per beat.
 *
 * A beat is one user message and everything the agent does until it waits
 * again. Lens questions about a finished beat run on ONE fork per beat, made
 * at the beat's answer with `tools: []`: the fork sees the session up to that
 * beat, cannot call a tool, and never mutates the main conversation.
 */

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  ToolResultEntry,
  UserEntry,
  type Conversation,
  type Cursor,
  type EntryRecord,
} from "@earendil-works/pi-durable";
import type { DurableHabitat } from "../durable/durable-habitat.js";

const ctx = BACKGROUND_CONTEXT;

export const LENSES = [
  {
    id: "intent",
    label: "Intent",
    question: "What was the user trying to get done in this beat? One or two sentences.",
  },
  {
    id: "over",
    label: "Is it over?",
    question:
      "Is this beat finished, or is something still waiting on the user or the agent? Start with Finished or Waiting, then say why.",
  },
  {
    id: "decisions",
    label: "Decisions",
    question:
      "What decisions did the agent make in this beat, including ones the user didn't ask for? A short list.",
  },
  {
    id: "open",
    label: "Still open",
    question: "What is still open or unverified after this beat? A short list, or Nothing.",
  },
] as const;

export type LensId = (typeof LENSES)[number]["id"];

export const LENS_INSTRUCTIONS =
  "You are reviewing the conversation above, not continuing it. You have no tools. The beat under review is the last user message before the first review question and everything the agent did until its answer. Answer each question about that beat briefly and concretely.";

export interface LensQa {
  lens?: LensId;
  question: string;
  answer?: string;
  error?: string;
}

export interface BeatView {
  index: number;
  prompt: string;
  answer: string;
  toolCalls: number;
  /** Entry id of the beat's final assistant answer; lens questions fork here. */
  answerEntryId?: string;
  status: "running" | "finished";
  /** The model call that ended the beat failed. */
  error?: string;
  lens?: { forkId?: number; asking: boolean; qa: LensQa[] };
}

/** The main turn in flight, as the agent saw it when it submitted the first message. */
export interface RunningTurn {
  /** Beats in the conversation before this turn; every later beat is running. */
  beatsBefore: number;
  /** The submitted message, shown as a running beat until its entry is committed. */
  prompt: string;
}

interface Lens {
  fork?: Conversation;
  asking: boolean;
  qa: LensQa[];
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) =>
        b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "",
      )
      .join("\n");
  }
  return "";
}

function answerText(message: AssistantMessage): string {
  return message.content
    .filter((b) => b.type === "text")
    .map((b) => (b as { text: string }).text)
    .join("\n")
    .trim();
}

async function allEntries(conv: Conversation): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conv.entries({ order: "ascending" }, 200, cursor, ctx);
    out.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return out;
}

export interface BeatLens {
  beats(conv: Conversation, running?: RunningTurn): Promise<BeatView[]>;
  ask(
    conv: Conversation,
    running: RunningTurn | undefined,
    answerEntryId: string,
    q: { lens?: string; question?: string },
  ): Promise<{ forkId: number }>;
  lenses: ReadonlyArray<{ id: LensId; label: string }>;
}

export function createBeatLens(habitat: DurableHabitat): BeatLens {
  const lenses = new Map<string, Lens>();

  async function beats(conv: Conversation, running?: RunningTurn): Promise<BeatView[]> {
    const out: BeatView[] = [];
    const afterAnswer: boolean[] = [];
    for (const entry of await allEntries(conv)) {
      const message = entry.model?.[0] as Message | undefined;
      if (!message) continue;
      if (UserEntry.is(entry) && message.role === "user") {
        out.push({
          index: out.length + 1,
          prompt: textOf(message.content),
          answer: "",
          toolCalls: 0,
          status: "finished",
        });
        afterAnswer.push(false);
        continue;
      }
      const beat = out.at(-1);
      if (!beat) continue;
      if (AssistantEntry.is(entry) && message.role === "assistant") {
        const text = answerText(message);
        if (message.stopReason === "error" || message.stopReason === "aborted") {
          beat.error = message.errorMessage ?? message.stopReason;
          afterAnswer[beat.index - 1] = true;
        } else if (text) {
          beat.answer = text;
          beat.answerEntryId = String(entry.id);
          afterAnswer[beat.index - 1] = false;
          delete beat.error;
        }
      } else if (ToolResultEntry.is(entry)) {
        beat.toolCalls++;
        afterAnswer[beat.index - 1] = true;
      }
    }
    for (const b of out) {
      if (running && b.index > running.beatsBefore) b.status = "running";
      else if (afterAnswer[b.index - 1]) delete b.answerEntryId;
    }
    if (running && out.length <= running.beatsBefore) {
      out.push({
        index: out.length + 1,
        prompt: running.prompt,
        answer: "",
        toolCalls: 0,
        status: "running",
      });
    }
    return out.map((b) => {
      const lens = b.answerEntryId ? lenses.get(b.answerEntryId) : undefined;
      return lens
        ? {
            ...b,
            lens: {
              ...(lens.fork ? { forkId: lens.fork.id } : {}),
              asking: lens.asking,
              qa: lens.qa,
            },
          }
        : b;
    });
  }

  /**
   * Ask a lens or free question about the finished beat whose answer is
   * `answerEntryId`. Returns once the question is accepted; the answer lands
   * in `beats()` when the fork's turn settles.
   */
  async function ask(
    conv: Conversation,
    running: RunningTurn | undefined,
    answerEntryId: string,
    q: { lens?: string; question?: string },
  ): Promise<{ forkId: number }> {
    const lensDef = LENSES.find((l) => l.id === q.lens);
    const question = lensDef?.question ?? q.question?.trim();
    if (!question) {
      throw new Error(q.lens ? `Unknown lens "${q.lens}"` : "Ask a lens or a question");
    }
    const entries = await allEntries(conv);
    const list = await beats(conv, running);
    const beat = list.find((b) => b.answerEntryId === answerEntryId);
    if (!beat) {
      throw new Error(`No finished beat ends at entry ${answerEntryId} in this conversation`);
    }
    if (beat.status !== "finished") {
      throw new Error(`Beat ${beat.index} is still running; ask when the agent waits again.`);
    }
    const at = entries.find((e) => String(e.id) === answerEntryId)?.id;
    if (at === undefined) {
      throw new Error(`Entry ${answerEntryId} is not in this conversation`);
    }

    let lens = lenses.get(answerEntryId);
    if (lens?.asking) {
      throw new Error(`Still answering the last question about beat ${beat.index}.`);
    }
    if (lens && lensDef && lens.qa.some((x) => x.lens === lensDef.id)) {
      throw new Error(`"${lensDef.label}" was already asked about beat ${beat.index}.`);
    }
    const qa: LensQa = { ...(lensDef ? { lens: lensDef.id } : {}), question };
    if (!lens) {
      lens = { asking: true, qa: [] };
      lenses.set(answerEntryId, lens);
      try {
        lens.fork = await habitat.fork(at, {
          from: conv,
          tools: [],
          instructions: LENS_INSTRUCTIONS,
        });
      } catch (error) {
        lenses.delete(answerEntryId);
        throw error;
      }
    }
    const current = lens;
    const fork = current.fork;
    if (!fork) throw new Error("Lens fork missing");
    current.asking = true;
    current.qa.push(qa);
    void habitat
      .ask(question, { conversation: fork })
      .then(async (res) => {
        if (res.text.trim()) return void (qa.answer = res.text.trim());
        const last = (await allEntries(fork))
          .reverse()
          .find((e) => AssistantEntry.is(e))?.model?.[0] as Message | undefined;
        if (last?.role === "assistant" && last.errorMessage) qa.error = last.errorMessage;
        else qa.answer = "(no answer)";
      })
      .catch((error: unknown) => {
        qa.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        current.asking = false;
      });
    return { forkId: fork.id };
  }

  return { beats, ask, lenses: LENSES.map(({ id, label }) => ({ id, label })) };
}
