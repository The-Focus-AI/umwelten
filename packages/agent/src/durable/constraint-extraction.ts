import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { contentText } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  defineDocFamily,
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  UserEntry,
  type Conversation,
  type ConversationDocFamilyToken,
  type ConversationId,
  type EntryId,
  type Extension,
} from "@earendil-works/pi-durable";
import type { DurableAgent } from "./durable-agent.js";

export type ConstraintTier = "tier0_invariant" | "tier1_policy" | "tier2_adapter";

export type PropertyKind =
  | "invariant"
  | "anti_spec"
  | "metamorphic"
  | "roundtrip"
  | "state_machine";

export type ExtractedConstraint = {
  slug: string;
  tier: ConstraintTier;
  statement: string;
  source: "transcript" | "code";
  ubiquitousTerms: string[];
  turnEntryId: number;
};

export type ExtractedProperty = {
  slug: string;
  tier: ConstraintTier;
  propertyKind: PropertyKind;
  domain: string;
  predicate: string;
  source: "transcript" | "code";
  verified: boolean;
  counterexample?: string;
  turnEntryId: number;
};

export type DecisionRecord = {
  id: string;
  type: "choice" | "conflict" | "risk";
  outcome: "decided" | "open" | "intended";
  authorRole: "person" | "coding_agent" | "review_agent";
  title: string;
  summary: string;
  options: string[];
  forkConversationId: string | null;
};

export type ExtractedConstraintsState = {
  constraints: ExtractedConstraint[];
  decisions: DecisionRecord[];
  glossary: Record<string, string>;
  properties?: ExtractedProperty[];
};

export const ExtractedConstraintsDoc: ConversationDocFamilyToken<
  ExtractedConstraintsState,
  null
> = defineDocFamily<ExtractedConstraintsState, null>({
  kind: "umwelten.constraints",
  version: 1,
  family: true,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    constraints: [],
    decisions: [],
    glossary: {},
    properties: [],
  }),
  checkpointWhen: () => true,
});

export interface TurnExtractionInput {
  lastUserText: string;
  lastAssistantText: string;
  answerEntryId: number;
}

export interface TurnExtractionResult {
  constraints: ExtractedConstraint[];
  decisions: DecisionRecord[];
  glossary: Record<string, string>;
  properties?: ExtractedProperty[];
}

export type ConstraintExtractorFn = (
  input: TurnExtractionInput,
) => Promise<TurnExtractionResult> | TurnExtractionResult;

function normalizeTierTag(raw: string): ConstraintTier {
  const norm = raw.trim().toLowerCase();
  if (norm === "tier0" || norm === "tier0_invariant" || norm === "0") {
    return "tier0_invariant";
  }
  if (norm === "tier2" || norm === "tier2_adapter" || norm === "2") {
    return "tier2_adapter";
  }
  return "tier1_policy";
}

function normalizePropertyKind(raw: string): PropertyKind {
  const norm = raw.trim().toLowerCase();
  if (
    norm === "invariant" ||
    norm === "anti_spec" ||
    norm === "metamorphic" ||
    norm === "roundtrip" ||
    norm === "state_machine"
  ) {
    return norm;
  }
  return "invariant";
}

/**
 * Deterministic extractor for structured `/grill-with-docs` and `spec-extract` turns.
 */
