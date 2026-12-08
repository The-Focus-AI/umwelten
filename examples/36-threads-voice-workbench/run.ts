/**
 * Lab 36 — Threads Sidebar, Dedicated Voice Conversation Mode & Background Subtasks
 *
 * Real `serveAgent` + `DurableAgent` + `createDualBrainLiveBridge` workbench using
 * auto-discovered models (via `loadEnv()` + `resolveDefaultRuntimeModel`), featuring:
 *   - Left sidebar: New conversation, separate Voice conversation thread, Automations, Plugins,
 *     plus Active and Idle DurableAgent threads from `/api/state`
 *   - Dedicated Voice Conversation thread: Gemini 3.8 Live S2S when `GEMINI_API_KEY` is set,
 *     or real `DurableAgent` + browser speech on your configured model otherwise
 *   - Real background subtasks: each subtask runs in its own `DurableAgent` conversation thread,
 *     streams progress via `observeLiveGeneration`, and triggers Alerts (floating toasts, topbar
 *     bell popover, and voice announcements) on completion
 *   - Real `/api/servers` plugins & MCP connections
 *
 * Usage:
 *   pnpm exec tsx examples/36-threads-voice-workbench/run.ts
 *   pnpm exec tsx examples/36-threads-voice-workbench/run.ts --model ollama:qwen3-coder:latest
 *   pnpm exec tsx examples/36-threads-voice-workbench/run.ts --smoke
 */

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { MemoryStorage, type ConversationId } from "@earendil-works/pi-durable";
import {
  observeLiveGeneration,
  serveAgent,
  type RunningAgentServer,
} from "@umwelten/agent";
import { loadEnv, tool } from "@umwelten/pi";
import { validateShellComponentSource } from "../../packages/substrate/serve/serve-shell.js";
import { createDualBrainLiveBridge } from "@umwelten/voice";
import { z } from "zod";

const hereDir = dirname(fileURLToPath(import.meta.url));
const componentsDir = join(hereDir, "components");
const ctx = BACKGROUND_CONTEXT;

interface SubtaskRecord {
  id: string;
  title: string;
  prompt: string;
  conversationId: number;
  status: "running" | "done" | "error" | "cancelled";
  logs: string[];
  summary?: string;
  startedAt: number;
  finishedAt?: number;
  source: "chat" | "voice" | "automation" | "manual";
}

interface NotificationRecord {
  id: string;
  subtaskId: string;
  conversationId: number;
  threadTitle: string;
  title: string;
  summary: string;
  createdAt: number;
  read: boolean;
}

interface AutomationRecord {
  id: string;
  name: string;
  schedule: string;
  description: string;
  prompt: string;
  enabled: boolean;
  lastRunAt: number | null;
  runCount: number;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
    "cache-control": "no-store",
  });
  res.end(json);
}

