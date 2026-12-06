# What we learned

## The answer

Managed bidirectional voice edges (ElevenLabs Agents Custom LLM, Deepgram Voice Agent API, Vapi) connect cleanly to `DurableAgent` through `@umwelten/agent`'s `createOpenAiCompletionsHandler` wrapped by `@umwelten/voice`'s `createByoLlmVoiceBridge`. Streaming SSE chunks, non-streaming JSON completions, durable tool execution, and tool-safe client-disconnect barge-in all work out of the box.

## Folded into `@umwelten/voice` & `@umwelten/agent`

- `createOpenAiCompletionsHandler` (`POST /api/v1/chat/completions`, SSE `chat.completion.chunk` + `data: [DONE]` + `hasRunningTool` disconnect guard) moved to `@umwelten/agent` (`packages/agent/src/runtime/openai-compat.ts`).
- `createByoLlmVoiceBridge` (`packages/voice/src/byo-llm.ts`) layers `VoiceSessionDoc` state updates, `/api/voice-edge/events` SSE telemetry, `/api/voice-edge/configs` vendor snippets, and `handleVoiceBargeIn` disconnect handling on top of `createOpenAiCompletionsHandler`.
- `voice-byo-edge.js` moved to `packages/voice/components/byo-edge/voice-byo-edge.js`.

## Gotchas

- **Do not abort durable tools on HTTP stream drop:** When a managed edge drops the `POST /api/v1/chat/completions` connection mid-generation (`[HOLD_FOR_DISCONNECT]`), `handleVoiceBargeIn` calls `conv.abort(ctx)` and increments `VoiceSessionDoc.bargeIns`. When a durable `ToolTask` (`slow_lookup_status`) is already executing (`hasRunningTool === true`), `conv.abort(ctx)` is skipped so the tool completes and commits to `agent.sqlite`, logging `VoiceMetaEntry(event: "barge_in_tool_preserved")` instead.
- **Trailing token flush before `[DONE]`:** Fast faux or live runs can commit their final `AssistantEntry` faster than the `100ms` `PROGRESS_COMMIT` throttle; `observeLiveGeneration` + `queueMicrotask` flush in `createOpenAiCompletionsHandler` ensures the final tokens always reach the SSE wire before `data: [DONE]`.

## Smoke run

```text
PASS sse-streams-openai-chunks — chunks=5 text="Connected through the custom LLM bridge. Your..."
PASS durable-tool-runs-behind-byo-llm — tool=lookup_status committed & grounded
PASS client-disconnect-triggers-durable-abort — bargeIns=1 (HTTP abort -> conv.abort)
PASS disconnect-during-running-tool-preserves-tool — slow_lookup_status survived disconnect & committed
PASS non-streaming-completion-works — chars=128
PASS substrate-component-served — custom:voice-byo-edge mounted & served
Lab 30 (BYO-LLM bridge): all checks passed
```