export function defaultHeuristicConstraintExtractor(
  input: TurnExtractionInput,
): TurnExtractionResult {
  const combined = `${input.lastUserText}\n${input.lastAssistantText}`;
  const glossary: Record<string, string> = {};
  const constraints: ExtractedConstraint[] = [];
  const decisions: DecisionRecord[] = [];
  const properties: ExtractedProperty[] = [];
  const turnTerms: string[] = [];

  for (const rawLine of combined.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const termMatch = line.match(/^TERM\[([^\]]+)\]:\s*(.+)$/);
    if (termMatch) {
      const termName = termMatch[1].trim();
      glossary[termName] = termMatch[2].trim();
      turnTerms.push(termName);
      continue;
    }

    const invMatch = line.match(/^INVARIANT\[([a-z0-9-]+)\]:\s*(.+)$/i);
    if (invMatch) {
      constraints.push({
        slug: invMatch[1].toLowerCase(),
        tier: "tier0_invariant",
        statement: invMatch[2].trim(),
        source: "transcript",
        ubiquitousTerms: [...turnTerms],
        turnEntryId: input.answerEntryId,
      });
      continue;
    }

    const polMatch = line.match(/^POLICY\[([a-z0-9-]+)\]:\s*(.+)$/i);
    if (polMatch) {
      constraints.push({
        slug: polMatch[1].toLowerCase(),
        tier: "tier1_policy",
        statement: polMatch[2].trim(),
        source: "transcript",
        ubiquitousTerms: [...turnTerms],
        turnEntryId: input.answerEntryId,
      });
      continue;
    }

    const adpMatch = line.match(/^ADAPTER\[([a-z0-9-]+)\]:\s*(.+)$/i);
    if (adpMatch) {
      constraints.push({
        slug: adpMatch[1].toLowerCase(),
        tier: "tier2_adapter",
        statement: adpMatch[2].trim(),
        source: "code",
        ubiquitousTerms: [...turnTerms],
        turnEntryId: input.answerEntryId,
      });
      continue;
    }

    const propMatch = line.match(
      /^PROPERTY\[([a-z0-9-]+)\|([a-z_]+)\|([^\]]+)\]:\s*(.+?)\s*=>\s*(.+)$/i,
    );
    if (propMatch) {
      const domain = propMatch[4]!.trim().replace(/^forall\s+/i, "");
      properties.push({
        slug: propMatch[1]!.toLowerCase(),
        propertyKind: normalizePropertyKind(propMatch[2]!),
        tier: normalizeTierTag(propMatch[3]!),
        domain,
        predicate: propMatch[5]!.trim(),
        source: "transcript",
        verified: false,
        turnEntryId: input.answerEntryId,
      });
      continue;
    }

    const decMatch = line.match(
      /^DECISION\[([^|\]]+)\|([^|\]]+)\|([^\]]+)\]:\s*([^—-]+?)\s*[—-]\s*(.+)$/,
    );
    if (decMatch) {
      const outcomeRaw = decMatch[2].trim();
      const roleRaw = decMatch[3].trim();
      const outcome =
        outcomeRaw === "open" || outcomeRaw === "intended"
          ? outcomeRaw
          : "decided";
      const authorRole =
        roleRaw === "coding_agent" || roleRaw === "review_agent"
          ? roleRaw
          : "person";
      decisions.push({
        id: decMatch[1].trim(),
        type: outcome === "open" ? "conflict" : "choice",
        outcome,
        authorRole,
        title: decMatch[4].trim(),
        summary: decMatch[5].trim(),
        options: [],
        forkConversationId: null,
      });
    }
  }

  for (const c of constraints) {
    c.ubiquitousTerms = Array.from(
      new Set([...c.ubiquitousTerms, ...turnTerms]),
    );
  }

  return { constraints, decisions, glossary, properties };
}

/**
 * Durable post-turn fan-out task that extracts constraints, glossary terms, and decisions
 * into SQLite-backed `ExtractedConstraintsDoc` after every committed generation run.
 */
