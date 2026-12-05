import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  defineDoc,
  defineEntry,
  defineExtension,
  UserEntry,
  type Conversation,
  type ConversationId,
  type Extension,
  type Harness,
  type JsonObject,
  type LiveState,
  type ToolSlot,
} from "@earendil-works/pi-durable";

export type VoiceModeStatus =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "interrupted";

export interface VoiceOption {
  name: string;
  style: string;
}

export const DEFAULT_VOICE = "Kore";

export const GEMINI_VOICES: readonly VoiceOption[] = [
  { name: "Zephyr", style: "Bright" },
  { name: "Puck", style: "Upbeat" },
  { name: "Charon", style: "Informative" },
  { name: "Kore", style: "Firm" },
  { name: "Fenrir", style: "Excitable" },
  { name: "Leda", style: "Youthful" },
  { name: "Orus", style: "Firm" },
  { name: "Aoede", style: "Breezy" },
  { name: "Callirrhoe", style: "Easy-going" },
  { name: "Autonoe", style: "Bright" },
  { name: "Enceladus", style: "Breathy" },
  { name: "Iapetus", style: "Clear" },
  { name: "Umbriel", style: "Easy-going" },
  { name: "Algieba", style: "Smooth" },
  { name: "Despina", style: "Smooth" },
  { name: "Erinome", style: "Clear" },
  { name: "Algenib", style: "Gravelly" },
  { name: "Rasalgethi", style: "Informative" },
  { name: "Laomedeia", style: "Upbeat" },
  { name: "Achernar", style: "Soft" },
  { name: "Alnilam", style: "Firm" },
  { name: "Schedar", style: "Even" },
  { name: "Gacrux", style: "Mature" },
  { name: "Pulcherrima", style: "Forward" },
  { name: "Achird", style: "Friendly" },
  { name: "Zubenelgenubi", style: "Casual" },
  { name: "Vindemiatrix", style: "Gentle" },
  { name: "Sadachbia", style: "Lively" },
  { name: "Sadaltager", style: "Knowledgeable" },
  { name: "Sulafat", style: "Warm" },
];

export function resolveVoiceName(input: string): VoiceOption | undefined {
  const needle = input.trim().toLowerCase();
  if (!needle) return undefined;
  return (
    GEMINI_VOICES.find((v) => v.name.toLowerCase() === needle) ??
    GEMINI_VOICES.find((v) => v.style.toLowerCase() === needle)
  );
}

export function voiceCatalogSummary(): string {
  return GEMINI_VOICES.map((v) => `${v.name} (${v.style})`).join(", ");
}

export interface VoiceSessionState extends JsonObject {
  prototype: string;
  status: VoiceModeStatus;
  voice: string;
  turns: number;
  bargeIns: number;
  lastSpokenChars: number;
  resumptionHandle: string;
  updatedAt: number;
}

export const VoiceSessionDoc = defineDoc<VoiceSessionState>({
  kind: "umwelten.voice",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    prototype: "",
    status: "idle",
    voice: DEFAULT_VOICE,
    turns: 0,
    bargeIns: 0,
    lastSpokenChars: 0,
    resumptionHandle: "",
    updatedAt: 0,
  }),
  checkpointWhen: () => true,
});

export type VoiceMetaData = {
  event: string;
  prototype: string;
  detail?: string;
  spokenChars?: number;
  ts: number;
};

export const VoiceMetaEntry = defineEntry<VoiceMetaData>("umwelten.voice-meta");

export function createVoiceExtension(): Extension {
  return defineExtension({
    name: "umwelten.voice",
  });
}

