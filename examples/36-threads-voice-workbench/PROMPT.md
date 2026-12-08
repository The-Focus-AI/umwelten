# Prompt — Threads Sidebar, Dedicated Voice Conversation Mode & Background Subtasks

Build `examples/36-threads-voice-workbench/run.ts` using real `serveAgent`, `DurableAgent`, and `createDualBrainLiveBridge` on `@umwelten/substrate`:

1. Left sidebar (`custom:sessions`): top navigation items (**New conversation**, **Voice conversation**, **Automations**, **Plugins**) above **Active** and **Idle** `DurableAgent` threads synced with `/api/state`.
2. Dedicated Voice Conversation panel (`custom:voice-conversation`): operates on its own separate `DurableAgent` thread (`select: false` when created so it does not hijack the main chat), streams turns via SSE (`POST /api/voice/turn`) with live status phases (`connecting`, `thinking`, `streaming`) and captures mic audio as 16 kHz mono WAV posted to Mycel `/v1/audio/transcriptions` (`/api/audio/transcribe`).
3. Background subtasks & Alerts (`custom:subtasks`, `spin_up_subtask`, `list_subtasks`): run each subtask on an isolated `DurableAgent` thread, observe live tool progress, and fire completion alerts (toast banner, bell popover, unread badge).
4. Plugins (`custom:plugins`) and Automations (`custom:automations`) backed by `/api/servers` and `/api/automations`.
5. Include `--smoke` offline checks covering manifest, component contracts, threads, separate voice thread SSE streaming, subtask spawn + completion alert, and `/api/servers` plugins.
