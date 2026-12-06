import { afterEach, describe, expect, it } from "vitest";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { MemoryStorage, type ToolSlot } from "@earendil-works/pi-durable";
import { tool } from "@umwelten/pi";
import { z } from "zod";
import {
  createOpenAiCompletionsHandler,
  serveAgent,
  type RunningAgentServer,
} from "./index.js";

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

describe("runtime/openai-compat (createOpenAiCompletionsHandler)", () => {
  const serversToClose: RunningAgentServer[] = [];

  afterEach(async () => {
    while (serversToClose.length > 0) {
      await serversToClose.pop()!.close().catch(() => {});
    }
  });

  it("streams OpenAI SSE chunks, handles non-streaming JSON, and executes durable tools", async () => {
    const faux = fauxProvider({
      provider: "faux-oai",
      models: [{ id: "assistant" }],
      tokensPerSecond: 60,
      tokenSize: { min: 3, max: 6 },
    });

    let callSeq = 0;
    const brain: FauxResponseFactory = (context) => {
      faux.appendResponses([brain]);
      const last = context.messages.at(-1);
      if (last?.role === "toolResult") {
        return fauxAssistantMessage(
          `Tool output received: ${contentText(last.content)}. Tail complete.`,
        );
      }
      const lastUser =
        context.messages
          .filter((m) => m.role === "user")
          .map((m) => contentText(m.content))
          .at(-1) ?? "";
      if (lastUser.includes("check status")) {
        return fauxAssistantMessage(
          [
            fauxText("Checking status. "),
            fauxToolCall("lookup_status", { service: "voice-edge" }, { id: `tc-${++callSeq}` }),
          ],
          { stopReason: "toolUse" },
        );
      }
      return fauxAssistantMessage(
        "Streaming OpenAI completion response across multiple chunks.",
      );
    };
    faux.setResponses([brain]);

    const observedTools: ToolSlot[][] = [];
    const completions: Array<{ stream: boolean; chars: number }> = [];

    let srv!: RunningAgentServer;
    const handler = createOpenAiCompletionsHandler({
      getAgent: () => srv.agent,
      defaultModel: "faux-oai:assistant",
      onTools({ tools }) {
        observedTools.push(tools);
      },
      onComplete({ stream, chars }) {
        completions.push({ stream, chars });
      },
    });

    srv = await serveAgent({
      id: "oai-compat-test",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux-oai", modelId: "assistant" },
      mcpServer: false,
      tools: {
        lookup_status: tool({
          description: "Lookup service status",
          inputSchema: z.object({ service: z.string() }),
          execute: async ({ service }) => ({ service, healthy: true }),
        }),
      },
      extraApiHandler: async (req, res, pathname) => handler(req, res, pathname),
    });
    serversToClose.push(srv);

    const endpoint = `${srv.url}/api/v1/chat/completions`;

    // 1. Validation: missing prompt
    const badRes = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "faux-oai:assistant", messages: [] }),
    });
    expect(badRes.status).toBe(400);

    // 2. Streaming SSE
    const sseRes = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "faux-oai:assistant",
        stream: true,
        messages: [{ role: "user", content: "Hello streaming world" }],
      }),
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseRaw = await sseRes.text();
    expect(sseRaw).toContain("data: [DONE]");
    const sseDataLines = sseRaw
      .split("\n")
      .filter((l) => l.startsWith("data: {"))
      .map(
        (l) =>
          JSON.parse(l.slice(6)) as {
            object: string;
            choices: Array<{
              delta: { role?: string; content?: string };
              finish_reason: string | null;
            }>;
          },
      );
    expect(sseDataLines[0]?.object).toBe("chat.completion.chunk");
    expect(sseDataLines[0]?.choices[0]?.delta.role).toBe("assistant");
    expect(sseDataLines.at(-1)?.choices[0]?.finish_reason).toBe("stop");
    const contentDeltas = sseDataLines
      .map((c) => c.choices[0]?.delta.content ?? "")
      .filter(Boolean);
    expect(contentDeltas.length).toBeGreaterThanOrEqual(2);
    expect(contentDeltas.join("")).toBe(
      "Streaming OpenAI completion response across multiple chunks.",
    );

    // 3. Tool execution behind SSE
    const toolRes = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "faux-oai:assistant",
        stream: true,
        messages: [{ role: "user", content: "Please check status now" }],
      }),
    });
    expect(toolRes.status).toBe(200);
    const toolRaw = await toolRes.text();
    const toolJoined = toolRaw
      .split("\n")
      .filter((l) => l.startsWith("data: {"))
      .map(
        (l) =>
          JSON.parse(l.slice(6)) as {
            choices: Array<{ delta: { content?: string } }>;
          },
      )
      .map((c) => c.choices[0]?.delta.content ?? "")
      .join("");
    expect(toolJoined).toContain("voice-edge");
    expect(toolJoined).toContain("Tail complete.");
    expect(
      observedTools.some((slots) =>
        slots.some((t) => t.name === "lookup_status" && t.status === "done"),
      ),
    ).toBe(true);

    // 4. Non-streaming JSON
    const jsonRes = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "faux-oai:assistant",
        stream: false,
        messages: [{ role: "user", content: "Non-streaming hello" }],
      }),
    });
    expect(jsonRes.status).toBe(200);
    const jsonBody = (await jsonRes.json()) as {
      object: string;
      model: string;
      choices: Array<{
        message: { role: string; content: string };
        finish_reason: string;
      }>;
    };
    expect(jsonBody.object).toBe("chat.completion");
    expect(jsonBody.model).toBe("faux-oai:assistant");
    expect(jsonBody.choices[0]?.message.role).toBe("assistant");
    expect(jsonBody.choices[0]?.message.content).toBe(
      "Streaming OpenAI completion response across multiple chunks.",
    );
    expect(jsonBody.choices[0]?.finish_reason).toBe("stop");
    expect(completions.length).toBe(3);
  });

  it("aborts generation on client disconnect when no tool is running, but preserves running durable tool on disconnect", async () => {
    const faux = fauxProvider({
      provider: "faux-disconnect",
      models: [{ id: "assistant" }],
      tokensPerSecond: 60,
      tokenSize: { min: 3, max: 6 },
    });

    let holdStarted = false;
    let onHoldStarted: (() => void) | undefined;
    let holdAborted = false;

    let toolStarted = false;
    let onToolStarted: (() => void) | undefined;
    let releaseTool: (() => void) | undefined;
    let toolCompleted = false;

    let callSeq = 0;
    const brain: FauxResponseFactory = async (context, streamOpts) => {
      faux.appendResponses([brain]);
      const last = context.messages.at(-1);
      if (last?.role === "toolResult") {
        return fauxAssistantMessage("Finished after tool completed.");
      }

      const lastUser =
        context.messages
          .filter((m) => m.role === "user")
          .map((m) => contentText(m.content))
          .at(-1) ?? "";

      if (lastUser.includes("[HOLD_GEN]")) {
        await new Promise<void>((resolve) => {
          holdStarted = true;
          onHoldStarted?.();
          if (streamOpts?.signal?.aborted) {
            holdAborted = true;
            resolve();
            return;
          }
          streamOpts?.signal?.addEventListener(
            "abort",
            () => {
              holdAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return fauxAssistantMessage("Should have aborted before returning.");
      }

      if (lastUser.includes("[HOLD_TOOL]")) {
        return fauxAssistantMessage(
          [
            fauxText("Starting durable work. "),
            fauxToolCall("slow_durable_job", { job: "migrate" }, { id: `job-${++callSeq}` }),
          ],
          { stopReason: "toolUse" },
        );
      }

      return fauxAssistantMessage("Idle reply.");
    };
    faux.setResponses([brain]);

    let srv!: RunningAgentServer;
    const handler = createOpenAiCompletionsHandler({
      getAgent: () => srv.agent,
      defaultModel: "faux-disconnect:assistant",
      // Omit onClientDisconnect to test default tool-safe abort behavior!
    });

    srv = await serveAgent({
      id: "oai-disconnect-test",
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux-disconnect", modelId: "assistant" },
      mcpServer: false,
      tools: {
        slow_durable_job: tool({
          description: "Durable job that must survive SSE disconnect",
          inputSchema: z.object({ job: z.string() }),
          execute: async ({ job }, { abortSignal }) => {
            await new Promise<void>((resolve, reject) => {
              toolStarted = true;
              onToolStarted?.();
              releaseTool = resolve;
              abortSignal?.addEventListener(
                "abort",
                () => reject(new Error("aborted")),
                { once: true },
              );
            });
            toolCompleted = true;
            return { job, done: true };
          },
        }),
      },
      extraApiHandler: async (req, res, pathname) => handler(req, res, pathname),
    });
    serversToClose.push(srv);

    const endpoint = `${srv.url}/api/v1/chat/completions`;
    const conv = await srv.agent.root(BACKGROUND_CONTEXT);

    // Case A: disconnect during generation (no running tool) -> default aborts conv
    const acA = new AbortController();
    const resAPromise = fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "faux-disconnect:assistant",
        stream: true,
        messages: [{ role: "user", content: "[HOLD_GEN]" }],
      }),
      signal: acA.signal,
    });
    const resA = await resAPromise;
    const readerA = resA.body!.getReader();
    await readerA.read(); // ensure SSE stream is established
    if (!holdStarted) {
      await new Promise<void>((r) => {
        onHoldStarted = r;
      });
    }
    acA.abort();
    await readerA.cancel().catch(() => {});

    const deadlineA = Date.now() + 5000;
    while (!holdAborted && Date.now() < deadlineA) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(holdAborted).toBe(true);
    await conv.waitForIdle(BACKGROUND_CONTEXT);

    // Case B: disconnect while durable tool is running -> default must NOT abort tool
    const acB = new AbortController();
    const resB = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "faux-disconnect:assistant",
        stream: true,
        messages: [{ role: "user", content: "[HOLD_TOOL]" }],
      }),
      signal: acB.signal,
    });
    const readerB = resB.body!.getReader();
    await readerB.read();
    if (!toolStarted) {
      await new Promise<void>((r) => {
        onToolStarted = r;
      });
    }
    acB.abort();
    await readerB.cancel().catch(() => {});

    // Give the disconnect handler a moment to inspect LiveDoc and decide not to abort
    await new Promise((r) => setTimeout(r, 80));
    expect(toolCompleted).toBe(false);

    releaseTool?.();
    await conv.waitForIdle(BACKGROUND_CONTEXT);
    expect(toolCompleted).toBe(true);

    const stateRes = await fetch(`${srv.url}/api/state`);
    const state = (await stateRes.json()) as {
      messages: Array<{ role: string; toolName?: string; text?: string }>;
    };
    expect(
      state.messages.some(
        (m) => m.role === "tool" && m.toolName === "slow_durable_job",
      ),
    ).toBe(true);
    expect(
      state.messages.some(
        (m) =>
          m.role === "assistant" &&
          String(m.text ?? "").includes("Finished after tool completed."),
      ),
    ).toBe(true);
  });
});
