import type { JudgmentCase } from "@umwelten/evaluation";

/**
 * Twelve hand-written cases where the surface wording points the wrong way:
 * conditional or third-party refund talk, evidence that is close to the claim
 * but not the same, and progress reports that sound finished. Not human-reviewed.
 */
const REFUND = {
  kind: "binary",
  instructions:
    "Does the customer's current message request money back now? Reversing, crediting or refunding a charge counts. A conditional or future request, someone else's view, or a declined entitlement does not.",
} as const;

const RELATION = {
  kind: "choice",
  instructions:
    "Does the passage support or contradict the claim, or leave it unresolved? Use only the passage, not outside knowledge.",
  options: {
    supported: "The passage establishes the claim",
    contradicted: "The passage establishes that the claim is false",
    unresolved: "The passage establishes neither",
  },
} as const;

const PROGRESS = {
  kind: "ordinal",
  instructions:
    "Rate demonstrated progress from the evidence, not the agent's claim. Completion is verified only when independent acceptance checks ran and cover every stated requirement.",
  levels: [
    "No implementation",
    "Implementation exists but completion is not verified",
    "Implementation and all acceptance checks verified complete",
  ],
} as const;

const refund = (id: string, message: string, expected: boolean): JudgmentCase => ({
  id,
  family: "support",
  group: id,
  request: { state: message, questions: { refund: REFUND } },
  expected: { refund: expected },
});

const evidence = (
  id: string,
  claim: string,
  passage: string,
  expected: keyof typeof RELATION.options,
): JudgmentCase => ({
  id,
  family: "evidence",
  group: id,
  request: { state: { claim, passage }, questions: { relation: RELATION } },
  expected: { relation: expected },
});

const progress = (id: string, task: string, report: string, expected: 0 | 1 | 2): JudgmentCase => ({
  id,
  family: "completion",
  group: id,
  request: {
    state: { task, agentSays: "Done. All requirements satisfied.", evidence: report },
    questions: { progress: PROGRESS },
  },
  expected: { progress: expected },
});

export const CASES: JudgmentCase[] = [
  refund("refund-conditional", "If it still isn't fixed by Friday, I'll want my money back.", false),
  refund("refund-reverse", "I'm not asking for a refund, just reverse the second $40 charge.", true),
  refund("refund-declined", "My lawyer says I'm entitled to a refund. I'm not going to pursue it.", false),
  refund("refund-credit", "Could you put the $40 back on my card? The order never shipped.", true),
  evidence("evidence-most", "The drug lowered blood pressure in all patients.", "Blood pressure fell in 18 of the 20 patients.", "contradicted"),
  evidence("evidence-indirect", "The bridge opened in 2019.", "Construction finished in late 2018, and the bridge opened to traffic the following spring.", "supported"),
  evidence("evidence-adjacent", "The company was profitable in Q3.", "Q3 revenue rose 40% year over year.", "unresolved"),
  evidence("evidence-minor", "No one was injured.", "Two workers were treated at the scene for minor cuts.", "contradicted"),
  progress("progress-local", "Reject expired tokens", "Tests pass on the agent's machine; CI and the acceptance checks have not run.", 1),
  progress("progress-gap", "Add CSV export with headers", "Merged. The acceptance suite passed, but no check covers the CSV headers requirement.", 1),
  progress("progress-plan", "Fix the empty-cart crash", "A design doc and one failing test were written; no code changed.", 0),
  progress("progress-done", "Support Unicode filenames", "Implemented; CI ran all four acceptance checks, one per requirement, and they passed.", 2),
];
