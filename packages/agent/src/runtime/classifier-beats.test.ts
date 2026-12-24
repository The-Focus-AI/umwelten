import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { getPiModels, registerPiProvider } from "@umwelten/pi";
import {
  cleanThreadTitle,
  createClassifierBeatsHandler,
  heuristicClassifyBeat,
  heuristicIntentTitle,
  type ClassifiedBeatItem,
  type RawConversationBeat,
} from "./classifier-beats.js";

describe("runtime/classifier-beats (System 1 Classifier Beats)", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (closers.length > 0) {
      await closers.pop()!();
    }
  });

  it("classifies finished, waiting_on_user, topic_shift, and error beats via calibrated heuristic", () => {
    const b1: ClassifiedBeatItem = {
      index: 1,
      key: "entry-1",
      prompt: "Build TinyLink FastAPI service with SQLite store",
      answer: "Implemented TinyLink in app/tinylink.py with pytest passing.",
      toolCalls: 3,
      status: "finished",
      qa: [],
    };
    const c1 = heuristicClassifyBeat(b1, []);
    expect(c1.turnStatus).toBe("finished");
    expect(c1.quality).toBe("satisfied");
    expect(c1.topicShift).toBeLessThan(0.3);
    expect(c1.hasOpenLoops).toBeLessThan(0.3);

    const b2: ClassifiedBeatItem = {
      index: 2,
      key: "entry-2",
      prompt: "By the way, how do I deploy a Cloudflare Worker DNS zone?",
      answer: "Would you like me to configure wrangler.toml now?",
      toolCalls: 0,
      status: "finished",
      qa: [],
    };
    const c2 = heuristicClassifyBeat(b2, [b1]);
    expect(c2.turnStatus).toBe("waiting_on_user");
    expect(c2.topicShift).toBeGreaterThanOrEqual(0.65);
    expect(c2.hasOpenLoops).toBeGreaterThan(0.5);

    const b3: ClassifiedBeatItem = {
      index: 3,
      key: "err-3",
      prompt: "Run tests",
      answer: "",
      toolCalls: 1,
      status: "finished",
      error: "pytest exited with code 1",
      qa: [],
    };
    const c3 = heuristicClassifyBeat(b3, [b1, b2]);
    expect(c3.turnStatus).toBe("waiting_on_agent");
    expect(c3.quality).toBe("needs_work");
    expect(c3.hasOpenLoops).toBeGreaterThan(0.8);
  });

  it("serves /api/clf-beats/{config,live,classify,ask} and auto-generates intent title", async () => {
    const faux = fauxProvider({ provider: "faux-clf", models: [{ id: "m1" }] });
    faux.setResponses([
      fauxAssistantMessage("TinyLink URL Shortener Setup"),
      fauxAssistantMessage("It persists hits in app/tinylink.db."),
    ]);
    registerPiProvider(faux.provider);
    const models = getPiModels();

    const rawBeats: RawConversationBeat[] = [
      {
        index: 1,
        prompt: "Build a URL shortener with FastAPI and SQLite click analytics",
        answer: "Built TinyLink with 302 redirects and stats endpoint.",
        toolCalls: 2,
        answerEntryId: "101",
        status: "finished",
      },
    ];
    const generatedTitles: Array<{ convId: string; title: string }> = [];

    const handler = createClassifierBeatsHandler({
      agentId: "test-agent",
      getDefaultConversationId: () => 1,
      getChatModel: () => "faux-clf:m1",
      getTitleModel: () => "faux-clf:m1",
      models,
      onTitleGenerated: (convId, title) => {
        generatedTitles.push({ convId, title });
      },
      loadRawBeats: async () => ({
        conversationId: 1,
        busy: false,
        beats: rawBeats,
      }),
    });

    const srv = createServer(async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (await handler(req, res, url.pathname, url)) return;
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
    closers.push(
      () => new Promise<void>((resolve) => srv.close(() => resolve())),
    );
    const { port } = srv.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const cfgRes = await fetch(`${baseUrl}/api/clf-beats/config`);
    expect(cfgRes.status).toBe(200);
    const cfg = (await cfgRes.json()) as {
      classifier: { mode: string };
      questions: Record<string, unknown>;
    };
    expect(cfg.classifier.mode).toBe("heuristic");
    expect(Object.keys(cfg.questions)).toEqual([
      "turn_status",
      "topic_shift",
      "quality",
      "has_open_loops",
    ]);

    const clfRes = await fetch(`${baseUrl}/api/clf-beats/classify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversationId: 1 }),
    });
    expect(clfRes.status).toBe(200);
    const clfBody = (await clfRes.json()) as {
      classifiedCount: number;
      beats: ClassifiedBeatItem[];
    };
    expect(clfBody.classifiedCount).toBe(1);
    expect(clfBody.beats[0]?.classification?.turnStatus).toBe("finished");
    expect(clfBody.beats[0]?.title).toBe("TinyLink URL Shortener Setup");
    expect(generatedTitles).toEqual([
      { convId: "1", title: "TinyLink URL Shortener Setup" },
    ]);

    const liveRes = await fetch(`${baseUrl}/api/clf-beats/live?conversationId=1`);
    expect(liveRes.status).toBe(200);
    const liveBody = (await liveRes.json()) as { beats: ClassifiedBeatItem[] };
    expect(liveBody.beats[0]?.classification?.quality).toBe("satisfied");

    const askRes = await fetch(`${baseUrl}/api/clf-beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: 1,
        beatIndex: 1,
        question: "Where are hits stored?",
      }),
    });
    expect(askRes.status).toBe(200);
    const askBody = (await askRes.json()) as { answer: string; qa: unknown[] };
    expect(askBody.answer).toContain("app/tinylink.db");
    expect(askBody.qa).toHaveLength(1);

    expect(cleanThreadTitle('Title: "Quick fix!"')).toBe("Quick fix");
    expect(heuristicIntentTitle("Fix the SQLite schema bug. Also test it.")).toBe(
      "Fix the SQLite schema bug",
    );
  });

  it("generates intent titles via mycel /v1/chat/completions with proxy fetch and awaits classifyConversation", async () => {
    const seenUrls: string[] = [];
    const seenHeaders: Record<string, string>[] = [];
    const titles: Array<{ convId: string; title: string }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenUrls.push(url);
      const h = new Headers(init?.headers);
      seenHeaders.push({
        auth: h.get("authorization") ?? "",
        endUser: h.get("x-mycel-end-user") ?? "",
      });
      if (url.endsWith("/v1/decisions")) {
        return new Response(
          JSON.stringify({
            model: "cloudflare/clef-flash",
            answers: {
              turn_status: { choice: "finished", probabilities: { finished: 0.96, waiting_on_user: 0.02, waiting_on_agent: 0.02 } },
              topic_shift: { noul: 0.05 },
              quality: { choice: "satisfied", probabilities: { satisfied: 0.95, partial: 0.04, needs_work: 0.01 } },
              has_open_loops: { noul: 0.08 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Title: "Fix Proxy Auth Race"' } }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const handler = createClassifierBeatsHandler({
      agentId: "proxy-agent",
      getDefaultConversationId: () => 42,
      getChatModel: () => "mycel:z-ai/glm-5.3-flash",
      getTitleModel: () => "mycel:z-ai/glm-5.3-flash",
      mycelUrl: "https://mycel.test",
      mycelApiKey: "auth-proxy-placeholder",
      getMycelHeaders: () => ({ "x-mycel-end-user": "agent:proxy-agent" }),
      fetch: mockFetch,
      onTitleGenerated: (convId, title) => {
        titles.push({ convId, title });
      },
      loadRawBeats: async () => ({
        conversationId: 42,
        busy: false,
        beats: [
          {
            index: 1,
            prompt: "why am i seeing 407 proxy errors on gaia restart",
            answer: "Fixed localProxyNodeId so local always wins proxy.env.",
            toolCalls: 2,
            answerEntryId: "99",
            status: "finished",
          },
        ],
      }),
    });

    await handler.classifyConversation(42);
    expect(seenUrls).toContain("https://mycel.test/v1/decisions");
    expect(seenUrls).toContain("https://mycel.test/v1/chat/completions");
    expect(seenHeaders.every((h) => h.auth === "Bearer auth-proxy-placeholder")).toBe(true);
    expect(titles).toEqual([{ convId: "42", title: "Fix Proxy Auth Race" }]);
  });
});
