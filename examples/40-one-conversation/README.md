---
title: One conversation, many agents
track: voice
status: learned
tests: Can System 1 match implicit follow-ups to concurrent durable conversations while independently choosing quick, tool-assisted or background work?
needs: [classification, streaming, tool-calling]
run: pnpm exec tsx examples/40-one-conversation/run.ts
smoke: pnpm exec tsx examples/40-one-conversation/run.ts --smoke
---

# One conversation, many agents

Type or speak into one box. Open **Inspector** to see which topic and work level System 1 picked, the lower of the two confidence scores, and the routing time.

![One conversation with three starter questions](./preview.png)

```bash
pnpm exec tsx examples/40-one-conversation/run.ts --smoke
pnpm exec tsx examples/40-one-conversation/run.ts
```

Open port 7540. With `MYCEL_API_KEY`, the lab uses Mycel for speech transcription, Clef Flash classification and the default chat model. Use `--model provider:name` to choose another chat model. Without Mycel, text uses a configured Pi classifier or falls back to structured judgments from the chat model. Use a model that supports tools.

## Try switching subjects

1. Ask “Compare npm packages zod and yup in the background.”
2. While it runs, ask “Time in Tokyo vs. Paris?”
3. Tap the mic, say “Which of those libraries has fewer dependencies?” and tap again. The follow-up should return to the package comparison. If the match is unclear, choose a topic or start a new one.

Quick answers use one model turn without tools. Interactive work gets up to six turns. Delegated work gets up to 30 and a completion button that jumps to the result. Follow-ups wait behind work on the same topic. Other topics run independently.

Open **Tools** in the sidebar to try an editable prompt for local time, npm packages, current weather (Open-Meteo), currency conversion (Frankfurter reference rates), or English Wikipedia. Replies show which tools ran. There is no shell or general web search.

## Focus or fork

Select a thread in the sidebar to focus that discussion, or select a message preview to jump to that exchange. Typed and spoken messages now stay there, while System 1 still chooses the work level. **The main stream** shows all threads together and restores automatic routing. Focus applies only to this tab. Other agents keep running.

Select **Fork here** on a completed reply, then type or speak the first message for a new topic. The branch inherits the original conversation through that reply only. Its **Forked from** link returns to the source. Cancelling before sending creates nothing.

## Voice and storage

Use HTTPS or loopback and allow microphone access. The browser records up to two minutes per turn, converts audio to 16 kHz mono WAV and sends it to Mycel. The browser reads replies aloud and announces background completions. **Stop speech** or start recording to interrupt playback without cancelling work.

This is a single-user lab. All tabs share `output/lab40` (or `--dir`), including the SQLite conversation store and `timeline.json`. The chooser receives the message and short excerpts from active topics and the ten most recently discussed topics. Only the chosen agent receives the turn in its own conversation.
