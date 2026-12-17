import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  Harness,
  LiveState,
  ToolSlot,
} from "@earendil-works/pi-durable";

const ACTIVE_TOOL_STATUSES: ReadonlySet<ToolSlot["status"]> = new Set([
  "pending",
  "running",
  "sleeping",
  "waiting",
]);

/**
 * Extract plain text from a `pi-ai` / `pi-durable` message `content` field
 * (either a string or an array of content blocks).
 */
export function extractModelMessageText(content: unknown): string {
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
 * Extract plain thinking/reasoning text from a `pi-ai` / `pi-durable` message `content` field.
 */
export function extractModelMessageThinking(content: unknown): string {
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as { type?: unknown; thinking?: unknown; text?: unknown };
    if (b.type === "thinking" && typeof b.thinking === "string") {
      out += b.thinking;
    } else if (b.type === "reasoning" && typeof b.text === "string") {
      out += b.text;
    }
  }
  return out;
}

/**
 * Return `true` when `live` (`pi.live`) has any tool or nested tool slot in an
 * active non-terminal state (`"pending"`, `"running"`, `"sleeping"`, or `"waiting"`).
 */
export function hasRunningTool(live: LiveState | undefined): boolean {
  if (!live) return false;
  if (live.tools?.some((slot) => ACTIVE_TOOL_STATUSES.has(slot.status))) {
    return true;
  }
  if (live.nestedTools?.some((slot) => ACTIVE_TOOL_STATUSES.has(slot.status))) {
    return true;
  }
  return false;
}

export interface LiveGenerationHandlers {
  onRunStart?: (taskId: string, state: LiveState) => void;
  onThinkingDelta?: (delta: string, fullThinking: string, taskId: string) => void;
  onTextDelta: (delta: string, fullText: string, taskId: string) => void;
  onTools?: (tools: ToolSlot[], taskId: string) => void;
  onRunEnd?: (taskId: string, state: LiveState) => void;
  onCommittedEntry?: (entry: {
    id: number;
    role: "user" | "model";
    text: string;
    thinking?: string;
  }) => void;
}

/**
 * Subscribe to a conversation's live `pi.live` document via `Harness.observeConversation()`.
 * Never awaits or calls Harness methods inside `advance()`; dispatches callbacks via
 * `queueMicrotask` and flushes trailing committed `AssistantEntry` text after the last
 * `PROGRESS_COMMIT` so final tokens are never clipped.
 */
export async function observeLiveGeneration(
  harness: Harness,
  convId: ConversationId,
  handlers: LiveGenerationHandlers,
  ctx: Context = BACKGROUND_CONTEXT,
): Promise<{ detach: () => void }> {
  let activeTaskId: string | undefined;
  let sentLen = 0;
  let sentThinkingLen = 0;
  let lastToolsKey = "";
  let lastSeenEntryId = 0;
  let detached = false;

  const inspectView = (view: {
    entries: readonly {
      id: number;
      model?: readonly { role?: string; content?: unknown }[];
    }[];
    docs: Readonly<Record<string, unknown>>;
  }) => {
    const live = view.docs["pi.live"] as LiveState | undefined;
    const taskId =
      live?.run?.taskId !== undefined ? String(live.run.taskId) : undefined;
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
      sentThinkingLen = 0;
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
        const committedThinking = extractModelMessageThinking(msg.content);
        if (committedThinking.length > sentThinkingLen) {
          const thinkingTail = committedThinking.slice(sentThinkingLen);
          const tid = activeTaskId;
          queueMicrotask(() => {
            if (!detached) {
              handlers.onThinkingDelta?.(thinkingTail, committedThinking, tid);
            }
          });
        }
        sentThinkingLen = 0;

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
      if (
        handlers.onCommittedEntry &&
        (msg?.role === "user" || msg?.role === "assistant")
      ) {
        const committed = extractModelMessageText(msg.content).trim();
        const committedThinking =
          msg.role === "assistant"
            ? extractModelMessageThinking(msg.content).trim()
            : "";
        if (committed || committedThinking) {
          const role = msg.role === "user" ? "user" : "model";
          const id = entry.id;
          queueMicrotask(() => {
            if (!detached)
              handlers.onCommittedEntry?.({
                id,
                role,
                text: committed,
                ...(committedThinking ? { thinking: committedThinking } : {}),
              });
          });
        }
      }
    }

    if (activeTaskId) {
      const fullThinking = extractModelMessageThinking(
        live?.generation?.message?.content,
      );
      if (fullThinking.length > sentThinkingLen) {
        const delta = fullThinking.slice(sentThinkingLen);
        sentThinkingLen = fullThinking.length;
        const tid = activeTaskId;
        queueMicrotask(() => {
          if (!detached) handlers.onThinkingDelta?.(delta, fullThinking, tid);
        });
      }

      const fullText = extractModelMessageText(
        live?.generation?.message?.content,
      );
      if (fullText.length > sentLen) {
        const delta = fullText.slice(sentLen);
        sentLen = fullText.length;
        const tid = activeTaskId;
        queueMicrotask(() => {
          if (!detached) handlers.onTextDelta(delta, fullText, tid);
        });
      }

      if (handlers.onTools && Array.isArray(live?.tools)) {
        const key = live.tools
          .map((t) => `${t.callId}:${t.name}:${t.status}`)
          .join("|");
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
      sentThinkingLen = 0;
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