export async function updateVoiceDoc(
  conv: Conversation,
  mutate: (doc: VoiceSessionState) => void,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<VoiceSessionState> {
  return conv.commit(async (tx) => {
    const doc = await tx.doc(VoiceSessionDoc, conv.id);
    mutate(doc);
    doc.updatedAt = Date.now();
    return { ...doc };
  }, ctx);
}

export async function readVoiceDoc(
  harness: Harness,
  convId: ConversationId,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<VoiceSessionState> {
  const snap = await harness.snapshot(VoiceSessionDoc, convId, ctx);
  return (
    snap ?? {
      prototype: "",
      status: "idle",
      voice: DEFAULT_VOICE,
      turns: 0,
      bargeIns: 0,
      lastSpokenChars: 0,
      resumptionHandle: "",
      updatedAt: 0,
    }
  );
}

export async function appendVoiceMeta(
  conv: Conversation,
  data: VoiceMetaData,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<void> {
  await conv.submit(
    {
      type: "write",
      entry: {
        kind: "umwelten.voice-meta",
        data,
      },
    },
    ctx,
  );
}

/**
 * Passively mirror a Live user turn (`UserEntry`) into the durable conversation
 * without triggering a duplicate LLM run, so shared views like `chat.js` render it.
 */
export async function appendMirroredUserTurn(
  conv: Conversation,
  text: string,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  await conv.submit(
    {
      type: "write",
      entry: {
        kind: UserEntry.kind,
        model: [
          {
            role: "user",
            content: [{ type: "text", text: trimmed }],
            timestamp: Date.now(),
          },
        ],
      },
    },
    ctx,
  );
}

/**
 * Passively mirror a Live assistant turn (`AssistantEntry`) into the durable
 * conversation without triggering a run, so shared views like `chat.js` render it.
 */
export async function appendMirroredAssistantTurn(
  conv: Conversation,
  text: string,
  modelId: string,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return;
  await conv.submit(
    {
      type: "write",
      entry: {
        kind: AssistantEntry.kind,
        model: [
          {
            role: "assistant",
            content: [{ type: "text", text: trimmed }],
            api: "google-generative-ai",
            provider: "google",
            model: modelId,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: Date.now(),
          },
        ],
      },
    },
    ctx,
  );
}

export interface LiveContextTurn {
  role: "user" | "model";
  parts: Array<{ text: string }>;
}

function extractModelMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      out += (block as { text: string }).text;
    }
  }
  return out;
}

/**
 * Load the most recent user/assistant conversation turns from durable storage so a
 * freshly opened or reconnected Gemini Live session can hydrate its context.
 */