function createSmokeFauxModels(): MutableModels {
  const faux = fauxProvider({
    provider: "faux-workbench",
    models: [{ id: "workbench-smoke" }],
    tokensPerSecond: 120,
    tokenSize: { min: 4, max: 8 },
  });

  let seq = 0;
  const responder: FauxResponseFactory = async (context) => {
    faux.appendResponses([responder]);
    const last = context.messages.at(-1);
    if (last?.role === "toolResult") {
      return fauxAssistantMessage(`Delegated subtask started: ${contentText(last.content)}`);
    }
    const lastUser =
      context.messages
        .filter((m) => m.role === "user")
        .map((m) => contentText(m.content))
        .at(-1) ?? "";

    if (/spin up|subtask|audit/i.test(lastUser) && !/\[subtask-exec\]/i.test(lastUser)) {
      const call = fauxToolCall(
        "spin_up_subtask",
        {
          title: "Smoke Audit Subtask",
          task: "[subtask-exec] Inspect workspace README and summarize key capabilities.",
        },
        { id: `sub-${++seq}` },
      );
      return fauxAssistantMessage([fauxText("Spinning up background subtask. "), call], {
        stopReason: "toolUse",
      });
    }

    return fauxAssistantMessage(
      `Smoke response from real DurableAgent loop for: "${lastUser.slice(0, 80)}"`,
    );
  };

  faux.setResponses([responder]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

export async function startWorkbench(opts: {
  port: number;
  workspaceDir: string;
  writable?: boolean;
  model?: string;
  models?: MutableModels;
  smoke?: boolean;
}) {
  if (!opts.smoke) {
    loadEnv();
  }
  const liveGeminiAvailable =
    !opts.smoke && Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY);

  let srv!: RunningAgentServer;
  let voiceConversationId: number | undefined;
  let nextSubtaskSeq = 1;
  let nextNotifSeq = 1;

  const subtasks: SubtaskRecord[] = [];
  const notifications: NotificationRecord[] = [];
  const subtaskWaiters = new Map<string, Promise<SubtaskRecord>>();

  const automations: AutomationRecord[] = [
    {
      id: "auto-repo-status",
      name: "Workspace Quick Scan",
      schedule: "0 9 * * 1-5",
      description: "Inspects workspace README and recent files, summarizing active work in a new thread.",
      prompt: "Read the workspace README.md (or package.json) and summarize the project status in 3 concise bullets.",
      enabled: true,
      lastRunAt: null,
      runCount: 0,
    },
    {
      id: "auto-oauth-review",
      name: "Security Checklist Sweep",
      schedule: "0 2 * * *",
      description: "Runs a focused review of recent config or auth files and raises an alert with findings.",
      prompt: "List any obvious security or configuration checks relevant to this workspace in 3 concise bullets.",
      enabled: true,
      lastRunAt: null,
      runCount: 0,
    },
  ];

  async function resolveVoiceConversation() {
    if (voiceConversationId !== undefined) {
      const found = await srv.agent.harness.conversation(voiceConversationId as ConversationId, ctx);
      if (found) return found;
    }
    return srv.agent.root(ctx);
  }

  async function createThreadOnServer(params: {
    title: string;
    source: string;
    threadKey?: string;
    select?: boolean;
  }): Promise<number> {
    const res = await fetch(`${srv.url}/api/chat/new`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: params.title,
        source: params.source,
        ...(params.threadKey ? { threadKey: params.threadKey } : {}),
        select: params.select ?? false,
      }),
    });
    const data = (await res.json()) as { conversationId: number };
    return data.conversationId;
  }

  async function extractLastAssistantText(conversationId: number): Promise<string> {
    try {
      const res = await fetch(`${srv.url}/api/state?conversationId=${conversationId}`);
      const st = (await res.json()) as {
        messages?: Array<{ role?: string; text?: string }>;
      };
      const lastAssistant = [...(st.messages ?? [])]
        .reverse()
        .find((m) => m.role === "assistant" && typeof m.text === "string" && m.text.trim());
      if (lastAssistant?.text) return lastAssistant.text.trim();
    } catch {
      // Ignore fallback error
    }
    return "Subtask completed.";
  }

  async function spawnRealSubtask(params: {
    title: string;
    prompt: string;
    source: SubtaskRecord["source"];
  }): Promise<{ subtask: SubtaskRecord; completion: Promise<SubtaskRecord> }> {
    const cleanTitle = params.title.trim() || "Background subtask";
    const convId = await createThreadOnServer({
      title: cleanTitle,
      source: params.source === "automation" ? "automation" : "subtask",
      select: false,
    });

    const subtask: SubtaskRecord = {
      id: `st-${nextSubtaskSeq++}`,
      title: cleanTitle,
      prompt: params.prompt,
      conversationId: convId,
      status: "running",
      logs: [`[${new Date().toLocaleTimeString("en-US", { hour12: false })}] Spawned thread #${convId}`],
      startedAt: Date.now(),
      source: params.source,
    };
    subtasks.unshift(subtask);

    const subConv = await srv.agent.harness.conversation(convId as ConversationId, ctx);
    let lastLoggedLen = 0;
    let lastToolsSig = "";
    const liveObs = subConv
      ? await observeLiveGeneration(
          srv.agent.harness,
          subConv.id,
          {
            onTextDelta(_delta, fullText) {
              if (fullText.length - lastLoggedLen > 80) {
                lastLoggedLen = fullText.length;
                subtask.logs.push(
                  `[stream] ${fullText.slice(-100).replace(/\s+/g, " ").trim()}`,
                );
                if (subtask.logs.length > 40) subtask.logs.shift();
              }
            },
            onTools(tools) {
              const sig = tools.map((t) => `${t.name}:${t.status}`).join(",");
              if (sig && sig !== lastToolsSig) {
                lastToolsSig = sig;
                subtask.logs.push(`[tools] ${sig}`);
              }
            },
          },
          ctx,
        )
      : undefined;

    // Submit via /api/chat with select:false so serveAgent runs it and sets busy=true on that thread.
    const submitRes = await fetch(`${srv.url}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        conversationId: convId,
        text: params.prompt,
        select: false,
      }),
    });
    if (!submitRes.ok) {
      subtask.status = "error";
      subtask.finishedAt = Date.now();
      subtask.summary = `Failed to submit subtask (HTTP ${submitRes.status})`;
    }

    const completion = (async () => {
      try {
        if (subConv && subtask.status === "running") {
          await subConv.waitForIdle(ctx);
          if (subtask.status === "running") {
            const answer = await extractLastAssistantText(convId);
            subtask.status = "done";
            subtask.finishedAt = Date.now();
            subtask.summary = answer.length > 220 ? `${answer.slice(0, 217)}…` : answer;
            subtask.logs.push(
              `[${new Date().toLocaleTimeString("en-US", { hour12: false })}] Completed`,
            );
          }
        }
      } catch (err) {
        if (subtask.status === "running") {
          subtask.status = "error";
          subtask.finishedAt = Date.now();
          subtask.summary = err instanceof Error ? err.message : String(err);
          subtask.logs.push(`[error] ${subtask.summary}`);
        }
      } finally {
        liveObs?.detach();
      }

      if (subtask.status === "done" || subtask.status === "error") {
        const alertTitle =
          subtask.status === "done" ? `${subtask.title} finished` : `${subtask.title} failed`;
        const summary = subtask.summary ?? "Finished.";
        notifications.unshift({
          id: `notif-${nextNotifSeq++}`,
          subtaskId: subtask.id,
          conversationId: convId,
          threadTitle: cleanTitle,
          title: alertTitle,
          summary,
          createdAt: Date.now(),
          read: false,
        });
        bridge.announce({
          subtaskId: subtask.id,
          conversationId: convId,
          title: alertTitle,
          summary,
        });
      }
      return subtask;
    })();

    subtaskWaiters.set(subtask.id, completion);
    return { subtask, completion };
  }

  const bridge = createDualBrainLiveBridge({
    getAgent: () => srv.agent,
    getConversation: resolveVoiceConversation,
    async onDelegateTask(taskText) {
      const { completion } = await spawnRealSubtask({
        title: taskText.length > 44 ? `${taskText.slice(0, 41)}…` : taskText,
        prompt: taskText,
        source: "voice",
      });
      const done = await completion;
      return {
        text: done.summary ?? "Subtask finished.",
        conversationId: done.conversationId,
      };
    },
    live: liveGeminiAvailable,
    prototype: "36-threads-voice-workbench",
    ctx,
  });

  const spinUpSubtaskTool = tool({
    description:
      "Spin up a background subtask in its own separate DurableAgent conversation thread and notify the user with an alert when it completes.",
    inputSchema: z.object({
      title: z.string().describe("Short title for the subtask thread (3-6 words)"),
      task: z.string().describe("Detailed instructions for the background subtask"),
    }),
    execute: async ({ title, task }) => {
      const { subtask } = await spawnRealSubtask({ title, prompt: task, source: "chat" });
      return {
        subtaskId: subtask.id,
        conversationId: subtask.conversationId,
        status: subtask.status,
        note: "Running in background thread; user will receive an Alert when finished.",
      };
    },
  });

  const listSubtasksTool = tool({
    description: "List current background subtasks, their status, and thread ids.",
    inputSchema: z.object({}),
    execute: async () => ({
      subtasks: subtasks.map((s) => ({
        id: s.id,
        title: s.title,
        conversationId: s.conversationId,
        status: s.status,
        summary: s.summary,
      })),
    }),
  });

  const extraApiHandler = async (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
  ): Promise<boolean> => {
    if (await bridge.extraApiHandler(req, res, pathname)) {
      return true;
    }

    if (req.method === "GET" && pathname === "/api/voice/thread") {
      const conv = await resolveVoiceConversation();
      sendJson(res, 200, {
        conversationId: conv.id,
        title: "Voice conversation",
        liveGeminiAvailable,
        model: srv.model ? `${srv.model.provider}:${srv.model.modelId}` : "default",
        voice: bridge.voiceController.getVoice(),
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/voice/new") {
      const id = await createThreadOnServer({
        title: "Voice conversation",
        source: "voice",
        select: false,
      });
      voiceConversationId = id;
      sendJson(res, 200, { conversationId: id, title: "Voice conversation" });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/voice/turn") {
      const body = await readJsonBody(req);
      const text = String(body.text ?? "").trim();
      if (!text) {
        sendJson(res, 400, { error: "text is required" });
        return true;
      }
      const voiceConv = await resolveVoiceConversation();
      const wantsStream =
        Boolean(body.stream) || String(req.headers.accept ?? "").includes("text/event-stream");
      const beforeCount = subtasks.length;

      if (!wantsStream) {
        const result = await srv.agent.ask(text, { conversation: voiceConv, ctx });
        const spawned = subtasks.slice(0, Math.max(0, subtasks.length - beforeCount));
        sendJson(res, 200, {
          ok: true,
          conversationId: voiceConv.id,
          reply: result.text,
          subtask: spawned[0] ?? null,
          mode: spawned.length > 0 ? "delegated" : "talker",
        });
        return true;
      }

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const emit = (event: string, data: unknown) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
      };

      emit("status", { phase: "thinking", label: "Thinking…" });
      const liveObs = await observeLiveGeneration(
        srv.agent.harness,
        voiceConv.id,
        {
          onRunStart() {
            emit("status", { phase: "thinking", label: "Thinking…" });
          },
          onTools(tools) {
            emit("tools", {
              tools: tools.map((t) => ({
                callId: t.callId,
                name: t.name,
                status: t.status,
              })),
            });
          },
          onTextDelta(delta, fullText) {
            emit("delta", { delta, fullText });
          },
        },
        ctx,
      );

      try {
        const result = await srv.agent.ask(text, { conversation: voiceConv, ctx });
        const spawned = subtasks.slice(0, Math.max(0, subtasks.length - beforeCount));
        emit("done", {
          ok: true,
          conversationId: voiceConv.id,
          reply: result.text,
          subtask: spawned[0] ?? null,
          mode: spawned.length > 0 ? "delegated" : "talker",
        });
      } catch (err) {
        emit("error", {
          message: err instanceof Error ? err.message : String(err),
        });
      } finally {
        liveObs.detach();
        if (!res.writableEnded) res.end();
      }
      return true;
    }

    if (req.method === "POST" && pathname === "/api/audio/transcribe") {
      const body = await readJsonBody(req);
      const audioBase64 = typeof body.audioBase64 === "string" ? body.audioBase64 : "";
      const format = typeof body.format === "string" ? body.format : "wav";
      if (!audioBase64) {
        sendJson(res, 400, { error: "audioBase64 is required" });
        return true;
      }
      const mycelBase = (process.env.MYCEL_URL || "https://mycel.thefocus.ai").replace(/\/$/, "");
      const headers: Record<string, string> = { "content-type": "application/json" };
      const apiKey = process.env.MYCEL_API_KEY?.trim();
      if (apiKey) headers.authorization = `Bearer ${apiKey}`;

      try {
        const upstream = await fetch(`${mycelBase}/api/audio/transcribe`, {
          method: "POST",
          headers,
          body: JSON.stringify({ audioBase64, format }),
        });
        const payload = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
        sendJson(res, upstream.status, payload);
      } catch (err) {
        sendJson(res, 502, {
          error: "mycel_stt_unreachable",
          message: err instanceof Error ? err.message : String(err),
        });
      }
      return true;
    }

    if (req.method === "GET" && pathname === "/api/subtasks") {
      sendJson(res, 200, { subtasks });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/subtasks") {
      const body = await readJsonBody(req);
      const title = String(body.title ?? "").trim();
      const prompt = String(body.prompt ?? "").trim() || title;
      if (!title) {
        sendJson(res, 400, { error: "title is required" });
        return true;
      }
      const { subtask } = await spawnRealSubtask({ title, prompt, source: "manual" });
      sendJson(res, 200, { subtask });
      return true;
    }

    const cancelMatch = /^\/api\/subtasks\/([^/]+)\/cancel$/.exec(pathname);
    if (req.method === "POST" && cancelMatch) {
      const sub = subtasks.find((s) => s.id === cancelMatch[1]);
      if (!sub) {
        sendJson(res, 404, { error: "Subtask not found" });
        return true;
      }
      if (sub.status === "running") {
        sub.status = "cancelled";
        sub.finishedAt = Date.now();
        sub.logs.push("[cancelled] Aborted by user");
        const subConv = await srv.agent.harness.conversation(sub.conversationId as ConversationId, ctx);
        await subConv?.abort(ctx);
      }
      sendJson(res, 200, { subtask: sub });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/notifications") {
      sendJson(res, 200, {
        notifications,
        unreadCount: notifications.filter((n) => !n.read).length,
      });
      return true;
    }

    if (req.method === "POST" && pathname === "/api/notifications/read") {
      const body = await readJsonBody(req);
      const id = typeof body.id === "string" ? body.id : undefined;
      const conversationId =
        body.conversationId !== undefined ? Number(body.conversationId) : undefined;
      for (const n of notifications) {
        if (id && n.id !== id) continue;
        if (conversationId !== undefined && Number.isFinite(conversationId) && n.conversationId !== conversationId) {
          continue;
        }
        n.read = true;
      }
      sendJson(res, 200, { ok: true, unreadCount: notifications.filter((n) => !n.read).length });
      return true;
    }

    if (req.method === "GET" && pathname === "/api/automations") {
      sendJson(res, 200, { automations });
      return true;
    }

    const autoToggleMatch = /^\/api\/automations\/([^/]+)\/toggle$/.exec(pathname);
    if (req.method === "POST" && autoToggleMatch) {
      const item = automations.find((a) => a.id === autoToggleMatch[1]);
      if (!item) {
        sendJson(res, 404, { error: "Automation not found" });
        return true;
      }
      item.enabled = !item.enabled;
      sendJson(res, 200, { automation: item });
      return true;
    }

    const autoRunMatch = /^\/api\/automations\/([^/]+)\/run$/.exec(pathname);
    if (req.method === "POST" && autoRunMatch) {
      const item = automations.find((a) => a.id === autoRunMatch[1]);
      if (!item) {
        sendJson(res, 404, { error: "Automation not found" });
        return true;
      }
      item.lastRunAt = Date.now();
      item.runCount += 1;
      const { subtask } = await spawnRealSubtask({
        title: `${item.name} #${item.runCount}`,
        prompt: item.prompt,
        source: "automation",
      });
      sendJson(res, 200, { automation: item, subtask, conversationId: subtask.conversationId });
      return true;
    }

    return false;
  };

  srv = await serveAgent({
    id: "umwelten-workbench",
    name: "Umwelten Workbench",
    description: "Threads sidebar, dedicated voice conversation thread, and background subtask alerts",
    workspaceDir: opts.workspaceDir,
    readOnlyWorkspace: !opts.writable,
    storage: new MemoryStorage(),
    ...(opts.models ? { models: opts.models } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    port: opts.port,
    sandbox: false,
    instructions:
      "You are the Umwelten workbench agent. Answer concisely. When asked to spin up a subtask, audit, or run background work, call `spin_up_subtask` so it executes in a separate thread and alerts the user when done.",
    tools: {
      ...bridge.tools,
      spin_up_subtask: spinUpSubtaskTool,
      list_subtasks: listSubtasksTool,
    },
    extensions: [bridge.extension],
    extraApiHandler,
    onUpgrade: bridge.onUpgrade,
    shell: {
      components: [
        {
          id: "workbench-layout",
          config: {
            defaultLeftCollapsed: false,
            defaultLeftWidth: 268,
            leftTitle: "Umwelten",
            hideDefaultNav: true,
            hideCenterTabs: true,
            storageKey: "umw.workbench.lab36.v2",
            order: {
              "custom:voice-conversation": 5,
              chat: 10,
              "custom:automations": 20,
              "custom:plugins": 30,
            },
          },
        },
        {
          id: "chat",
          config: {
            hideThreadControls: true,
          },
        },
        "workspace",
        "terminal",
        "beats",
      ],
      customDir: componentsDir,
    },
  });

  // Create a dedicated separate Voice Conversation thread (without changing currentConv from root).
  voiceConversationId = await createThreadOnServer({
    title: "Voice conversation",
    source: "voice",
    threadKey: "voice-conversation",
    select: false,
  });
  await bridge.initialize();

  return {
    srv,
    liveGeminiAvailable,
    getVoiceConversationId: () => voiceConversationId!,
    async close() {
      bridge.close();
      await srv.close();
    },
  };
}

