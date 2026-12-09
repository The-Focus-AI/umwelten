import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { createServer, type AddressInfo, type Server } from "node:http";
import net from "node:net";
import WsClient from "ws";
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
import { MemoryStorage } from "@earendil-works/pi-durable";
import { DurableAgent } from "@umwelten/agent";
import { tool } from "@umwelten/pi";
import { z } from "zod";
import { createWsUpgradeHandler, decodeWsData } from "./ws.js";
import {
  createDualBrainLiveBridge,
  createVoiceExtension,
  extractNewTranscriptTurn,
  handleVoiceBargeIn,
  readVoiceDoc,
  serveVoiceAudioWorklets,
  SpeakabilityChunker,
  VoiceMetaEntry,
  voiceComponentsDir,
  voicePanelDir,
  type DualBrainTurnEvent,
} from "./index.js";

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

describe("@umwelten/voice", () => {
  const agentsToClose: DurableAgent[] = [];
  const serversToClose: Server[] = [];
  const bridgesToClose: Array<{ close: () => void }> = [];

  afterEach(async () => {
    while (bridgesToClose.length > 0) {
      bridgesToClose.pop()!.close();
    }
    while (agentsToClose.length > 0) {
      await agentsToClose.pop()!.close().catch(() => {});
    }
    while (serversToClose.length > 0) {
      const srv = serversToClose.pop()!;
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  });

  describe("SpeakabilityChunker", () => {
    it("streams cleaned clauses and summarizes fenced code blocks instead of reading code", () => {
      const chunker = new SpeakabilityChunker();
      const emitted: string[] = [];

      const deltas = [
        "Hello **world**! ",
        "Here is [the docs](https://example.com) and ``",
        "`ts\nconst secretToken = 'DO_NOT_READ';\nawait conv.abort(ctx);\n``",
        "`\n\nAll done now.",
      ];
      for (const d of deltas) {
        emitted.push(...chunker.push(d));
      }
      emitted.push(...chunker.flush());

      expect(emitted).toEqual([
        "Hello world!",
        "Here is the docs and",
        "I included a code block; check the chat panel.",
        "All done now.",
      ]);
      expect(emitted.join(" ")).not.toContain("DO_NOT_READ");
    });

    it("splits long unpunctuated streams at word boundaries", () => {
      const chunker = new SpeakabilityChunker();
      const long = "word ".repeat(35); // 175 chars
      const clauses = chunker.push(long);
      expect(clauses.length).toBe(1);
      expect(clauses[0]!.length).toBeLessThanOrEqual(125);
      const rest = chunker.flush();
      expect(rest.length).toBe(1);
    });
  });

  describe("extractNewTranscriptTurn", () => {
    it("extracts cumulative suffixes across punctuation shifts and resets", () => {
      const t1 = extractNewTranscriptTurn("", "All right, can you hear me?");
      expect(t1).toBe("All right, can you hear me?");

      const t2 = extractNewTranscriptTurn(
        t1,
        "All right, can you hear me? What tools do you have?",
      );
      expect(t2).toBe("What tools do you have?");

      const t3 = extractNewTranscriptTurn(
        "All right, can you hear me. What is two plus two?",
        "All right, can you hear me? What is two plus two? Tell me more.",
      );
      expect(t3).toBe("Tell me more.");

      const reset = extractNewTranscriptTurn(
        "All right, can you hear me? What tools do you have?",
        "Fresh session utterance.",
      );
      expect(reset).toBe("Fresh session utterance.");
    });
  });

  describe("handleVoiceBargeIn", () => {
    it("aborts active generation when no tool is running and increments VoiceSessionDoc.bargeIns", async () => {
      const faux = fauxProvider({
        provider: "faux-barge-gen",
        models: [{ id: "m1" }],
        tokensPerSecond: 60,
      });

      let holdStarted = false;
      let onHoldStarted: (() => void) | undefined;
      let signalAborted = false;

      const brain: FauxResponseFactory = async (_context, streamOpts) => {
        faux.appendResponses([brain]);
        await new Promise<void>((resolve) => {
          holdStarted = true;
          onHoldStarted?.();
          if (streamOpts?.signal?.aborted) {
            signalAborted = true;
            resolve();
            return;
          }
          streamOpts?.signal?.addEventListener(
            "abort",
            () => {
              signalAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return fauxAssistantMessage("Unreachable after abort");
      };
      faux.setResponses([brain]);

      const agent = await DurableAgent.open({
        id: "voice-barge-gen-test",
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux-barge-gen", modelId: "m1" },
        extensions: [createVoiceExtension()],
      });
      agentsToClose.push(agent);

      const conv = await agent.root(BACKGROUND_CONTEXT);
      const sub = await conv.submit(
        { type: "input", content: "Start long response", whenBusy: "followUp" },
        BACKGROUND_CONTEXT,
      );

      if (!holdStarted) {
        await new Promise<void>((r) => {
          onHoldStarted = r;
        });
      }

      const result = await handleVoiceBargeIn({
        harness: agent.harness,
        conv,
        prototype: "voice-test",
        emittedChars: 37,
        reason: "user-barge-in",
        ctx: BACKGROUND_CONTEXT,
      });

      await sub.wait(BACKGROUND_CONTEXT).catch(() => {});
      await conv.waitForIdle(BACKGROUND_CONTEXT);

      expect(result).toEqual({
        action: "aborted",
        aborted: true,
        bargeIns: 1,
      });
      expect(signalAborted).toBe(true);

      const doc = await readVoiceDoc(agent.harness, conv.id, BACKGROUND_CONTEXT);
      expect(doc.status).toBe("interrupted");
      expect(doc.bargeIns).toBe(1);
      expect(doc.lastSpokenChars).toBe(37);

      const page = await conv.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
      const metaEntries = page.items.filter((e) => VoiceMetaEntry.is(e));
      expect(metaEntries.some((e) => e.data.event === "barge_in")).toBe(true);
    });

    it("preserves a running durable ToolTask and steers interruptingText with whenBusy: steer", async () => {
      const faux = fauxProvider({
        provider: "faux-barge-tool",
        models: [{ id: "m1" }],
        tokensPerSecond: 60,
      });

      let toolStarted = false;
      let onToolStarted: (() => void) | undefined;
      let releaseTool: (() => void) | undefined;
      let toolFinished = false;
      let callSeq = 0;

      const brain: FauxResponseFactory = (context) => {
        faux.appendResponses([brain]);
        const last = context.messages.at(-1);
        if (last?.role === "toolResult") {
          return fauxAssistantMessage("Tool finished cleanly and noticed your steer.");
        }
        const lastUser =
          context.messages
            .filter((m) => m.role === "user")
            .map((m) => contentText(m.content))
            .at(-1) ?? "";
        if (lastUser.includes("run-check")) {
          return fauxAssistantMessage(
            [
              fauxText("Running durable check. "),
              fauxToolCall("run_project_check", { target: "repo" }, { id: `chk-${++callSeq}` }),
            ],
            { stopReason: "toolUse" },
          );
        }
        return fauxAssistantMessage("Acknowledged steered follow-up.");
      };
      faux.setResponses([brain]);

      const agent = await DurableAgent.open({
        id: "voice-barge-tool-test",
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux-barge-tool", modelId: "m1" },
        extensions: [createVoiceExtension()],
        tools: {
          run_project_check: tool({
            description: "Slow durable check",
            inputSchema: z.object({ target: z.string() }),
            execute: async ({ target }, { abortSignal }) => {
              await new Promise<void>((resolve, reject) => {
                toolStarted = true;
                onToolStarted?.();
                releaseTool = resolve;
                abortSignal?.addEventListener(
                  "abort",
                  () => reject(new Error("tool should not be aborted")),
                  { once: true },
                );
              });
              toolFinished = true;
              return { target, ok: true };
            },
          }),
        },
      });
      agentsToClose.push(agent);

      const conv = await agent.root(BACKGROUND_CONTEXT);
      const sub = await conv.submit(
        { type: "input", content: "Please run-check now.", whenBusy: "followUp" },
        BACKGROUND_CONTEXT,
      );

      if (!toolStarted) {
        await new Promise<void>((r) => {
          onToolStarted = r;
        });
      }
      // Give PiDurable a tick to commit the active ToolSlot to LiveDoc.
      await new Promise((r) => setTimeout(r, 30));

      const result = await handleVoiceBargeIn({
        harness: agent.harness,
        conv,
        prototype: "voice-test",
        emittedChars: 22,
        interruptingText: "Also focus on auth tests",
        reason: "user-barge-in",
        ctx: BACKGROUND_CONTEXT,
      });

      expect(result).toEqual({
        action: "steered-around-tool",
        aborted: false,
        bargeIns: 0,
      });
      expect(toolFinished).toBe(false);

      releaseTool?.();
      await sub.wait(BACKGROUND_CONTEXT);
      await conv.waitForIdle(BACKGROUND_CONTEXT);

      expect(toolFinished).toBe(true);
      const doc = await readVoiceDoc(agent.harness, conv.id, BACKGROUND_CONTEXT);
      expect(doc.bargeIns).toBe(0);

      const page = await conv.entries({ order: "ascending" }, 50, undefined, BACKGROUND_CONTEXT);
      const metaEntries = page.items.filter((e) => VoiceMetaEntry.is(e));
      expect(metaEntries.some((e) => e.data.event === "barge_in_tool_preserved")).toBe(true);
      const userTexts = page.items
        .map((e) => e.model?.[0])
        .filter((m) => m?.role === "user")
        .map((m) => contentText(m!.content));
      expect(userTexts.some((t) => t.includes("Also focus on auth tests"))).toBe(true);
    });
  });

  describe("shell helpers (voicePanelDir & serveVoiceAudioWorklets)", () => {
    it("resolves isolated per-panel directories so scanCustomComponents mounts one panel", () => {
      const rootDir = voiceComponentsDir();
      expect(rootDir.endsWith("components")).toBe(true);

      expect(readdirSync(voicePanelDir("cascaded"))).toEqual(["voice-cascaded.js"]);
      expect(readdirSync(voicePanelDir("byo-edge"))).toEqual(["voice-byo-edge.js"]);
      expect(readdirSync(voicePanelDir("dual-brain"))).toEqual(["voice-dual-brain.js"]);
    });

    it("serves shared audio-worklets.js at /api/voice/audio-worklets.js", async () => {
      const srv = createServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (await serveVoiceAudioWorklets(req, res, pathname)) return;
        res.writeHead(404);
        res.end("not found");
      });
      serversToClose.push(srv);

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      const okRes = await fetch(`${base}/api/voice/audio-worklets.js`);
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("content-type")).toContain("application/javascript");
      expect(okRes.headers.get("cache-control")).toBe("no-store");
      const js = await okRes.text();
      expect(js).toContain("export function createVoiceAudioPipeline");
      expect(js).toContain("pcm16-capture");
      expect(js).toContain("pcm24-playback");

      const missRes = await fetch(`${base}/api/voice/other.js`);
      expect(missRes.status).toBe(404);
    });

    it("supports custom audioWorkletsPath for Front-Door mounts", async () => {
      const srv = createServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (await serveVoiceAudioWorklets(req, res, pathname, "/voice/audio-worklets.js")) {
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
      serversToClose.push(srv);

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      expect((await fetch(`${base}/voice/audio-worklets.js`)).status).toBe(200);
      expect((await fetch(`${base}/api/voice/audio-worklets.js`)).status).toBe(404);
    });
  });

  describe("createDualBrainLiveBridge hooks", () => {
    it("supports custom systemInstruction, one-shot greetingPrompt, onTurnFinished, and custom routes", async () => {
      const faux = fauxProvider({
        provider: "faux-db-hooks",
        models: [{ id: "m1" }],
      });
      faux.setResponses([fauxAssistantMessage("ok")]);

      const turns: DualBrainTurnEvent[] = [];
      let systemCalls = 0;
      let greetingCalls = 0;

      let agent!: DurableAgent;
      const bridge = createDualBrainLiveBridge({
        getAgent: () => agent,
        live: false,
        wsPath: "/voice/live",
        statusPath: "/voice/status",
        audioWorkletsPath: "/voice/audio-worklets.js",
        systemInstruction: () => {
          systemCalls += 1;
          return `Custom Familiar prompt #${systemCalls}`;
        },
        greetingPrompt: () => {
          greetingCalls += 1;
          return "Greet the user and start question 1.";
        },
        onTurnFinished: (turn) => {
          turns.push(turn);
        },
      });

      agent = await DurableAgent.open({
        id: "dual-brain-hooks-test",
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux-db-hooks", modelId: "m1" },
        tools: bridge.tools,
        extensions: [bridge.extension],
      });
      agentsToClose.push(agent);
      bridgesToClose.push(bridge);
      await bridge.initialize();

      const srv = createServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (await bridge.extraApiHandler(req, res, pathname)) return;
        res.writeHead(404);
        res.end("not found");
      });
      srv.on("upgrade", (req, socket, head) => {
        if (!bridge.onUpgrade(req, socket, head)) socket.destroy();
      });
      serversToClose.push(srv);

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as { port: number };
      const base = `http://127.0.0.1:${addr.port}`;

      expect((await fetch(`${base}/voice/audio-worklets.js`)).status).toBe(200);
      expect((await fetch(`${base}/voice/status`)).status).toBe(200);

      const ws = new WebSocket(`${base.replace(/^http/, "ws")}/voice/live`);
      const events: Array<{ type: string; [k: string]: unknown }> = [];
      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          events.push(JSON.parse(ev.data) as { type: string; [k: string]: unknown });
        }
      };

      const waitFor = async (pred: (e: { type: string; [k: string]: unknown }) => boolean, from = 0) => {
        const deadline = Date.now() + 4000;
        while (Date.now() < deadline) {
          const idx = events.findIndex((e, i) => i >= from && pred(e));
          if (idx >= 0) return { idx, event: events[idx]! };
          await new Promise((r) => setTimeout(r, 15));
        }
        throw new Error(`Timeout waiting for WS event from ${from}`);
      };

      await waitFor((e) => e.type === "ready");
      // Initial greeting turn should fire once and not emit talker_input or invoke onTurnFinished
      await waitFor((e) => e.type === "turn_done");
      expect(greetingCalls).toBe(1);
      expect(events.some((e) => e.type === "talker_input")).toBe(false);
      expect(turns).toHaveLength(0);

      // User utterance invokes onTurnFinished after turn_done
      const afterGreeting = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "I enjoy music and hiking." }));
      await waitFor((e) => e.type === "turn_done", afterGreeting);
      await new Promise((r) => setTimeout(r, 30));
      expect(turns).toHaveLength(1);
      expect(turns[0]!.userText).toBe("I enjoy music and hiking.");
      expect(turns[0]!.delegated).toBe(false);
      expect(turns[0]!.interrupted).toBe(false);

      // GoAway reconnect should re-resolve systemInstruction, NOT re-fire greetingPrompt
      const beforeGoAway = events.length;
      ws.send(JSON.stringify({ type: "simulate_goaway" }));
      const ga = await waitFor((e) => e.type === "goaway", beforeGoAway);
      await waitFor((e) => e.type === "ready", ga.idx);
      await new Promise((r) => setTimeout(r, 50));
      expect(systemCalls).toBeGreaterThanOrEqual(2);
      expect(greetingCalls).toBe(1);

      ws.close();
      bridge.close();
    });

    it("refuses mock fallback when live=true and credentials are missing", async () => {
      const faux = fauxProvider({
        provider: "faux-db-failfast",
        models: [{ id: "m1" }],
      });
      faux.setResponses([fauxAssistantMessage("ok")]);

      let agent!: DurableAgent;
      const bridge = createDualBrainLiveBridge({
        getAgent: () => agent,
        live: true,
        getLiveAuth: () => null,
      });

      agent = await DurableAgent.open({
        id: "dual-brain-failfast-test",
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux-db-failfast", modelId: "m1" },
        tools: bridge.tools,
        extensions: [bridge.extension],
      });
      agentsToClose.push(agent);
      bridgesToClose.push(bridge);
      await bridge.initialize();

      const srv = createServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (await bridge.extraApiHandler(req, res, pathname)) return;
        res.writeHead(404).end();
      });
      srv.on("upgrade", (req, socket, head) => {
        if (!bridge.onUpgrade(req, socket, head)) socket.destroy();
      });
      serversToClose.push(srv);

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as { port: number };
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/voice-live`);
      const events: Array<{ type: string; message?: string }> = [];
      let closeCode = 0;

      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("WS close timeout")), 4000);
        ws.onmessage = (ev) => {
          if (typeof ev.data === "string") {
            events.push(JSON.parse(ev.data) as { type: string; message?: string });
          }
        };
        ws.onclose = (ev) => {
          closeCode = ev.code;
          clearTimeout(t);
          resolve();
        };
      });

      expect(events.some((e) => e.type === "ready")).toBe(false);
      expect(events.some((e) => e.type === "error" && e.message?.includes("Refusing mock fallback"))).toBe(true);
      expect(closeCode).toBe(1008);
    });

    it("decodeWsData handles Buffer and Buffer[] and ws client bypasses HTTPS_PROXY even with NODE_USE_ENV_PROXY=1", async () => {
      await expect(decodeWsData(Buffer.from("hello-buf", "utf8"))).resolves.toBe("hello-buf");
      await expect(
        decodeWsData([Buffer.from("hello-", "utf8"), Buffer.from("chunks", "utf8")]),
      ).resolves.toBe("hello-chunks");

      const proxyHits: string[] = [];
      const mockProxy = createServer();
      mockProxy.on("connect", (req, sock) => {
        proxyHits.push(req.url ?? "");
        sock.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
      });
      serversToClose.push(mockProxy);
      await new Promise<void>((r) => mockProxy.listen(0, "127.0.0.1", r));
      const proxyPort = (mockProxy.address() as AddressInfo).port;

      // Reserve an unused local port for direct non-proxied target
      const unused = net.createServer();
      await new Promise<void>((r) => unused.listen(0, "127.0.0.1", r));
      const deadPort = (unused.address() as net.AddressInfo).port;
      await new Promise<void>((r) => unused.close(() => r()));

      expect(typeof WsClient).toBe("function");
      expect(typeof createWsUpgradeHandler).toBe("function");

      await new Promise<void>((resolve, reject) => {
        execFile(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
              import WsClient from "ws";
              const w = new WsClient("wss://127.0.0.1:${deadPort}/ws");
              w.on("error", () => process.exit(0));
            `,
          ],
          {
            cwd: new URL("..", import.meta.url).pathname,
            env: {
              ...process.env,
              NODE_USE_ENV_PROXY: "1",
              HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
            },
          },
          (err) => (err ? reject(err) : resolve()),
        );
      });

      expect(proxyHits).toEqual([]);
    });

    it("supports non-interrupting SILENT scheduling, injectContext, and silent announce mode", async () => {
      const faux = fauxProvider({
        provider: "faux-db-silent",
        models: [{ id: "m1" }],
      });
      faux.setResponses([fauxAssistantMessage("ok")]);

      const delegateCalls: Array<{ task: string; background?: boolean }> = [];
      let agent!: DurableAgent;
      const bridge = createDualBrainLiveBridge({
        getAgent: () => agent,
        live: false,
        onDelegateTask: async (task, _callId, opts) => {
          delegateCalls.push({ task, background: opts?.background });
          return { text: "Quiet background finding.", scheduling: "SILENT" };
        },
      });

      agent = await DurableAgent.open({
        id: "dual-brain-silent-test",
        storage: new MemoryStorage(),
        models: modelsWithFaux(faux),
        model: { provider: "faux-db-silent", modelId: "m1" },
        tools: bridge.tools,
        extensions: [bridge.extension],
      });
      agentsToClose.push(agent);
      bridgesToClose.push(bridge);
      await bridge.initialize();

      const srv = createServer(async (req, res) => {
        const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
        if (await bridge.extraApiHandler(req, res, pathname)) return;
        res.writeHead(404).end();
      });
      srv.on("upgrade", (req, socket, head) => {
        if (!bridge.onUpgrade(req, socket, head)) socket.destroy();
      });
      serversToClose.push(srv);

      await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
      const addr = srv.address() as AddressInfo;
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/api/voice-live`);
      const events: Array<{ type: string; text?: string; title?: string; summary?: string }> = [];

      const waitFor = (
        pred: (ev: { type: string; text?: string; title?: string; summary?: string }) => boolean,
        fromIdx = 0,
      ) =>
        new Promise<void>((resolve, reject) => {
          const t = setTimeout(() => reject(new Error("WS event timeout")), 4000);
          const check = () => {
            for (let i = fromIdx; i < events.length; i++) {
              if (pred(events[i]!)) {
                clearTimeout(t);
                ws.removeEventListener("message", onMsg);
                resolve();
                return true;
              }
            }
            return false;
          };
          const onMsg = () => {
            check();
          };
          ws.addEventListener("message", onMsg);
          check();
        });

      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          events.push(JSON.parse(ev.data) as { type: string; text?: string; title?: string; summary?: string });
        }
      };

      await waitFor((e) => e.type === "ready");
      bridge.injectContext("[Mind Cue] Keep listening warmly.");
      bridge.announce({
        title: "Quiet note",
        summary: "Stored without interrupting",
        mode: "silent",
      });
      await waitFor((e) => e.type === "subtask_alert" && e.title === "Quiet note");

      const beforeDelegate = events.length;
      ws.send(JSON.stringify({ type: "utterance", text: "Please run a silent lookup." }));
      await waitFor((e) => e.type === "thinker_done", beforeDelegate);
      await new Promise((r) => setTimeout(r, 40));

      expect(delegateCalls).toHaveLength(1);
      expect(delegateCalls[0]?.background).toBe(false);
      // Because scheduling === "SILENT", the mock talker does NOT speak "Durable agent finished:"
      const postSpoken = events
        .slice(beforeDelegate)
        .filter((e) => e.type === "talker_output" && !e.text?.includes("On it"));
      expect(postSpoken.some((e) => e.text?.includes("Durable agent finished:"))).toBe(false);

      ws.close();
    });
  });
});
