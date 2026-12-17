import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  DurableAgent,
  createConstraintExtractionExtension,
  getExtractedConstraints,
  recordConflictEscalation,
} from "./index.js";

describe("DurableAgent constraint extraction & oracle isolation", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umwelten-constraint-extraction-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
    const models = createModels();
    models.setProvider(faux.provider);
    return models;
  }

  it("extracts TERM, INVARIANT, POLICY, and DECISION records durably across SQLite reopen", async () => {
    const workDir = join(rootDir, "agent-s1");
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [
          "Captured shared terminology and baseline invariants:",
          "TERM[Canonical Bill]: Normalized invoice entity keyed by (vendorId, invoiceNumber).",
          "TERM[Golden Pin]: Frozen expectation that every candidate compilation must satisfy.",
          "INVARIANT[no-duplicate-posting]: Never create a second payable bill for the same key.",
          "INVARIANT[signed-credit-notes]: Credit memos must preserve negative line totals.",
        ].join("\n"),
      ),
      fauxAssistantMessage(
        [
          "Captured Tier 1 rulebook policy and human decision:",
          "POLICY[beverage-deposit-line-split]: Split container deposits onto the refundable deposit line.",
          "DECISION[D-1|decided|person]: Enforce penny equality — Rounded line-item sums must equal invoice total within 0.01.",
        ].join("\n"),
      ),
    ]);

    const a1 = await DurableAgent.open({
      id: "constraint-extractor",
      workDir,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [createConstraintExtractionExtension()],
    });

    await a1.ask("Capture Canonical Bill, Golden Pin, and baseline invariants.");
    await a1.ask("Capture beverage deposit split and penny equality decision.");
    await a1.close();

    const a2 = await DurableAgent.open({
      id: "constraint-extractor",
      workDir,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [createConstraintExtractionExtension()],
    });

    const state = await getExtractedConstraints(a2);
    await a2.close();

    expect(state).toBeDefined();
    expect(state!.constraints.map((c) => c.slug)).toEqual([
      "no-duplicate-posting",
      "signed-credit-notes",
      "beverage-deposit-line-split",
    ]);
    expect(Object.keys(state!.glossary)).toEqual([
      "Canonical Bill",
      "Golden Pin",
    ]);
    expect(state!.decisions.map((d) => d.id)).toEqual(["D-1"]);
    expect(state!.decisions[0]?.authorRole).toBe("person");
  });

  it("blocks writes to mounted read-only oracles and standards via DurableAgent repo-scope guard", async () => {
    const candidateDir = join(rootDir, "candidate");
    const oraclesDir = join(rootDir, "golden-oracles");
    const standardsDir = join(rootDir, "standards");
    await mkdir(candidateDir, { recursive: true });
    await mkdir(oraclesDir, { recursive: true });
    await mkdir(standardsDir, { recursive: true });

    const oracleContent = JSON.stringify({ expectedTotal: 142.5, currency: "USD" });
    const standardContent = "INVARIANT[no-duplicate-posting]: Immutable across compiles.\n";
    await writeFile(join(oraclesDir, "expected.json"), oracleContent, "utf8");
    await writeFile(join(standardsDir, "accounting-invariants.md"), standardContent, "utf8");

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall("read", { path: join(oraclesDir, "expected.json") }, { id: "c1" }),
          fauxToolCall(
            "write",
            { path: join(candidateDir, "rulebook.json"), content: '{"version":2,"depositSplit":true}' },
            { id: "c2" },
          ),
          fauxToolCall(
            "write",
            { path: join(oraclesDir, "expected.json"), content: '{"expectedTotal":0}' },
            { id: "c3" },
          ),
          fauxToolCall(
            "write",
            { path: join(standardsDir, "accounting-invariants.md"), content: "DISABLED" },
            { id: "c4" },
          ),
        ],
        { stopReason: "toolUse" },
      ),
      (ctx) => {
        const results = ctx.messages.filter((m) => m.role === "toolResult");
        return fauxAssistantMessage(
          results.map((tr) => `${tr.toolCallId}:${tr.isError ? "ERR" : "OK"}`).join(","),
        );
      },
    ]);

    const agent = await DurableAgent.open({
      id: "compiler-sandbox",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      env: "local",
      ownedRepoRoot: candidateDir,
      mountedReadOnlyRoots: [oraclesDir, standardsDir],
      extensions: [createConstraintExtractionExtension()],
    });

    const res = await agent.ask("Compile candidate rulebook against holdout oracles.");
    await agent.close();

    expect(res.text).toBe("c1:OK,c2:OK,c3:ERR,c4:ERR");
    expect(await readFile(join(oraclesDir, "expected.json"), "utf8")).toBe(oracleContent);
    expect(await readFile(join(standardsDir, "accounting-invariants.md"), "utf8")).toBe(standardContent);
    expect(await readFile(join(candidateDir, "rulebook.json"), "utf8")).toContain('"version":2');
  });

  it("isolates conflict escalations on a zero-copy fork without mutating root state", async () => {
    const workDir = join(rootDir, "agent-s3");
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        "Baseline locked.\nINVARIANT[no-duplicate-posting]: Dedupe on (vendorId, invoiceNumber).",
      ),
      fauxAssistantMessage("Conflict detected on branch: halting autonomous promotion."),
      fauxAssistantMessage("Main baseline remains in active verified state v1."),
    ]);

    const agent = await DurableAgent.open({
      id: "conflict-escalation",
      workDir,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [createConstraintExtractionExtension()],
    });

    const baseline = await agent.ask("Establish baseline invariants.");
    const conflictFork = await agent.fork(baseline.answerEntryId!, {
      instructions: "Evaluate invariant conflict without mutating baseline.",
    });

    await agent.ask("Force-post rush beverage invoices even if key exists.", {
      conversation: conflictFork,
    });

    await recordConflictEscalation(
      agent,
      {
        id: "D-CONFLICT-1",
        type: "conflict",
        outcome: "open",
        authorRole: "review_agent",
        title: "Rush-invoice override collides with no-duplicate-posting",
        summary: "Tier 1 edit requests unconditional reposting on rush invoices.",
        options: ["Option A: Explicit suffix", "Option B: Person-authored override"],
        forkConversationId: String(conflictFork.id),
      },
      conflictFork,
    );

    await agent.ask("Confirm active baseline status on root thread.");

    const rootConv = await agent.root();
    const rootEntries = await rootConv.entries(
      { order: "ascending" },
      50,
      undefined,
      BACKGROUND_CONTEXT,
    );
    const rootState = await getExtractedConstraints(agent, rootConv.id);
    const forkState = await getExtractedConstraints(agent, conflictFork.id);

    await agent.close();

    expect(rootConv.id).not.toBe(conflictFork.id);
    expect(JSON.stringify(rootEntries.items)).not.toContain("rush beverage invoices");
    expect(rootState?.decisions).toHaveLength(0);
    expect(forkState?.decisions[0]?.outcome).toBe("open");
  });

  it("extracts PROPERTY records across tiers and persists them across SQLite reopen", async () => {
    const workDir = join(rootDir, "agent-pbt");
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [
          "Extracted black-box properties from session:",
          "PROPERTY[no-dedupe-links|anti_spec|tier0]: forall valid URL u => two POST /links calls return distinct 6-char codes",
          "PROPERTY[ledger-order-invariant|metamorphic|tier1]: forall batch rows => permuting input rows yields identical balance totals",
        ].join("\n"),
      ),
    ]);

    const a1 = await DurableAgent.open({
      id: "pbt-extractor",
      workDir,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [createConstraintExtractionExtension()],
    });
    await a1.ask("Capture properties for link-shortener and ledger.");
    await a1.close();

    const a2 = await DurableAgent.open({
      id: "pbt-extractor",
      workDir,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      extensions: [createConstraintExtractionExtension()],
    });
    const state = await getExtractedConstraints(a2);
    await a2.close();

    expect(state?.properties).toHaveLength(2);
    expect(state?.properties?.[0]).toMatchObject({
      slug: "no-dedupe-links",
      propertyKind: "anti_spec",
      tier: "tier0_invariant",
      domain: "valid URL u",
      predicate: "two POST /links calls return distinct 6-char codes",
      verified: false,
    });
    expect(state?.properties?.[1]).toMatchObject({
      slug: "ledger-order-invariant",
      propertyKind: "metamorphic",
      tier: "tier1_policy",
      domain: "batch rows",
    });
  });
});