async function runSmoke(): Promise<void> {
  const tmpWs = await mkdtemp(join(tmpdir(), "umw-lab36-smoke-"));
  await mkdir(tmpWs, { recursive: true });
  await writeFile(join(tmpWs, "README.md"), "# Lab 36 Smoke Workspace\n", "utf8");

  const app = await startWorkbench({
    port: 0,
    workspaceDir: tmpWs,
    models: createSmokeFauxModels(),
    model: "faux-workbench:workbench-smoke",
    smoke: true,
  });

  try {
    const baseUrl = app.srv.url;

    // 1. Manifest + custom component contract checks
    const manifestRes = await fetch(`${baseUrl}/shell/manifest.json`);
    const manifest = (await manifestRes.json()) as {
      entries: Array<{ id: string; config?: { order?: Record<string, number> } }>;
    };
    const ids = new Set(manifest.entries.map((e) => e.id));
    for (const reqId of [
      "workbench-layout",
      "chat",
      "workspace",
      "terminal",
      "beats",
      "custom:sessions",
      "custom:voice-conversation",
      "custom:automations",
      "custom:plugins",
      "custom:subtasks",
    ]) {
      assert.ok(ids.has(reqId), `manifest missing ${reqId}`);
    }
    const wbEntry = manifest.entries.find((e) => e.id === "workbench-layout");
    assert.ok(
      (wbEntry?.config?.order?.["custom:voice-conversation"] ?? 99) <
        (wbEntry?.config?.order?.chat ?? 10),
      "workbench-layout should order custom:voice-conversation as the main default panel before chat",
    );
    console.log(`PASS manifest has all ${ids.size} expected components (voice-conversation primary)`);

    const files = (await readdir(componentsDir)).filter((f) => f.endsWith(".js")).sort();
    for (const file of files) {
      const src = await readFile(join(componentsDir, file), "utf8");
      const v = validateShellComponentSource(file, src);
      assert.ok(v.ok, `${file} failed contract validation: ${JSON.stringify(v)}`);
      if (file === "voice-conversation.js") {
        assert.ok(
          !src.includes("SpeechRecognition"),
          "voice-conversation.js must not invoke browser SpeechRecognition",
        );
      }
    }
    console.log(`PASS all ${files.length} custom components pass contract validation (no browser SpeechRecognition)`);

    // 2. Separate dedicated voice conversation thread distinct from root chat thread
    const state0 = (await (await fetch(`${baseUrl}/api/state`)).json()) as {
      conversationId: number;
      conversations: Array<{ id: number; source?: string; title: string }>;
    };
    const voiceThread = (await (await fetch(`${baseUrl}/api/voice/thread`)).json()) as {
      conversationId: number;
      title: string;
    };
    assert.notEqual(
      voiceThread.conversationId,
      state0.conversationId,
      "voice thread must be separate from root text conversation",
    );
    assert.ok(
      state0.conversations.some((c) => c.id === voiceThread.conversationId && c.source === "voice"),
      "voice thread should appear in conversations with source=voice",
    );
    console.log(
      `PASS dedicated voice thread #${voiceThread.conversationId} is separate from main thread #${state0.conversationId}`,
    );

    // 3. Voice turn runs through real DurableAgent on the dedicated voice thread and delegates a subtask
    const voiceTurn = (await (
      await fetch(`${baseUrl}/api/voice/turn`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Spin up an audit subtask on this repo" }),
      })
    ).json()) as {
      ok: boolean;
      conversationId: number;
      reply: string;
      subtask?: { id: string; conversationId: number } | null;
    };
    assert.equal(voiceTurn.conversationId, voiceThread.conversationId);
    assert.ok(voiceTurn.subtask?.id, "voice turn should spawn a real subtask thread via spin_up_subtask");
    assert.notEqual(
      voiceTurn.subtask.conversationId,
      voiceThread.conversationId,
      "subtask must run in its own conversation thread",
    );

    // Wait for subtask completion + Alert notification
    let doneSub: SubtaskRecord | undefined;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const data = (await (await fetch(`${baseUrl}/api/subtasks`)).json()) as {
        subtasks: SubtaskRecord[];
      };
      doneSub = data.subtasks.find((s) => s.id === voiceTurn.subtask!.id);
      if (doneSub?.status === "done") break;
    }
    assert.equal(doneSub?.status, "done", "subtask did not finish in time");

    const notifs = (await (await fetch(`${baseUrl}/api/notifications`)).json()) as {
      notifications: NotificationRecord[];
      unreadCount: number;
    };
    assert.ok(
      notifs.notifications.some((n) => n.subtaskId === voiceTurn.subtask!.id && !n.read),
      "completion alert notification missing",
    );
    console.log(
      `PASS voice turn delegated ${voiceTurn.subtask.id} (thread #${voiceTurn.subtask.conversationId}) and fired unread alert`,
    );

    // 4. Voice turn SSE streaming emits status, delta, and done events
    const sseRes = await fetch(`${baseUrl}/api/voice/turn`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({ text: "Quick hello via SSE stream", stream: true }),
    });
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.ok(sseText.includes("event: status"), "SSE response missing event: status");
    assert.ok(sseText.includes("event: delta"), "SSE response missing event: delta");
    assert.ok(sseText.includes("event: done"), "SSE response missing event: done");
    console.log("PASS voice turn SSE streaming emits status, delta, and done");

    // 5. Automation trigger spawns a real subtask thread
    const autoRun = (await (
      await fetch(`${baseUrl}/api/automations/auto-repo-status/run`, {
        method: "POST",
        body: "{}",
      })
    ).json()) as { conversationId: number; subtask: { id: string } };
    assert.ok(Number.isFinite(autoRun.conversationId) && autoRun.subtask?.id);
    console.log(`PASS automation spawned real thread #${autoRun.conversationId} (${autoRun.subtask.id})`);
  } finally {
    await app.close();
    await rm(tmpWs, { recursive: true, force: true });
  }
}

const isDirectMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isDirectMain) {
  const { values } = parseArgs({
    options: {
      smoke: { type: "boolean", default: false },
      port: { type: "string" },
      model: { type: "string" },
      workspace: { type: "string" },
      writable: { type: "boolean", default: false },
    },
  });

  if (values.smoke) {
    runSmoke().catch((err) => {
      console.error(err);
      process.exit(1);
    });
  } else {
    const port = values.port ? Number(values.port) : Number(process.env.PORT ?? 7436);
    const workspaceDir = values.workspace ? resolve(values.workspace) : process.cwd();
    startWorkbench({
      port,
      workspaceDir,
      writable: values.writable,
      model: values.model,
    })
      .then((app) => {
        const modelStr = app.srv.model
          ? `${app.srv.model.provider}:${app.srv.model.modelId}`
          : "default";
        console.log(`Threads + Voice Workbench running at ${app.srv.url}/shell/`);
        console.log(`Model: ${modelStr}`);
        console.log(
          `Voice mode: ${app.liveGeminiAvailable ? "Gemini 3.8 Live S2S + DurableAgent" : `Real DurableAgent (${modelStr}) + Browser Speech`}`,
        );
        console.log(`Separate Voice Thread: #${app.getVoiceConversationId()}`);
        console.log(`Workspace: ${workspaceDir} (${values.writable ? "writable" : "read-only"})`);
        for (const sig of ["SIGINT", "SIGTERM"] as const) {
          process.once(sig, () => {
            void app.close().then(() => process.exit(0));
          });
        }
      })
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
  }
}
