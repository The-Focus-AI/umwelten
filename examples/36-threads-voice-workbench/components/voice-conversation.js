/**
 * Custom Substrate component: `voice-conversation` (primary center stage)
 *
 * Clean, distraction-free voice conversation panel bound to its own separate
 * DurableAgent thread:
 *   - When `GEMINI_API_KEY` is set: streams 16 kHz PCM16 over `/api/voice-live`
 *   - Otherwise: records 16 kHz mono 16-bit PCM WAV via MediaRecorder + OfflineAudioContext
 *     and transcribes via `POST /api/audio/transcribe` (Mycel STT) before sending to your
 *     configured DurableAgent model (zero OS speech-permission prompts)
 *   - Displays inline completion alerts when background subtasks finish
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-vc {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 0;
  padding: 14px 20px;
}
.umw-vc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.umw-vc-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.umw-vc-head-left h2 {
  margin: 0;
  font-size: var(--text-lg);
}
.umw-vc-head-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  padding-right: 36px;
}
.umw-vc-stage {
  flex: 1;
  min-height: 0;
  width: 100%;
  max-width: 720px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding-top: 14px;
}
.umw-vc-feed {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 2px 12px;
}
.umw-vc-empty {
  margin: auto 0;
  text-align: center;
  padding: 36px 16px;
  color: var(--ink-3);
  font-size: var(--text-sm);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.umw-vc-empty-title {
  font-size: var(--text-base);
  font-weight: 600;
  color: var(--ink);
}
.umw-vc-turn {
  max-width: 86%;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: var(--text-sm);
  line-height: 1.5;
  overflow-wrap: anywhere;
  align-self: flex-start;
}
.umw-vc-turn p:first-child { margin-top: 0; }
.umw-vc-turn p:last-child { margin-bottom: 0; }
.umw-vc-turn.user {
  align-self: flex-end;
  background: var(--ink);
  color: var(--on-action);
  border-color: var(--ink);
  white-space: pre-wrap;
}
.umw-vc-turn.live {
  min-width: 220px;
  border-color: var(--border-strong);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.umw-vc-live-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-2);
}
.umw-vc-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.umw-vc-tool-pill {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--ink-2);
}
.umw-vc-tool-pill.running {
  border-color: var(--live-border);
  background: var(--live-bg);
  color: var(--live);
}
.umw-vc-turn.alert {
  align-self: stretch;
  max-width: 100%;
  border-color: var(--live-border);
  background: var(--live-bg);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.umw-vc-dock {
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.umw-vc-meter {
  height: 3px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.umw-vc-meter-fill {
  height: 100%;
  width: 0%;
  background: var(--live);
  transition: width 70ms linear;
}
.umw-vc-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.umw-vc-mic {
  width: 40px;
  height: 40px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--ink);
  font-size: 16px;
  display: grid;
  place-items: center;
  cursor: pointer;
  flex-shrink: 0;
  transition: background 150ms ease, box-shadow 150ms ease, transform 120ms ease;
}
.umw-vc-mic:hover:not(:disabled) {
  border-color: var(--ink);
}
.umw-vc-mic.active {
  background: var(--live);
  color: var(--on-action);
  border-color: var(--live);
  box-shadow: 0 0 0 5px var(--live-bg);
}
.umw-vc-mic.busy {
  opacity: 0.6;
  cursor: progress;
}
.umw-vc-bar .input {
  flex: 1;
  min-width: 0;
  height: 40px;
}
.umw-vc-tts {
  height: 40px;
  min-width: 40px;
  padding: 0 10px;
  border-radius: var(--r-md);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--ink-2);
  cursor: pointer;
  font-size: 14px;
  flex-shrink: 0;
}
.umw-vc-tts[aria-pressed="true"] {
  border-color: var(--border-strong);
  background: var(--surface);
  color: var(--ink);
}
.umw-vc-error {
  font-size: var(--text-xs);
  color: var(--danger);
}
`;

async function blobTo16kMonoWavBase64(blob) {
  const arrayBuf = await blob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const decodeCtx = new AudioCtx();
  let decoded;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuf.slice(0));
  } finally {
    await decodeCtx.close().catch(() => {});
  }
  const targetRate = 16000;
  const frameCount = Math.max(1, Math.ceil(decoded.duration * targetRate));
  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  const samples = rendered.getChannelData(0);

  const wavBuf = new ArrayBuffer(44 + samples.length * 2);
  const dv = new DataView(wavBuf);
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i));
  };
  writeAscii(0, "RIFF");
  dv.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(8, "WAVEfmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, targetRate, true);
  dv.setUint32(28, targetRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(36, "data");
  dv.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  const bytes = new Uint8Array(wavBuf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export default {
  name: "voice-conversation",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-vc";
    card.dataset.component = "custom:voice-conversation";
    card.dataset.zone = "center";
    card.dataset.order = "5";
    card.dataset.fill = "true";
    card.dataset.title = "Voice";

    // Minimal Header
    const head = document.createElement("div");
    head.className = "umw-vc-head";
    const headLeft = document.createElement("div");
    headLeft.className = "umw-vc-head-left";
    const statusDot = document.createElement("span");
    statusDot.className = "live-dot";
    const h2 = document.createElement("h2");
    h2.textContent = "Voice";
    const threadTag = document.createElement("span");
    threadTag.className = "tag mono";
    threadTag.textContent = "#—";
    const modelTag = document.createElement("span");
    modelTag.className = "tag mono";
    modelTag.textContent = "connecting…";
    headLeft.append(statusDot, h2, threadTag, modelTag);

    const headRight = document.createElement("div");
    headRight.className = "umw-vc-head-right";
    const runningSubsBtn = document.createElement("button");
    runningSubsBtn.type = "button";
    runningSubsBtn.className = "tag live";
    runningSubsBtn.style.cursor = "pointer";
    runningSubsBtn.hidden = true;
    const newVoiceBtn = document.createElement("button");
    newVoiceBtn.type = "button";
    newVoiceBtn.className = "btn secondary sm";
    newVoiceBtn.textContent = "New";
    headRight.append(runningSubsBtn, newVoiceBtn);
    head.append(headLeft, headRight);

    // Centered stage
    const stage = document.createElement("div");
    stage.className = "umw-vc-stage";
    const feed = document.createElement("div");
    feed.className = "umw-vc-feed";

    // Clean bottom dock
    const dock = document.createElement("div");
    dock.className = "umw-vc-dock";
    const meter = document.createElement("div");
    meter.className = "umw-vc-meter";
    meter.hidden = true;
    const meterFill = document.createElement("div");
    meterFill.className = "umw-vc-meter-fill";
    meter.append(meterFill);

    const errLine = document.createElement("div");
    errLine.className = "umw-vc-error";
    errLine.hidden = true;

    const form = document.createElement("form");
    form.className = "umw-vc-bar";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "umw-vc-mic";
    micBtn.textContent = "🎙";
    micBtn.title = "Record voice turn (transcribed via Mycel STT)";
    micBtn.setAttribute("aria-label", "Record voice turn");

    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "Tap the mic or type a message…";

    const ttsBtn = document.createElement("button");
    ttsBtn.type = "button";
    ttsBtn.className = "umw-vc-tts";
    ttsBtn.textContent = "🔊";
    ttsBtn.setAttribute("aria-pressed", "true");
    ttsBtn.title = "Toggle spoken replies";

    const stopSpeakBtn = document.createElement("button");
    stopSpeakBtn.type = "button";
    stopSpeakBtn.className = "btn danger sm";
    stopSpeakBtn.textContent = "Stop";
    stopSpeakBtn.hidden = true;

    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn primary";
    sendBtn.textContent = "Send";

    form.append(micBtn, input, ttsBtn, stopSpeakBtn, sendBtn);
    dock.append(meter, errLine, form);
    stage.append(feed, dock);
    card.append(head, stage);
    region.append(card);

    let disposed = false;
    let voiceLive = false;
    let ttsEnabled = true;
    let liveGeminiAvailable = false;
    let voiceConversationId = null;
    let pollTimer = null;
    let ws = null;
    let liveAudioPipeline = null;
    let activeRecorder = null;
    let activeStream = null;
    let meterCtx = null;
    let meterRaf = null;
    let lastSig = "";
    let committedMessages = [];
    let activeTurn = null;
    const inlineAlerts = [];

    function getWb() {
      try {
        return ctx.get(workbenchKey);
      } catch {
        return null;
      }
    }

    function showErr(msg) {
      if (!msg) {
        errLine.hidden = true;
        errLine.textContent = "";
      } else {
        errLine.hidden = false;
        errLine.textContent = String(msg);
      }
    }

    function speakText(text) {
      if (!ttsEnabled || typeof window.speechSynthesis === "undefined") return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.rate = 1.05;
        stopSpeakBtn.hidden = false;
        utter.onend = () => {
          if (!disposed) stopSpeakBtn.hidden = true;
        };
        utter.onerror = () => {
          if (!disposed) stopSpeakBtn.hidden = true;
        };
        window.speechSynthesis.speak(utter);
      } catch {
        stopSpeakBtn.hidden = true;
      }
    }

    function renderTurns(messages) {
      const sourceMessages = Array.isArray(messages) ? messages : committedMessages;
      const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
      const items = [];
      for (const m of sourceMessages) {
        if (m.role === "user" && m.text) {
          items.push({ kind: "user", text: String(m.text) });
        } else if (m.role === "assistant" && m.text) {
          items.push({ kind: "assistant", text: String(m.text) });
        }
      }
      if (activeTurn) {
        const lastCommittedUser = [...items].reverse().find((x) => x.kind === "user");
        const lastItem = items[items.length - 1];
        const alreadyCommitted =
          (lastItem?.kind === "user" && lastItem.text.trim() === activeTurn.userText.trim()) ||
          (lastCommittedUser?.text.trim() === activeTurn.userText.trim() && activeTurn.streamText.length > 0);
        if (!alreadyCommitted) {
          items.push({ kind: "user", text: activeTurn.userText });
        }
        items.push({
          kind: "live",
          phase: activeTurn.phase,
          label: activeTurn.label,
          tools: activeTurn.tools,
          streamText: activeTurn.streamText,
        });
      }
      for (const a of inlineAlerts) items.push(a);

      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "umw-vc-empty";
        const t = document.createElement("div");
        t.className = "umw-vc-empty-title";
        t.textContent = "Ready to talk";
        const sub = document.createElement("div");
        sub.textContent = "Tap the mic or type below. Ask me to spin up subtasks in the background.";
        empty.append(t, sub);
        feed.replaceChildren(empty);
        return;
      }

      feed.replaceChildren(
        ...items.map((item) => {
          const el = document.createElement("div");
          el.className = `umw-vc-turn ${item.kind}`;
          if (item.kind === "assistant") {
            el.append(renderMarkdown(item.text));
          } else if (item.kind === "live") {
            const statusRow = document.createElement("div");
            statusRow.className = "umw-vc-live-status";
            const dot = document.createElement("span");
            dot.className = "live-dot";
            const lbl = document.createElement("span");
            lbl.textContent = item.label || "Thinking…";
            statusRow.append(dot, lbl);
            el.append(statusRow);

            if (Array.isArray(item.tools) && item.tools.length) {
              const toolsRow = document.createElement("div");
              toolsRow.className = "umw-vc-tools";
              for (const t of item.tools) {
                const pill = document.createElement("span");
                const isRunning = t.status === "running" || t.status === "pending";
                pill.className = `umw-vc-tool-pill${isRunning ? " running" : ""}`;
                pill.textContent = `${t.name} · ${t.status}`;
                toolsRow.append(pill);
              }
              el.append(toolsRow);
            }

            if (item.streamText) {
              const body = document.createElement("div");
              body.append(renderMarkdown(item.streamText));
              el.append(body);
            }
          } else if (item.kind === "alert") {
            const msg = document.createElement("span");
            msg.textContent = `🔔 ${item.title}: ${item.summary}`;
            el.append(msg);
            if (item.conversationId !== undefined) {
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "btn secondary sm";
              btn.textContent = "Open";
              btn.onclick = () => {
                getWb()?.activate("center", "chat");
                window.dispatchEvent(
                  new CustomEvent("shell:thread-select", { detail: { conversationId: item.conversationId } }),
                );
              };
              el.append(btn);
            }
          } else {
            el.textContent = item.text;
          }
          return el;
        }),
      );
      if (nearBottom || activeTurn) feed.scrollTop = feed.scrollHeight;
    }

    async function sendVoiceTurn(text) {
      const clean = String(text ?? "").trim();
      if (!clean || disposed) return;
      showErr("");

      if (liveGeminiAvailable && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "utterance", text: clean }));
        return;
      }

      sendBtn.disabled = true;
      activeTurn = {
        userText: clean,
        phase: "connecting",
        label: "Connecting…",
        tools: [],
        streamText: "",
      };
      renderTurns(committedMessages);

      let finalReply = "";
      try {
        const res = await fetch(apiUrl("/api/voice/turn"), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "text/event-stream",
          },
          body: JSON.stringify({ text: clean, stream: true }),
        });

        const contentType = res.headers.get("content-type") || "";
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.error || `HTTP ${res.status}`);
        }

        if (!contentType.includes("text/event-stream") || !res.body) {
          const data = await res.json();
          finalReply = data.reply || "";
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let boundary;
            while ((boundary = buffer.indexOf("\n\n")) !== -1) {
              const block = buffer.slice(0, boundary);
              buffer = buffer.slice(boundary + 2);
              let evtName = "message";
              const dataLines = [];
              for (const line of block.split("\n")) {
                if (line.startsWith("event:")) evtName = line.slice(6).trim();
                else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
              }
              if (!dataLines.length) continue;
              let payload;
              try {
                payload = JSON.parse(dataLines.join("\n"));
              } catch {
                continue;
              }
              if (!activeTurn || disposed) continue;
              if (evtName === "status") {
                activeTurn.phase = payload.phase || "thinking";
                activeTurn.label = payload.label || "Thinking…";
                renderTurns(committedMessages);
              } else if (evtName === "tools") {
                activeTurn.tools = Array.isArray(payload.tools) ? payload.tools : [];
                const anyActive = activeTurn.tools.some((t) => t.status === "running" || t.status === "pending");
                if (anyActive) {
                  activeTurn.phase = "tools";
                  activeTurn.label = "Running tools…";
                }
                renderTurns(committedMessages);
              } else if (evtName === "delta") {
                activeTurn.phase = "streaming";
                activeTurn.label = "Streaming…";
                activeTurn.streamText = String(payload.fullText ?? `${activeTurn.streamText}${payload.delta ?? ""}`);
                renderTurns(committedMessages);
              } else if (evtName === "done") {
                finalReply = String(payload.reply ?? "");
              } else if (evtName === "error") {
                throw new Error(payload.message || "Voice turn failed");
              }
            }
          }
        }

        activeTurn = null;
        if (finalReply) speakText(finalReply);
        lastSig = "";
        await refreshVoiceThreadState();
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
      } catch (err) {
        activeTurn = null;
        renderTurns(committedMessages);
        showErr(err.message);
      } finally {
        sendBtn.disabled = false;
      }
    }

    async function connectGeminiLiveIfAvailable() {
      if (!liveGeminiAvailable || ws || disposed) return;
      try {
        const mod = await import(apiUrl("/api/voice/audio-worklets.js"));
        liveAudioPipeline = mod.createVoiceAudioPipeline({
          onRms(rms) {
            meterFill.style.width = `${Math.min(100, Math.round(rms * 360))}%`;
          },
          onPcm16(pcm) {
            if (ws?.readyState === WebSocket.OPEN) ws.send(pcm);
          },
        });
        const wsUrlObj = new URL(apiUrl("/api/voice-live"));
        wsUrlObj.protocol = wsUrlObj.protocol === "https:" ? "wss:" : "ws:";
        const socket = new WebSocket(wsUrlObj.href);
        socket.binaryType = "arraybuffer";
        ws = socket;
        socket.onmessage = async (ev) => {
          if (disposed || ws !== socket) return;
          if (typeof ev.data !== "string") {
            await liveAudioPipeline?.playPcm24(ev.data).catch(() => {});
            return;
          }
          const msg = JSON.parse(ev.data);
          if (msg.type === "ready") {
            modelTag.textContent = `gemini-3.8-live · ${msg.voice || "Kore"}`;
          } else if (msg.type === "talker_output" && msg.final) {
            lastSig = "";
            void refreshVoiceThreadState();
          } else if (msg.type === "subtask_alert") {
            inlineAlerts.push({
              kind: "alert",
              title: msg.title,
              summary: msg.summary,
              conversationId: msg.conversationId,
            });
            lastSig = "";
            void refreshVoiceThreadState();
          } else if (msg.type === "interrupt") {
            liveAudioPipeline?.flushPlayback();
          }
        };
      } catch {
        liveGeminiAvailable = false;
      }
    }

    function stopAudioMeter() {
      if (meterRaf) {
        cancelAnimationFrame(meterRaf);
        meterRaf = null;
      }
      meter.hidden = true;
      meterFill.style.width = "0%";
      if (meterCtx) {
        void meterCtx.close().catch(() => {});
        meterCtx = null;
      }
    }

    function stopRecordedStream() {
      stopAudioMeter();
      if (activeStream) {
        for (const tr of activeStream.getTracks()) tr.stop();
        activeStream = null;
      }
      activeRecorder = null;
    }

    function stopGeminiMic() {
      voiceLive = false;
      liveAudioPipeline?.stopMic();
      stopAudioMeter();
      micBtn.className = "umw-vc-mic";
      micBtn.textContent = "🎙";
      window.dispatchEvent(new CustomEvent("shell:voice-status", { detail: { live: false } }));
    }

    async function toggleMic() {
      showErr("");
      if (liveGeminiAvailable && liveAudioPipeline) {
        if (voiceLive) {
          stopGeminiMic();
          return;
        }
        voiceLive = true;
        meter.hidden = false;
        micBtn.className = "umw-vc-mic active";
        micBtn.textContent = "⏹";
        window.dispatchEvent(new CustomEvent("shell:voice-status", { detail: { live: true } }));
        try {
          await liveAudioPipeline.startMic();
        } catch (err) {
          stopGeminiMic();
          showErr(err.message || "Microphone access failed");
        }
        return;
      }

      if (activeRecorder && activeRecorder.state === "recording") {
        activeRecorder.stop();
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        showErr("Microphone access requires HTTPS or localhost.");
        return;
      }

      try {
        activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) {
          meter.hidden = false;
          meterCtx = new Ctx();
          const src = meterCtx.createMediaStreamSource(activeStream);
          const analyser = meterCtx.createAnalyser();
          analyser.fftSize = 256;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!activeRecorder || disposed) return;
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            meterFill.style.width = `${Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 260))}%`;
            meterRaf = requestAnimationFrame(tick);
          };
          meterRaf = requestAnimationFrame(tick);
        }

        const chunks = [];
        const recorder = new MediaRecorder(activeStream);
        activeRecorder = recorder;
        micBtn.className = "umw-vc-mic active";
        micBtn.textContent = "⏹";
        window.dispatchEvent(new CustomEvent("shell:voice-status", { detail: { live: true } }));

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          stopRecordedStream();
          window.dispatchEvent(new CustomEvent("shell:voice-status", { detail: { live: false } }));
          micBtn.disabled = true;
          micBtn.className = "umw-vc-mic busy";
          micBtn.textContent = "…";
          try {
            const rawBlob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
            const audioBase64 = await blobTo16kMonoWavBase64(rawBlob);
            const res = await fetch(apiUrl("/api/audio/transcribe"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ audioBase64, format: "wav" }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.message || json.error || `STT HTTP ${res.status}`);
            const spoken = String(json.text ?? "").trim();
            if (spoken) {
              await sendVoiceTurn(spoken);
            } else {
              showErr("No speech detected.");
            }
          } catch (err) {
            showErr(`Speech-to-Text: ${err.message}`);
          } finally {
            micBtn.disabled = false;
            micBtn.className = "umw-vc-mic";
            micBtn.textContent = "🎙";
          }
        };
        recorder.start();
      } catch (err) {
        stopRecordedStream();
        micBtn.className = "umw-vc-mic";
        micBtn.textContent = "🎙";
        showErr(err.message || "Microphone permission denied.");
      }
    }

    async function refreshVoiceThreadState() {
      if (disposed) return;
      try {
        const metaRes = await fetch(apiUrl("/api/voice/thread"));
        const meta = await metaRes.json();
        voiceConversationId = meta.conversationId;
        liveGeminiAvailable = Boolean(meta.liveGeminiAvailable);
        threadTag.textContent = `#${voiceConversationId}`;
        if (!ws) {
          modelTag.textContent = liveGeminiAvailable
            ? "gemini-3.8-live"
            : meta.model || "DurableAgent";
        }
        if (liveGeminiAvailable) void connectGeminiLiveIfAvailable();

        const [stRes, subRes] = await Promise.all([
          fetch(apiUrl(`/api/state?conversationId=${encodeURIComponent(voiceConversationId)}`)),
          fetch(apiUrl("/api/subtasks")),
        ]);
        const [st, subData] = await Promise.all([stRes.json(), subRes.json()]);
        committedMessages = Array.isArray(st.messages) ? st.messages : [];
        const runningCount = (subData.subtasks ?? []).filter((s) => s.status === "running").length;
        runningSubsBtn.hidden = runningCount === 0;
        runningSubsBtn.textContent = `${runningCount} running`;

        const sig = JSON.stringify({
          id: voiceConversationId,
          m: committedMessages.map((x) => [x.role, x.text]),
          a: inlineAlerts.length,
        });
        if (sig !== lastSig) {
          lastSig = sig;
          renderTurns(committedMessages);
        }
      } catch {
        // Ignore transient poll errors
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await refreshVoiceThreadState();
        schedule();
      }, 1200);
    }

    micBtn.onclick = () => void toggleMic();

    ttsBtn.onclick = () => {
      ttsEnabled = !ttsEnabled;
      ttsBtn.setAttribute("aria-pressed", String(ttsEnabled));
      ttsBtn.textContent = ttsEnabled ? "🔊" : "🔇";
      if (!ttsEnabled) {
        try {
          window.speechSynthesis?.cancel();
        } catch {}
        stopSpeakBtn.hidden = true;
      }
    };

    stopSpeakBtn.onclick = () => {
      try {
        window.speechSynthesis?.cancel();
      } catch {}
      stopSpeakBtn.hidden = true;
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "barge_in" }));
      }
      liveAudioPipeline?.flushPlayback();
    };

    runningSubsBtn.onclick = () => {
      getWb()?.openRightTab("custom:subtasks");
    };

    newVoiceBtn.onclick = async () => {
      newVoiceBtn.disabled = true;
      try {
        await fetch(apiUrl("/api/voice/new"), { method: "POST", body: "{}" });
        inlineAlerts.length = 0;
        committedMessages = [];
        activeTurn = null;
        lastSig = "";
        await refreshVoiceThreadState();
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
      } finally {
        newVoiceBtn.disabled = false;
      }
    };

    form.onsubmit = (e) => {
      e.preventDefault();
      if (activeRecorder && activeRecorder.state === "recording") {
        activeRecorder.stop();
        return;
      }
      const txt = input.value.trim();
      if (!txt) return;
      input.value = "";
      void sendVoiceTurn(txt);
    };

    const onSubtaskDone = (e) => {
      const n = e?.detail;
      if (!n) return;
      inlineAlerts.push({
        kind: "alert",
        title: n.title,
        summary: n.summary,
        conversationId: n.conversationId,
      });
      lastSig = "";
      void refreshVoiceThreadState();
      if (ttsEnabled) {
        speakText(`Heads up: ${n.title}.`);
      }
    };

    window.addEventListener("shell:subtask-done", onSubtaskDone);

    let disposeAction = null;
    const attachTopbarAction = () => {
      if (disposed || disposeAction) return;
      const wb = getWb();
      if (!wb || typeof wb.registerAction !== "function") return;
      disposeAction = wb.registerAction({
        id: "voice-mode",
        label: "Voice",
        side: "right",
        tooltip: "Focus Voice Conversation panel",
        onClick: () => {
          wb.activate("center", "custom:voice-conversation");
        },
      });
    };
    attachTopbarAction();
    window.addEventListener("shell:workbench-state", attachTopbarAction);

    void refreshVoiceThreadState().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      stopRecordedStream();
      stopGeminiMic();
      liveAudioPipeline?.close();
      if (ws) try { ws.close(); } catch {}
      try {
        window.speechSynthesis?.cancel();
      } catch {}
      window.removeEventListener("shell:workbench-state", attachTopbarAction);
      window.removeEventListener("shell:subtask-done", onSubtaskDone);
      disposeAction?.();
      card.remove();
      style.remove();
    };
  },
};
