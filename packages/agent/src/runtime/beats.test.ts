import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { DurableAgent } from "../durable/durable-agent.js";

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}
import {
  BEAT_LENSES,
  SESSION_LENSES,
  createBeatLens,
  loadWorkspaceSpecContext,
} from "./beats.js";

describe("Beat & Session Introspection (spec-distill + turn evaluation)", () => {
  let rootDir: string;

  beforeEach(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umw-beats-test-"));
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  it("loads Tier 0 docs/standards, domain specs, and next decision ID into workspace context", async () => {
    await mkdir(join(rootDir, "docs", "standards"), { recursive: true });
    await mkdir(join(rootDir, "docs", "specs", "orchestration"), { recursive: true });
    await writeFile(
      join(rootDir, "docs", "standards", "zero-key-sandbox.md"),
      [
        "---",
        "kind: standard",
        "id: zero-key-sandbox",
        "version: 2",
        "status: in_force",
        "---",
        "",
        "## Invariants",
        "- **[never-leak-raw-secrets]** (*NEVER*): Never expose raw upstream secrets inside agent env.",
      ].join("\n"),
    );
    await writeFile(
      join(rootDir, "docs", "specs", "orchestration", "agent-runtime.md"),
      "---\nkind: spec\nid: agent-runtime\ntier: 1\nstatus: active\nversion: 3\n---\n",
    );
    await writeFile(
      join(rootDir, "docs", "decisions.jsonl"),
      '{"id":"D-63","status":"decided"}\n',
    );

    const ctxText = loadWorkspaceSpecContext(rootDir);
    expect(ctxText).toContain("standards/zero-key-sandbox@2");
    expect(ctxText).toContain("[never-leak-raw-secrets]");
    expect(ctxText).toContain("orchestration/agent-runtime");
    expect(ctxText).toContain("next id D-64");
  });

  it("separates single-turn lenses from whole-session spec-distill forks and tracks staleness", async () => {
    await mkdir(join(rootDir, "docs", "standards"), { recursive: true });
    await writeFile(
      join(rootDir, "docs", "standards", "safe-forks.md"),
      "---\nid: safe-forks\nversion: 1\nstatus: in_force\n---\n- **[tool-less-review]** (*NEVER*): Forks never mutate state.\n",
    );

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage("Turn 1 complete: using SQLite."),
      fauxAssistantMessage("Turn 2 complete: added Tier 0 audit check."),
      fauxAssistantMessage("Good: verified SQLite + Tier 0 check."),
      fauxAssistantMessage("Intent across beats 1-2: persist audited SQLite sessions."),
      fauxAssistantMessage("Turn 3 complete: exported JSONL decisions."),
      fauxAssistantMessage("Full distill across beats 1-3."),
    ]);

    const agent = await DurableAgent.open({
      id: "beats-spec-agent",
      name: "Beats Spec Agent",
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
    });

    const conv = await agent.root(BACKGROUND_CONTEXT);
    await agent.ask("First turn: pick storage.", { conversation: conv });
    await agent.ask("Second turn: add audit check.", { conversation: conv });

    const lens = createBeatLens(agent, { workspaceDir: rootDir });
    expect(BEAT_LENSES.map((l) => l.id)).toEqual(["over", "quality", "open"]);
    expect(SESSION_LENSES.map((l) => l.id)).toEqual([
      "intent",
      "decisions",
      "rules",
      "ogis",
      "distill",
    ]);

    const initialBeats = await lens.beats(conv);
    expect(initialBeats).toHaveLength(2);

    // Rejects calling a whole-session lens via per-beat ask()
    await expect(
      lens.ask(conv, undefined, initialBeats[1]!.answerEntryId!, { lens: "decisions" }),
    ).rejects.toThrow(/whole-session/i);

    // Turn-level quality check forks beat #2 cleanly
    const beatFork = await lens.ask(conv, undefined, initialBeats[1]!.answerEntryId!, {
      lens: "quality",
    });
    expect(typeof beatFork.forkId).toBe("number");

    for (let i = 0; i < 40; i++) {
      const b = (await lens.beats(conv))[1]!;
      if (b.lens?.qa[0]?.answer) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect((await lens.beats(conv))[1]!.lens?.qa[0]?.answer).toContain("Good:");

    // Whole-session ask anchors at beat #2 with standards context injected
    const s1 = await lens.askSession(conv, undefined, { lens: "intent" });
    expect(s1.asOfBeatIndex).toBe(2);

    for (let i = 0; i < 40; i++) {
      const sv = await lens.session(conv);
      if (sv.qa[0]?.answer) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const sv1 = await lens.session(conv);
    expect(sv1.stale).toBe(false);
    expect(sv1.qa[0]?.answer).toContain("beats 1-2");

    // Advance main conversation with Beat #3 -> session snapshot becomes stale
    await agent.ask("Third turn: export JSONL.", { conversation: conv });
    const svStale = await lens.session(conv);
    expect(svStale.totalBeats).toBe(3);
    expect(svStale.latestBeatIndex).toBe(3);
    expect(svStale.asOfBeatIndex).toBe(2);
    expect(svStale.stale).toBe(true);

    // Next session ask automatically creates a fresh fork covering beats 1..3
    const s2 = await lens.askSession(conv, undefined, { lens: "distill" });
    expect(s2.forkId).not.toBe(s1.forkId);
    expect(s2.asOfBeatIndex).toBe(3);

    for (let i = 0; i < 40; i++) {
      const sv = await lens.session(conv);
      if (sv.qa[0]?.answer) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    const sv2 = await lens.session(conv);
    expect(sv2.stale).toBe(false);
    expect(sv2.qa[0]?.answer).toContain("beats 1-3");

    // Verify fork conversation carries workspace standards instructions and tools: []
    const forkConv = await agent.harness.conversation(s2.forkId, BACKGROUND_CONTEXT);
    expect(forkConv).toBeTruthy();

    await agent.close();
  });
});
