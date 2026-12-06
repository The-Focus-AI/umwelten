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
} from "@earendil-works/pi-durable";
import { extractModelMessageText, type DurableAgent } from "@umwelten/agent";
import { tool, type ExecutableTool } from "@umwelten/pi";
import { z } from "zod";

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

/** Match a Gemini speaking voice by name or style keyword (case-insensitive). */
export function resolveVoiceName(input: string): VoiceOption | undefined {
  const needle = input.trim().toLowerCase();
  if (!needle) return undefined;
  return (
    GEMINI_VOICES.find((v) => v.name.toLowerCase() === needle) ??
    GEMINI_VOICES.find((v) => v.style.toLowerCase() === needle)
  );
}

/** Format all built-in Gemini voices as `"Name (Style), ..."` for tool prompts. */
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

/** Extension marker registering voice session usage on a `DurableAgent`. */
export function createVoiceExtension(): Extension {
  return defineExtension({
    name: "umwelten.voice",
  });
}

/** Atomically mutate `VoiceSessionDoc` for `conv` and stamp `updatedAt`. */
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

/** Read a conversation's `VoiceSessionDoc` snapshot with safe default values. */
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

/** Append an audit/telemetry `VoiceMetaEntry` to the durable conversation store. */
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

export type VoiceChangeResult =
  | { ok: true; voice: string; style: string; unchanged: boolean }
  | { ok: false; error: string; availableVoices: string };

export interface VoiceChangeEvent {
  voice: string;
  style: string;
  source: "ui" | "tool";
  announce: boolean;
}

export interface VoiceControllerOptions {
  getAgent: () => DurableAgent;
  prototype: string;
  initialVoice?: string;
  resetResumptionOnChange?: boolean;
  onVoiceChanged?: (event: VoiceChangeEvent) => void | Promise<void>;
  ctx?: Context;
}

export interface VoiceController {
  getVoice: () => string;
  hydrateVoice: (voiceName: string) => void;
  setVoice: (
    requested: string,
    source?: "ui" | "tool",
    announce?: boolean,
  ) => Promise<VoiceChangeResult>;
  tool: ExecutableTool<{ voice: string }, VoiceChangeResult>;
}

/**
 * Create a shared voice state controller + `set_voice` tool so UI controls and
 * agent tool calls update `VoiceSessionDoc` and `VoiceMetaEntry` identically.
 */
export function createVoiceController(
  options: VoiceControllerOptions,
): VoiceController {
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;
  let currentVoice =
    resolveVoiceName(
      options.initialVoice ?? process.env.GEMINI_TTS_VOICE ?? DEFAULT_VOICE,
    )?.name ?? DEFAULT_VOICE;

  async function setVoice(
    requested: string,
    source: "ui" | "tool" = "ui",
    announce = false,
  ): Promise<VoiceChangeResult> {
    const match = resolveVoiceName(requested);
    if (!match) {
      return {
        ok: false,
        error: `Unknown voice "${requested}"`,
        availableVoices: voiceCatalogSummary(),
      };
    }
    if (match.name === currentVoice) {
      return {
        ok: true,
        voice: match.name,
        style: match.style,
        unchanged: true,
      };
    }
    currentVoice = match.name;
    const conv = await options.getAgent().root(ctx);
    await updateVoiceDoc(
      conv,
      (doc) => {
        doc.voice = match.name;
        if (options.resetResumptionOnChange) {
          doc.resumptionHandle = "";
        }
      },
      ctx,
    );
    await appendVoiceMeta(
      conv,
      {
        event: "voice_changed",
        prototype: options.prototype,
        detail: `${match.name} (${match.style}) via ${source}`,
        ts: Date.now(),
      },
      ctx,
    );
    await options.onVoiceChanged?.({
      voice: match.name,
      style: match.style,
      source,
      announce,
    });
    return {
      ok: true,
      voice: match.name,
      style: match.style,
      unchanged: false,
    };
  }

  const voiceTool = tool({
    description:
      `Change the agent's speaking voice for subsequent spoken clauses. ` +
      `Use when the user asks to switch voices or match a tone/style. Available voices: ${voiceCatalogSummary()}.`,
    inputSchema: z.object({
      voice: z
        .string()
        .describe(
          "Voice name (e.g. 'Puck', 'Sulafat', 'Algenib', 'Kore') or style keyword",
        ),
    }),
    execute: async ({ voice }) => setVoice(voice, "tool", false),
  });

  return {
    getVoice: () => currentVoice,
    hydrateVoice(voiceName: string) {
      const match = resolveVoiceName(voiceName);
      if (match) currentVoice = match.name;
    },
    setVoice,
    tool: voiceTool,
  };
}
