/**
 * Beat & Session Introspection:
 *
 * 1. Turn / Beat Lens (`BEAT_LENSES`, `/api/beats/ask`): evaluates a single
 *    finished turn ("Is it over?", "Is it good?", "Still open") on a tool-less
 *    fork anchored at that beat's answer.
 * 2. Whole-Session Spec Distill (`SESSION_LENSES`, `/api/beats/session/ask`):
 *    introspects the ENTIRE conversation from beat 1 through the latest finished
 *    answer on a tool-less fork seeded with `spec-distill` rules and the
 *    workspace's active `docs/standards/*.md` and `docs/specs/` context.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
import type { DurableAgent } from "../durable/durable-agent.js";

const ctx = BACKGROUND_CONTEXT;

export const BEAT_LENSES = [
  {
    id: "over",
    label: "Is it over?",
    question:
      "Evaluate ONLY this beat (the user message right before this review, its tool calls, and the assistant reply). Is this turn finished, or is something still waiting on the user or the agent? Start with Finished or Waiting, then say why in 2-3 sentences.",
  },
  {
    id: "quality",
    label: "Is it good?",
    question:
      "Evaluate ONLY this beat's response quality. Did the agent satisfy the user's request accurately and completely without skipping verification, guessing, or violating constraints? Start with Good, Partial, or Needs work, then list concrete evidence or gaps (max 4 bullets).",
  },
  {
    id: "open",
    label: "Still open",
    question:
      "Looking ONLY at this beat, what immediate loose ends, unverified claims, or follow-ups remain right after it? Reply with at most 4 short bullets, or Nothing.",
  },
] as const;

export const SESSION_LENSES = [
  {
    id: "intent",
    label: "Intent & Glossary",
    question:
      "Synthesize the ENTIRE conversation above into a spec-distill `## Intent` (1-3 surface-vocabulary sentences describing what the user is trying to build or settle overall) and a `## Glossary` table of domain terms and units established across turns.",
  },
  {
    id: "decisions",
    label: "Decisions (JSONL)",
    question:
      "Extract all decisions across the ENTIRE conversation in `spec-distill` 4-status `docs/decisions.jsonl` schema — one compact JSON object per line with `id` (`D-N`), `status` (`decided` | `accepted_risk` | `deferred` | `open`), `author.role` (`person` | `agent`), `packs`, `title`, `summary`, `resolution`, and when present `rejected[]` and `pins[{input, expected}]`. Deduplicate revised choices into their final settled state.",
  },
  {
    id: "rules",
    label: "Tiered Rules & Standards",
    question:
      "Distill `[kebab-slug]` rules across the ENTIRE conversation using `spec-distill` Mutation Tiers and the active standards context: `## Invariants` (Tier 0 `*NEVER*`/`*EVENTUALLY*`), `## Anti-Specs` (Tier 0 rejected approaches), `## Acceptance Criteria` (Tier 1, 2-5 rules passing the Three-Gate Sieve, marked `status: candidate` unless person-ratified), `## World Assumptions` (Tier 2 external `W` facts + breakage symptoms), and `## Oracles`. Surface any conflict against active `docs/standards/` as an `[open]` conflict fork rather than weakening Tier 0.",
  },
  {
    id: "ogis",
    label: "Open & OGIS Grilling",
    question:
      "List unresolved questions, KAOS obstacles, and Tier 0 standard conflicts across the ENTIRE conversation under `## Open Callouts` (never guess past them), then ask 1-3 OGIS distinguishing-input questions: sharp binary `input -> expected output` edge cases where two faithful clean-room implementations could disagree.",
  },
  {
    id: "distill",
    label: "Full Spec Distill",
    question:
      "Produce a complete `spec-distill` synthesis of the ENTIRE conversation above using workspace standards/packs as anchors: `## Intent`, `## Glossary`, `## Decisions` (4-status + `rejected[]` + `pins[]`), `## Invariants`, `## Anti-Specs`, `## Acceptance Criteria`, `## World Assumptions`, `## Oracles`, and `## Open Callouts` / OGIS Questions.",
  },
] as const;

/** Backward-compatible alias for per-beat lenses. */
export const LENSES = BEAT_LENSES;

export type BeatLensId = (typeof BEAT_LENSES)[number]["id"];
export type SessionLensId = (typeof SESSION_LENSES)[number]["id"];
export type LensId = BeatLensId | SessionLensId;

