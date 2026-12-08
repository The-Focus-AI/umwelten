---
title: Threads Sidebar, Dedicated Voice Conversation Mode & Background Subtasks
track: voice
status: learned
tests: Real serveAgent + DurableAgent + createDualBrainLiveBridge workbench with Active/Idle threads sidebar, dedicated separate Voice conversation thread with Mycel speech-to-text and SSE streaming, background subtasks with completion Alerts, and /api/servers plugins.
needs: [streaming, tool-calling]
run: pnpm exec tsx examples/36-threads-voice-workbench/run.ts
smoke: pnpm exec tsx examples/36-threads-voice-workbench/run.ts --smoke
---

# 36 · Threads Sidebar, Dedicated Voice Conversation Mode & Background Subtasks

![Threads Sidebar, Dedicated Voice Conversation Mode and Background Subtasks](./preview.png)

Real `serveAgent` + `DurableAgent` + `createDualBrainLiveBridge` workbench built on `@umwelten/substrate`:

- **Real models**: auto-discovers your configured runtime model via `loadEnv()` + `resolveDefaultRuntimeModel` (or override with `--model <provider:modelId>`).
- **Left sidebar (`custom:sessions`)**:
  - Top actions: **New conversation**, **Voice conversation** (linked to its own separate voice thread), **Automations**, **Plugins**
  - **Active** and **Idle** `DurableAgent` threads from `/api/state`, with `voice`, `N run`, and `new` pills
- **Dedicated Voice Conversation thread (`custom:voice-conversation`)**:
  - Lives in its own `DurableAgent` conversation thread (separate from your text chat threads)
  - Uses Gemini 3.8 Live S2S (`/api/voice-live` WebSocket + 16kHz/24kHz PCM) when `GEMINI_API_KEY` is set, or runs turns directly on your configured `DurableAgent` model with Web Audio mic + browser `SpeechRecognition` / `speechSynthesis`
- **Real background subtasks & Alerts (`custom:subtasks`)**:
  - Triggered via chat/voice tool `spin_up_subtask`, **Spin up** drawer form, or **Automations** (`Run now`)
  - Each subtask executes in its own `DurableAgent` conversation thread, streams progress via `observeLiveGeneration`, and fires **Alerts** (floating completion toasts, topbar **Alerts** bell popover, unread sidebar pill, and voice announcements)
- **Plugins (`custom:plugins`)**: wired to `serveAgent`'s real `/api/servers` MCP/A2A endpoint manager.

## Run

```bash
pnpm exec tsx examples/36-threads-voice-workbench/run.ts
```

Optional flags:

```bash
pnpm exec tsx examples/36-threads-voice-workbench/run.ts --model ollama:qwen3-coder:latest --port 7436
```

Then open <http://127.0.0.1:7436/shell/>.

## Smoke Check

```bash
pnpm exec tsx examples/36-threads-voice-workbench/run.ts --smoke
```
