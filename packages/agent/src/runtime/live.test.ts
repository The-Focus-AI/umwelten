import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { MemoryStorage, type LiveState, type ToolSlot } from "@earendil-works/pi-durable";
import { tool } from "@umwelten/pi";
import { z } from "zod";
import { DurableAgent } from "../durable/durable-agent.js";
import {
  extractModelMessageText,
  extractModelMessageThinking,
  hasRunningTool,
  observeLiveGeneration,
} from "./live.js";

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

describe("runtime/live (extractModelMessageText, hasRunningTool, observeLiveGeneration)", () => {
  const agentsToClose: DurableAgent[] = [];

  afterEach(async () => {
    while (agentsToClose.length > 0) {
      await agentsToClose.pop()!.close().catch(() => {});
    }
  });

  it("extracts text from strings and content block arrays", () => {
    expect(extractModelMessageText("hello")).toBe("hello");
    expect(
      extractModelMessageText([
        { type: "text", text: "part 1 " },
        { type: "toolCall", id: "1", name: "x" },
        { type: "text", text: "part 2" },
      ]),
    ).toBe("part 1 part 2");
    expect(extractModelMessageText(null)).toBe("");
    expect(extractModelMessageText(42)).toBe("");
  });

  it("detects active vs done tool slots in hasRunningTool", () => {
    expect(hasRunningTool(undefined)).toBe(false);
    expect(hasRunningTool({})).toBe(false);
    expect(hasRunningTool({ tools: [] })).toBe(false);
    expect(
      hasRunningTool({
        tools: [{ callId: "c1", name: "lookup", status: "done" }],
      }),
    ).toBe(false);

    const activeStatuses: Array<ToolSlot["status"]> = [
      "pending",
      "running",
      "sleeping",
      "waiting",
    ];
    for (const status of activeStatuses) {
      const state: LiveState = {
        tools: [{ callId: "c1", name: "lookup", status }],
      };
      expect(hasRunningTool(state)).toBe(true);
    }

    expect(
      hasRunningTool({
        tools: [{ callId: "c1", name: "parent", status: "done" }],
        nestedTools: [
          {
            callId: "c1/sub",
            name: "child",
            status: "running",
            parentCallId: "c1",
            parentTaskId: 1 as never,
            taskId: 2 as never,
            arguments: {},
          },
        ],
      }),
    ).toBe(true);
  });

  it("streams incremental deltas, flushes trailing committed text, and emits lifecycle callbacks", async () => {
    const faux = fauxProvider({
      provider: "faux-live",
      models: [{ id: "m1" }],
      tokensPerSecond: 60,
      tokenSize: { min: 3, max: 5 },
    });

    const longText =
      "First sentence streams incrementally over progress commits. Second sentence ends cleanly with trailing tokens.";
    let callSeq = 0;
    const brain: FauxResponseFactory = (context) => {
      faux.appendResponses([brain]);
      const last = context.messages.at(-1);
      if (last?.role === "toolResult") {
        return fauxAssistantMessage(longText);
      }
      const lastUser =
        context.messages
          .filter((m) => m.role === "user")
          .map((m) => contentText(m.content))
          .at(-1) ?? "";
      if (lastUser.includes("use-tool")) {
        return fauxAssistantMessage(
          [
            fauxText("Checking tool. "),
            fauxToolCall("ping", { target: "db" }, { id: `call-${++callSeq}` }),
          ],
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage("Instant short reply.");
    };
    faux.setResponses([brain]);

    const agent = await DurableAgent.open({
      id: "live-test",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux-live", modelId: "m1" },
      tools: {
        ping: tool({
          description: "Ping a target",
          inputSchema: z.object({ target: z.string() }),
          execute: async ({ target }) => ({ ok: true, target }),
        }),
      },
    });
    agentsToClose.push(agent);

    const conv = await agent.root(BACKGROUND_CONTEXT);

    // Seed an initial turn before attaching observer to verify history is not re-emitted.
    await agent.ask("prior turn", { conversation: conv });

    const starts: string[] = [];
    const ends: string[] = [];
    const deltas: string[] = [];
    const toolSnapshots: ToolSlot[][] = [];
    const committed: Array<{ id: number; role: "user" | "model"; text: string }> = [];

    const sub = await observeLiveGeneration(
      agent.harness,
      conv.id,
      {
        onRunStart(taskId) {
          starts.push(taskId);
        },
        onTextDelta(delta) {
          deltas.push(delta);
        },
        onTools(tools) {
          toolSnapshots.push(tools);
        },
        onRunEnd(taskId) {
          ends.push(taskId);
        },
        onCommittedEntry(entry) {
          committed.push(entry);
        },
      },
      BACKGROUND_CONTEXT,
    );

    try {
      await agent.ask("please use-tool now", { conversation: conv });
      await new Promise<void>((r) => queueMicrotask(r));

      // Each generation round in the tool loop has its own GenerationTask taskId
      expect(starts.length).toBe(2);
      expect(ends).toEqual(starts);

      const joined = deltas.join("");
      expect(joined).toContain("Checking tool.");
      expect(joined).toContain(longText);
      // Multiple deltas confirm incremental streaming + trailing flush rather than a single dump
      expect(deltas.length).toBeGreaterThanOrEqual(3);

      const sawPingTool = toolSnapshots.some((slots) =>
        slots.some((t) => t.name === "ping"),
      );
      expect(sawPingTool).toBe(true);
      const sawDoneTool = toolSnapshots.some((slots) =>
        slots.some((t) => t.name === "ping" && t.status === "done"),
      );
      expect(sawDoneTool).toBe(true);

      // Only new turns after attachment appear in onCommittedEntry
      expect(committed.some((e) => e.text === "prior turn")).toBe(false);
      expect(committed.some((e) => e.role === "user" && e.text === "please use-tool now")).toBe(true);
      expect(committed.some((e) => e.role === "model" && e.text === longText)).toBe(true);
    } finally {
      sub.detach();
    }
  });

  it("flushes trailing committed AssistantEntry text even when generation finishes faster than PROGRESS_COMMIT", async () => {
    const faux = fauxProvider({
      provider: "faux-fast",
      models: [{ id: "m1" }],
      tokensPerSecond: 100000,
      tokenSize: { min: 20, max: 40 },
    });
    const fastAnswer = "Fast reply that finishes before 100ms progress throttle.";
    faux.setResponses([fauxAssistantMessage(fastAnswer)]);

    const agent = await DurableAgent.open({
      id: "live-fast-test",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux-fast", modelId: "m1" },
    });
    agentsToClose.push(agent);

    const conv = await agent.root(BACKGROUND_CONTEXT);
    const deltas: string[] = [];

    const sub = await observeLiveGeneration(
      agent.harness,
      conv.id,
      {
        onTextDelta(delta) {
          deltas.push(delta);
        },
      },
      BACKGROUND_CONTEXT,
    );

    try {
      await agent.ask("hi", { conversation: conv });
      await new Promise<void>((r) => queueMicrotask(r));
      expect(deltas.join("")).toBe(fastAnswer);
    } finally {
      sub.detach();
    }
  });

  it("extracts thinking blocks and streams onThinkingDelta with trailing flush", async () => {
    expect(
      extractModelMessageThinking([
        { type: "thinking", thinking: "Step 1. " },
        { type: "text", text: "Visible" },
        { type: "reasoning", text: "Step 2." },
      ]),
    ).toBe("Step 1. Step 2.");
    expect(extractModelMessageThinking("plain")).toBe("");

    const faux = fauxProvider({
      provider: "faux-think",
      models: [{ id: "m1" }],
      tokensPerSecond: 100000,
      tokenSize: { min: 15, max: 30 },
    });
    const thought = "Analyzing boundary conditions before replying.";
    const answer = "Boundary checked.";
    faux.setResponses([
      fauxAssistantMessage([fauxThinking(thought), fauxText(answer)]),
    ]);

    const agent = await DurableAgent.open({
      id: "live-think-test",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux-think", modelId: "m1" },
    });
    agentsToClose.push(agent);

    const conv = await agent.root(BACKGROUND_CONTEXT);
    const thinkingDeltas: string[] = [];
    const textDeltas: string[] = [];
    const committedThinking: string[] = [];

    const sub = await observeLiveGeneration(
      agent.harness,
      conv.id,
      {
        onThinkingDelta(delta) {
          thinkingDeltas.push(delta);
        },
        onTextDelta(delta) {
          textDeltas.push(delta);
        },
        onCommittedEntry(entry) {
          if (entry.thinking) committedThinking.push(entry.thinking);
        },
      },
      BACKGROUND_CONTEXT,
    );

    try {
      await agent.ask("think about boundaries", { conversation: conv });
      await new Promise<void>((r) => queueMicrotask(r));
      expect(thinkingDeltas.join("")).toBe(thought);
      expect(textDeltas.join("")).toBe(answer);
      expect(committedThinking).toEqual([thought]);
    } finally {
      sub.detach();
    }
  });
});