export const BEAT_LENS_INSTRUCTIONS =
  "You are reviewing a single finished beat in the conversation above, not continuing it. You have no tools. Focus ONLY on the last user message before the first review question, its tool calls, and its assistant reply. Be brief, honest, and grounded in observed evidence.";

/** Backward-compatible alias for single-beat lens instructions. */
export const LENS_INSTRUCTIONS = BEAT_LENS_INSTRUCTIONS;

export const SESSION_LENS_INSTRUCTIONS = [
  "You are performing whole-session `spec-distill` introspection across the ENTIRE conversation above (from the first turn through the latest finished answer), not continuing it. You have no tools.",
  "Follow the three Mutation Tiers strictly:",
  "- Tier 0 (`docs/standards/`, `docs/oracles/`, `## Invariants`, `## Anti-Specs`): slow clock, human-ratified only. Surface any attempt to weaken a Tier 0 standard as a `status: \"open\"` conflict fork in `## Open Callouts`.",
  "- Tier 1 (`## Acceptance Criteria` passing the Three-Gate Sieve, `## Glossary` `TERM`): stage single-session unratified policies as `status: candidate`.",
  "- Tier 2 (`## World Assumptions`): external `W` facts + concrete observable breakage symptoms.",
  "- Decisions use the 4-status schema (`decided`, `accepted_risk`, `deferred`, `open`) with `author.role` (`person` vs `agent`), `rejected[]`, and `pins[{input, expected}]`.",
  "Use surface vocabulary only and never invent behavioral claims that were not observed or decided in the transcript.",
].join("\n");

export interface LensQa {
  lens?: BeatLensId;
  question: string;
  answer?: string;
  error?: string;
}