export async function loadRecentLiveTurns(
  conv: Conversation,
  limit = 20,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<{ turns: LiveContextTurn[]; lastEntryId: number }> {
  const page = await conv.entries({ order: "ascending" }, 500, undefined, ctx);
  const allTurns: LiveContextTurn[] = [];
  let lastEntryId = 0;
  for (const entry of page.items) {
    if (entry.id > lastEntryId) lastEntryId = entry.id;
    const message = entry.model?.[0];
    if (!message) continue;
    if (UserEntry.is(entry) && message.role === "user") {
      const text = extractModelMessageText(message.content).trim();
      if (text) allTurns.push({ role: "user", parts: [{ text }] });
    } else if (AssistantEntry.is(entry) && message.role === "assistant") {
      const text = extractModelMessageText(message.content).trim();
      if (text) allTurns.push({ role: "model", parts: [{ text }] });
    }
  }
  return {
    turns: allTurns.slice(-limit),
    lastEntryId,
  };
}

export interface LiveGenerationHandlers {
  onRunStart?: (taskId: string, state: LiveState) => void;
  onTextDelta: (delta: string, fullText: string, taskId: string) => void;
  onTools?: (tools: ToolSlot[], taskId: string) => void;
  onRunEnd?: (taskId: string, state: LiveState) => void;
  onCommittedEntry?: (entry: { id: number; role: "user" | "model"; text: string }) => void;
}

/**
 * Subscribe to a conversation's live `pi.live` document via `Harness.observeConversation()`.
 * Never awaits or calls Harness methods inside `advance()`; dispatches callbacks via `queueMicrotask`.
 */
export async function observeLiveGeneration(
  harness: Harness,
  convId: ConversationId,
  handlers: LiveGenerationHandlers,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<{ detach: () => void }> {
  let activeTaskId: string | undefined;
  let sentLen = 0;
  let lastToolsKey = "";
  let lastSeenEntryId = 0;
  let detached = false;

  const inspectView = (view: { entries: readonly { id: number; model?: readonly { role?: string; content?: unknown }[] }[]; docs: Readonly<Record<string, unknown>> }) => {
    const live = view.docs["pi.live"] as LiveState | undefined;
    const taskId = live?.run?.taskId !== undefined ? String(live.run.taskId) : undefined;
    if (taskId && taskId !== activeTaskId) {
      const prevTaskId = activeTaskId;
      if (prevTaskId) {
        const snapshot = live ?? {};
        queueMicrotask(() => {
          if (!detached) handlers.onRunEnd?.(prevTaskId, snapshot);
        });
      }
      activeTaskId = taskId;
      sentLen = 0;
      lastToolsKey = "";
      const snapshot = live ?? {};
      queueMicrotask(() => {
        if (!detached) handlers.onRunStart?.(taskId, snapshot);
      });
    }

    for (const entry of view.entries) {
      if (entry.id <= lastSeenEntryId) continue;
      lastSeenEntryId = entry.id;
      const msg = entry.model?.[0];
      if (activeTaskId && msg?.role === "assistant") {
        const committedText = extractModelMessageText(msg.content);
        if (committedText.length > sentLen) {
          const tail = committedText.slice(sentLen);
          const tid = activeTaskId;
          queueMicrotask(() => {
            if (!detached) handlers.onTextDelta(tail, committedText, tid);
          });
        }
        sentLen = 0;
      }
      if (handlers.onCommittedEntry && (msg?.role === "user" || msg?.role === "assistant")) {
        const committed = extractModelMessageText(msg.content).trim();
        if (committed) {
          const role = msg.role === "user" ? "user" : "model";
          const id = entry.id;
          queueMicrotask(() => {
            if (!detached) handlers.onCommittedEntry?.({ id, role, text: committed });
          });
        }
      }
    }

    if (activeTaskId) {
      const fullText = extractModelMessageText(live?.generation?.message?.content);
      if (fullText.length > sentLen) {
        const delta = fullText.slice(sentLen);
        sentLen = fullText.length;
        const tid = activeTaskId;
        queueMicrotask(() => {
          if (!detached) handlers.onTextDelta(delta, fullText, tid);
        });
      }

      if (handlers.onTools && Array.isArray(live?.tools)) {
        const key = live.tools.map((t) => `${t.callId}:${t.name}:${t.status}`).join("|");
        if (key !== lastToolsKey) {
          lastToolsKey = key;
          const tools = [...live.tools];
          const tid = activeTaskId;
          queueMicrotask(() => {
            if (!detached) handlers.onTools?.(tools, tid);
          });
        }
      }
    }

    if (!live?.run && activeTaskId) {
      const endedTaskId = activeTaskId;
      activeTaskId = undefined;
      sentLen = 0;
      lastToolsKey = "";
      const snapshot = live ?? {};
      queueMicrotask(() => {
        if (!detached) handlers.onRunEnd?.(endedTaskId, snapshot);
      });
    }
  };

  const obs = await harness.observeConversation(
    convId,
    {
      advance(call) {
        if (detached || call.kind !== "value") return;
        inspectView(call.value);
      },
      end() {
        detached = true;
      },
    },
    ctx,
  );

  for (const entry of obs.value.entries) {
    if (entry.id > lastSeenEntryId) lastSeenEntryId = entry.id;
  }
  inspectView(obs.value);

  return {
    detach() {
      detached = true;
      obs.detach();
    },
  };
}

/**
 * Turns incremental Markdown LLM deltas into speakable clauses while summarizing
 * fenced code blocks so TTS does not read raw syntax aloud.
 */
export class SpeakabilityChunker {
  private buffer = "";
  private inCodeBlock = false;
  private codeChars = 0;
  private emittedCodeNotice = false;

  reset(): void {
    this.buffer = "";
    this.inCodeBlock = false;
    this.codeChars = 0;
    this.emittedCodeNotice = false;
  }

  push(delta: string): string[] {
    if (!delta) return [];
    this.buffer += delta;
    return this.drain(false);
  }

  flush(): string[] {
    return this.drain(true);
  }

  private cleanMarkdown(raw: string): string {
    return raw
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/^\s*[-*+]\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  private drain(finalFlush: boolean): string[] {
    const clauses: string[] = [];

    while (this.buffer.length > 0) {
      if (this.inCodeBlock) {
        const closeIdx = this.buffer.indexOf("```");
        if (closeIdx === -1) {
          this.codeChars += this.buffer.length;
          this.buffer = "";
          if (!this.emittedCodeNotice && this.codeChars > 0) {
            this.emittedCodeNotice = true;
            clauses.push("I included a code block; check the chat panel.");
          }
          break;
        }
        this.codeChars += closeIdx;
        this.buffer = this.buffer.slice(closeIdx + 3);
        this.inCodeBlock = false;
        if (!this.emittedCodeNotice) {
          clauses.push("I included a code block; check the chat panel.");
        }
        this.emittedCodeNotice = false;
        this.codeChars = 0;
        continue;
      }

      const fenceIdx = this.buffer.indexOf("```");
      if (fenceIdx !== -1) {
        const before = this.buffer.slice(0, fenceIdx);
        this.buffer = this.buffer.slice(fenceIdx + 3);
        this.inCodeBlock = true;
        this.codeChars = 0;
        this.emittedCodeNotice = false;
        const cleaned = this.cleanMarkdown(before);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (!finalFlush && this.buffer.endsWith("``")) {
        break;
      }

      // Split on sentence boundaries, semicolons, or newlines
      const match = /([.!?]+(?:\s+|$)|;\s+|\n+)/.exec(this.buffer);
      if (match && match.index !== undefined) {
        const end = match.index + match[0].length;
        const head = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end);
        const cleaned = this.cleanMarkdown(head);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (!finalFlush && this.buffer.length >= 140) {
        const cut = this.buffer.lastIndexOf(" ", 120);
        const splitAt = cut > 40 ? cut + 1 : 120;
        const head = this.buffer.slice(0, splitAt);
        this.buffer = this.buffer.slice(splitAt);
        const cleaned = this.cleanMarkdown(head);
        if (cleaned) clauses.push(cleaned);
        continue;
      }

      if (finalFlush) {
        const cleaned = this.cleanMarkdown(this.buffer);
        this.buffer = "";
        if (cleaned) clauses.push(cleaned);
      }
      break;
    }

    return clauses;
  }
}

/**
 * Synthesize 16-bit signed LE mono PCM sine wave bytes with short fade envelope
 * so offline smoke tests and mock browser playback produce clean audible tones.
 */
export function makePcmTone(
  freqHz: number,
  durationMs: number,
  sampleRate = 24000,
  amplitude = 0.18,
): Buffer {
  const sampleCount = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const buf = Buffer.allocUnsafe(sampleCount * 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.01), Math.floor(sampleCount / 4));
  for (let i = 0; i < sampleCount; i++) {
    let env = 1;
    if (fadeSamples > 0) {
      if (i < fadeSamples) env = i / fadeSamples;
      else if (i > sampleCount - fadeSamples) env = (sampleCount - i) / fadeSamples;
    }
    const sample = Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * amplitude * env;
    const int16 = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(int16, i * 2);
  }
  return buf;
}

export interface SmokeRunner {
  check(name: string, fn: () => Promise<string | void> | string | void): Promise<void>;
  finish(): never;
}

export function createSmokeRunner(label: string): SmokeRunner {
  let failures = 0;
  return {
    async check(name, fn) {
      try {
        const detail = await fn();
        console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
      } catch (err) {
        failures += 1;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`FAIL ${name} — ${msg}`);
      }
    },
    finish() {
      if (failures > 0) {
        console.error(`${label}: ${failures} check(s) failed`);
        process.exit(1);
      }
      console.log(`${label}: all checks passed`);
      process.exit(0);
    },
  };
}
