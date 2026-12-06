import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { LiveDoc, type Conversation, type Harness } from "@earendil-works/pi-durable";
import { hasRunningTool } from "@umwelten/agent";
import { appendVoiceMeta, readVoiceDoc, updateVoiceDoc } from "./doc.js";

export interface HandleVoiceBargeInOptions {
  harness: Harness;
  conv: Conversation;
  prototype: string;
  emittedChars?: number;
  interruptingText?: string;
  reason?: string;
  hasRunningTool?: boolean;
  ctx?: Context;
}

export type VoiceBargeInResult =
  | {
      action: "steered-around-tool";
      aborted: false;
      bargeIns: number;
    }
  | {
      action: "aborted";
      aborted: true;
      bargeIns: number;
    };

/**
 * Tool-safe voice barge-in implementing `[tool-safe-voice-barge-in]` and
 * `[barge-in-during-running-tool-pin]`:
 * - When a durable `ToolTask` is currently active in `pi.live`, leaves the tool
 *   running without calling `conv.abort(ctx)`, steers any `interruptingText`
 *   with `whenBusy: "steer"`, and logs `barge_in_tool_preserved`.
 * - Otherwise (mid-generation or mid-TTS), calls `conv.abort(ctx)`, increments
 *   `VoiceSessionDoc.bargeIns`, sets `status = "interrupted"` + `lastSpokenChars`,
 *   appends `VoiceMetaEntry`, and submits `interruptingText` if provided.
 */
export async function handleVoiceBargeIn(
  options: HandleVoiceBargeInOptions,
): Promise<VoiceBargeInResult> {
  const ctx = options.ctx ?? BACKGROUND_CONTEXT;
  const toolActive =
    options.hasRunningTool !== undefined
      ? options.hasRunningTool
      : hasRunningTool(
          await options.harness
            .snapshot(LiveDoc, options.conv.id, ctx)
            .catch(() => undefined),
        );

  const interruptingText = options.interruptingText?.trim();

  if (toolActive) {
    if (interruptingText) {
      await options.conv.submit(
        { type: "input", content: interruptingText, whenBusy: "steer" },
        ctx,
      );
    }
    await appendVoiceMeta(
      options.conv,
      {
        event: "barge_in_tool_preserved",
        prototype: options.prototype,
        ...(options.reason ? { detail: options.reason } : {}),
        ...(options.emittedChars !== undefined
          ? { spokenChars: options.emittedChars }
          : {}),
        ts: Date.now(),
      },
      ctx,
    );
    const current = await readVoiceDoc(options.harness, options.conv.id, ctx);
    return {
      action: "steered-around-tool",
      aborted: false,
      bargeIns: current.bargeIns,
    };
  }

  await options.conv.abort(ctx);
  const updated = await updateVoiceDoc(
    options.conv,
    (doc) => {
      doc.status = "interrupted";
      doc.bargeIns += 1;
      if (options.emittedChars !== undefined) {
        doc.lastSpokenChars = options.emittedChars;
      }
    },
    ctx,
  );
  await appendVoiceMeta(
    options.conv,
    {
      event: "barge_in",
      prototype: options.prototype,
      detail: options.reason ?? "barge-in",
      ...(options.emittedChars !== undefined
        ? { spokenChars: options.emittedChars }
        : {}),
      ts: Date.now(),
    },
    ctx,
  );
  if (interruptingText) {
    await options.conv.submit(
      { type: "input", content: interruptingText, whenBusy: "followUp" },
      ctx,
    );
  }
  return {
    action: "aborted",
    aborted: true,
    bargeIns: updated.bargeIns,
  };
}