export interface SessionQa {
  lens?: SessionLensId;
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

export interface SessionIntrospectionView {
  conversationId: number;
  totalBeats: number;
  finishedBeats: number;
  latestAnswerEntryId?: string;
  latestBeatIndex?: number;
  forkId?: number;
  asOfEntryId?: string;
  asOfBeatIndex?: number;
  stale: boolean;
  asking: boolean;
  qa: SessionQa[];
}

/** The main turn in flight, as the agent saw it when it submitted the first message. */
export interface RunningTurn {
  /** Beats in the conversation before this turn; every later beat is running. */
  beatsBefore: number;
  /** The submitted message, shown as a running beat until its entry is committed. */
  prompt: string;
}

export interface BeatLensOptions {
  /** Workspace root used to surface active `docs/standards/` and `docs/specs/` in session introspection. */
  workspaceDir?: string;
}

interface Lens {
  fork?: Conversation;
  asking: boolean;
  qa: LensQa[];
}

interface SessionLensState {
  fork: Conversation;
  asOfEntryId: string;
  asOfBeatIndex: number;
  asking: boolean;
  qa: SessionQa[];
}

function parseFrontmatterField(raw: string, key: string): string | undefined {
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return undefined;
  const line = fm[1]!.split(/\r?\n/).find((l) => l.startsWith(`${key}:`));
  if (!line) return undefined;
  return line
    .slice(key.length + 1)
    .trim()
    .replace(/^['"]|['"]$/g, "");
}

/**
 * Load compact read-only `docs/standards/`, `docs/specs/`, and next `D-N` id
 * context from a workspace so whole-session forks respect Tier 0 standards.
 */
export function loadWorkspaceSpecContext(workspaceDir?: string): string {
  if (!workspaceDir) return "";
  const docsDir = join(workspaceDir, "docs");
  if (!existsSync(docsDir)) return "";

  const parts: string[] = [];

  try {
    const standardsDir = join(docsDir, "standards");
    if (existsSync(standardsDir)) {
      const stdFiles = readdirSync(standardsDir)
        .filter((f) => f.endsWith(".md"))
        .sort();
      if (stdFiles.length > 0) {
        const lines: string[] = ["Active Tier 0 Standards (`docs/standards/`):"];
        for (const file of stdFiles) {
          const content = readFileSync(join(standardsDir, file), "utf8");
          const id = parseFrontmatterField(content, "id") ?? file.replace(/\.md$/, "");
          const version = parseFrontmatterField(content, "version") ?? "1";
          const status = parseFrontmatterField(content, "status") ?? "in_force";
          lines.push(`- \`standards/${id}@${version}\` (${status})`);
          const rules = content
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter((l) => /^-\s+\*\*\[[^\]]+\]\*\*/.test(l));
          for (const rule of rules.slice(0, 8)) {
            lines.push(`  ${rule}`);
          }
        }
        parts.push(lines.join("\n"));
      }
    }
  } catch {
    // Non-fatal: workspace docs may be absent or unreadable inside sandboxes.
  }

  try {
    const specsDir = join(docsDir, "specs");
    if (existsSync(specsDir)) {
      const packs: string[] = [];
      for (const domain of readdirSync(specsDir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!domain.isDirectory()) continue;
        const domainDir = join(specsDir, domain.name);
        for (const entry of readdirSync(domainDir).sort()) {
          if (!entry.endsWith(".md")) continue;
          const packSlug = `${domain.name}/${entry.replace(/\.md$/, "")}`;
          const content = readFileSync(join(domainDir, entry), "utf8");
          const tier = parseFrontmatterField(content, "tier") ?? "1";
          const status = parseFrontmatterField(content, "status") ?? "active";
          const ver = parseFrontmatterField(content, "version") ?? "1";
          packs.push(`- \`${packSlug}\` (tier ${tier}, ${status}, v${ver})`);
        }
      }
      if (packs.length > 0) {
        parts.push(`Existing Domain Packs (\`docs/specs/\`):\n${packs.join("\n")}`);
      }
    }
  } catch {
    // Non-fatal
  }

  try {
    const decisionsPath = join(docsDir, "decisions.jsonl");
    if (existsSync(decisionsPath)) {
      const lines = readFileSync(decisionsPath, "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      let maxNum = 0;
      for (const line of lines) {
        try {
          const rec = JSON.parse(line) as { id?: string };
          const m = typeof rec.id === "string" ? rec.id.match(/^D-(\d+)$/) : null;
          if (m) maxNum = Math.max(maxNum, Number(m[1]));
        } catch {
          // Ignore malformed line
        }
      }
      parts.push(`Decision Ledger (\`docs/decisions.jsonl\`): ${lines.length} recorded; next id D-${maxNum + 1}.`);
    }
  } catch {
    // Non-fatal
  }

  const combined = parts.join("\n\n");
  return combined.length > 8192 ? `${combined.slice(0, 8192)}\n…(truncated)` : combined;
}

function buildSessionInstructions(workspaceDir?: string): string {
  const ctxText = loadWorkspaceSpecContext(workspaceDir);
  if (!ctxText) return SESSION_LENS_INSTRUCTIONS;
  return `${SESSION_LENS_INSTRUCTIONS}\n\n## Workspace Standards & Spec Context\n${ctxText}`;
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
  session(conv: Conversation, running?: RunningTurn): Promise<SessionIntrospectionView>;
  askSession(
    conv: Conversation,
    running: RunningTurn | undefined,
    q: { lens?: string; question?: string; refresh?: boolean },
  ): Promise<{ forkId: number; asOfEntryId: string; asOfBeatIndex: number }>;
  lenses: ReadonlyArray<{ id: BeatLensId; label: string }>;
  sessionLenses: ReadonlyArray<{ id: SessionLensId; label: string }>;
}

export function createBeatLens(agent: DurableAgent, options: BeatLensOptions = {}): BeatLens {
  const lenses = new Map<string, Lens>();
  const sessionStates = new Map<number, SessionLensState>();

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

  function runForkQuestion<T extends { answer?: string; error?: string }>(
    fork: Conversation,
    question: string,
    qa: T,
    onDone: () => void,
  ): void {
    void agent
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
      .finally(onDone);
  }

  /**
   * Ask a turn-level lens or free question about the single finished beat whose answer is
   * `answerEntryId`. Returns once the question is accepted; the answer lands
   * in `beats()` when the fork's turn settles.
   */
  async function ask(
    conv: Conversation,
    running: RunningTurn | undefined,
    answerEntryId: string,
    q: { lens?: string; question?: string },
  ): Promise<{ forkId: number }> {
    const lensDef = BEAT_LENSES.find((l) => l.id === q.lens);
    if (q.lens && !lensDef) {
      const isSessionLens = SESSION_LENSES.some((l) => l.id === q.lens);
      throw new Error(
        isSessionLens
          ? `Lens "${q.lens}" is a whole-session lens; use POST /api/beats/session/ask`
          : `Unknown lens "${q.lens}"`,
      );
    }
    const question = lensDef?.question ?? q.question?.trim();
    if (!question) {
      throw new Error("Ask a lens or a question");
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
        lens.fork = await agent.fork(at, {
          from: conv,
          tools: [],
          instructions: BEAT_LENS_INSTRUCTIONS,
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
    runForkQuestion(fork, question, qa, () => {
      current.asking = false;
    });
    return { forkId: fork.id };
  }

  async function session(
    conv: Conversation,
    running?: RunningTurn,
  ): Promise<SessionIntrospectionView> {
    const list = await beats(conv, running);
    const finished = list.filter((b) => b.status === "finished" && Boolean(b.answerEntryId));
    const latest = finished.at(-1);
    const convId = Number(conv.id);
    const state = sessionStates.get(convId);
    const stale = Boolean(state && latest?.answerEntryId && state.asOfEntryId !== latest.answerEntryId);

    return {
      conversationId: convId,
      totalBeats: list.length,
      finishedBeats: finished.length,
      ...(latest?.answerEntryId ? { latestAnswerEntryId: latest.answerEntryId } : {}),
      ...(latest ? { latestBeatIndex: latest.index } : {}),
      ...(state
        ? {
            forkId: state.fork.id,
            asOfEntryId: state.asOfEntryId,
            asOfBeatIndex: state.asOfBeatIndex,
            stale,
            asking: state.asking,
            qa: state.qa,
          }
        : {
            stale: false,
            asking: false,
            qa: [],
          }),
    };
  }

  /**
   * Ask a whole-session `spec-distill` lens or free question across the ENTIRE
   * conversation up through the latest finished beat. Re-forks cleanly whenever
   * new beats have landed since the previous snapshot or when `refresh: true`.
   */
  async function askSession(
    conv: Conversation,
    running: RunningTurn | undefined,
    q: { lens?: string; question?: string; refresh?: boolean },
  ): Promise<{ forkId: number; asOfEntryId: string; asOfBeatIndex: number }> {
    const lensDef = SESSION_LENSES.find((l) => l.id === q.lens);
    if (q.lens && !lensDef) {
      throw new Error(`Unknown session lens "${q.lens}"`);
    }
    const question = lensDef?.question ?? q.question?.trim();
    if (!question) {
      throw new Error("Ask a session lens or a question");
    }

    const entries = await allEntries(conv);
    const list = await beats(conv, running);
    const latest = [...list].reverse().find((b) => b.status === "finished" && Boolean(b.answerEntryId));
    if (!latest?.answerEntryId) {
      throw new Error("No finished beats yet in this conversation to introspect.");
    }

    const at = entries.find((e) => String(e.id) === latest.answerEntryId)?.id;
    if (at === undefined) {
      throw new Error(`Latest finished entry ${latest.answerEntryId} is not in this conversation`);
    }

    const convId = Number(conv.id);
    let state = sessionStates.get(convId);
    if (state?.asking) {
      throw new Error("Still answering the current session introspection question.");
    }

    const needsNewFork =
      !state || q.refresh === true || state.asOfEntryId !== latest.answerEntryId;

    if (needsNewFork) {
      const fork = await agent.fork(at, {
        from: conv,
        tools: [],
        instructions: buildSessionInstructions(options.workspaceDir),
      });
      state = {
        fork,
        asOfEntryId: latest.answerEntryId,
        asOfBeatIndex: latest.index,
        asking: false,
        qa: [],
      };
      sessionStates.set(convId, state);
    }

    const current = state!;
    if (lensDef && current.qa.some((x) => x.lens === lensDef.id)) {
      throw new Error(
        `"${lensDef.label}" was already run up to beat ${current.asOfBeatIndex}; pass refresh: true to re-run.`,
      );
    }

    const qa: SessionQa = { ...(lensDef ? { lens: lensDef.id } : {}), question };
    current.asking = true;
    current.qa.push(qa);
    runForkQuestion(current.fork, question, qa, () => {
      current.asking = false;
    });

    return {
      forkId: current.fork.id,
      asOfEntryId: current.asOfEntryId,
      asOfBeatIndex: current.asOfBeatIndex,
    };
  }

  return {
    beats,
    ask,
    session,
    askSession,
    lenses: BEAT_LENSES.map(({ id, label }) => ({ id, label })),
    sessionLenses: SESSION_LENSES.map(({ id, label }) => ({ id, label })),
  };
}