export function createConstraintExtractionExtension(
  extractorFn: ConstraintExtractorFn = defaultHeuristicConstraintExtractor,
): Extension {
  const ExtractProbeTask = defineTask<
    { first: EntryId; answer: EntryId; last: EntryId },
    { phase: "probe" },
    void
  >({
    name: "umwelten.extract-probe",
    version: 1,
    initial: () => ({ phase: "probe" }),
    phases: {
      async probe(task, runtime, ctx) {
        const page = await runtime.entries(
          {
            minEntryId: task.input.first,
            maxEntryId: task.input.last,
            order: "ascending",
          },
          50,
          undefined,
          ctx,
        );

        let lastUserText = "";
        let lastAssistantText = "";
        for (const entry of page.items) {
          if (UserEntry.is(entry) && entry.model?.[0]?.role === "user") {
            lastUserText = contentText(entry.model[0].content);
          } else if (
            AssistantEntry.is(entry) &&
            entry.model?.[0]?.role === "assistant"
          ) {
            const asst = entry.model[0];
            lastAssistantText = asst.content
              .filter(
                (
                  b,
                ): b is Extract<(typeof asst.content)[number], { type: "text" }> =>
                  b.type === "text",
              )
              .map((b) => b.text)
              .join("\n");
          }
        }

        const extracted = await extractorFn({
          lastUserText,
          lastAssistantText,
          answerEntryId: Number(task.input.answer),
        });

        await runtime.commit(async (tx) => {
          const doc = await tx.doc(
            ExtractedConstraintsDoc,
            runtime.conversationId,
            "default",
            null,
          );

          for (const nextConstraint of extracted.constraints) {
            const existingIdx = doc.constraints.findIndex(
              (c) => c.slug === nextConstraint.slug,
            );
            if (existingIdx >= 0) {
              doc.constraints[existingIdx] = nextConstraint;
            } else {
              doc.constraints.push(nextConstraint);
            }
          }

          for (const [term, def] of Object.entries(extracted.glossary)) {
            doc.glossary[term] = def;
          }

          for (const nextDec of extracted.decisions) {
            const existingIdx = doc.decisions.findIndex(
              (d) => d.id === nextDec.id,
            );
            if (existingIdx >= 0) {
              doc.decisions[existingIdx] = nextDec;
            } else {
              doc.decisions.push(nextDec);
            }
          }

          doc.properties ??= [];
          for (const nextProp of extracted.properties ?? []) {
            const existingIdx = doc.properties.findIndex(
              (p) => p.slug === nextProp.slug,
            );
            if (existingIdx >= 0) {
              doc.properties[existingIdx] = nextProp;
            } else {
              doc.properties.push(nextProp);
            }
          }

          return {
            status: "terminal",
            outcome: { status: "completed", result: undefined },
          };
        }, ctx);
      },
    },
    async abort(_task, runtime, ctx) {
      await runtime.commit(
        () => ({
          status: "terminal",
          outcome: { status: "aborted", reason: "extract probe aborted" },
        }),
        ctx,
      );
    },
  });

  return defineExtension({
    name: "umwelten.constraint-extraction",
    tasks: [ExtractProbeTask],
    hooks: [
      hook(GenerationTask, {
        afterRun(run) {
          return {
            tasks: [
              hookTask(ExtractProbeTask, {
                first: run.first,
                answer: run.answer,
                last: run.last,
              }),
            ],
          };
        },
      }),
    ],
  });
}

export async function getExtractedConstraints(
  agent: DurableAgent,
  conversationId?: ConversationId,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<ExtractedConstraintsState | undefined> {
  const convId = conversationId ?? (await agent.root(ctx)).id;
  return agent.harness.snapshot(
    ExtractedConstraintsDoc,
    convId,
    "default",
    ctx,
  );
}

export async function recordConflictEscalation(
  agent: DurableAgent,
  decision: Omit<DecisionRecord, "forkConversationId" | "options"> & {
    options?: string[];
    forkConversationId?: string | null;
  },
  conversation?: Conversation,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<void> {
  const conv = conversation ?? (await agent.root(ctx));
  await conv.commit(async (tx) => {
    const doc = await tx.doc(
      ExtractedConstraintsDoc,
      conv.id,
      "default",
      null,
    );
    const record: DecisionRecord = {
      ...decision,
      options: decision.options ?? [],
      forkConversationId: decision.forkConversationId ?? String(conv.id),
    };
    const existingIdx = doc.decisions.findIndex((d) => d.id === record.id);
    if (existingIdx >= 0) {
      doc.decisions[existingIdx] = record;
    } else {
      doc.decisions.push(record);
    }
  }, ctx);
}
