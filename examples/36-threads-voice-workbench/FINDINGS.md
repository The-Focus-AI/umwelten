# Findings — Lab 36: Threads Sidebar, Dedicated Voice Conversation Mode & Background Subtasks

1. **Separate Thread Without Hijacking `currentConv`:** Adding `select !== false` support to `POST /api/chat` and `POST /api/chat/new` lets the dedicated Voice thread initialize cleanly in `knownConversations` while leaving the user's text chat active.
2. **Real Audio Transcription Instead of Browser SpeechRecognition:** macOS browsers trigger OS Speech Recognition permission dialogs for `window.SpeechRecognition`; recording 16 kHz mono WAV via Web Audio API and proxying to `/api/audio/transcribe` (Mycel STT) works reliably across browsers without native OS dialogs.
3. **Eliminating Duplicate User Messages & Blank Delays:** Optimistically appending a single user bubble and streaming SSE `status` (`connecting`, `thinking`) followed by `delta` tokens removes duplicate sends and blank UI stalls between prompt submission and final reply.
4. **Substrate Component Contract:** Custom Substrate components must not put `workbenchKey` inside `inject: [...]` so solo routes keep mounting; instead use `ctx.get(workbenchKey)` lazily and custom `shell:*` window events.
