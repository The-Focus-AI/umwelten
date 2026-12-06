/**
 * Umwelten Shell custom component: `voice-cascaded`
 *
 * Zero-dependency plain ESM Substrate panel using shared AudioWorklets (16kHz PCM16
 * capture + 24kHz PCM16 playback ring buffer) over `ws(s)://.../api/voice`.
 */

import { serviceKey } from "../substrate/index.js";
import { createVoiceAudioPipeline } from "../../api/voice/audio-worklets.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-vc { display: flex; flex-direction: column; gap: 10px; }
.umw-vc-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-vc-title { display: flex; align-items: center; gap: 8px; }
.umw-vc-title h2 { margin: 0; }
.umw-vc-controls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.umw-vc-select {
  height: 28px; padding: 0 8px; font-size: 12px; font-family: var(--font-sans);
  border: 1px solid var(--border-strong); border-radius: var(--r-sm);
  background: var(--surface); color: var(--ink); max-width: 190px;
}
.umw-vc-meter { height: 6px; border-radius: 999px; background: var(--bg-subtle); overflow: hidden; border: 1px solid var(--border); }
.umw-vc-meter-fill { height: 100%; width: 0%; background: var(--accent, #2563eb); transition: width 60ms linear; }
.umw-vc-live {
  padding: 6px 10px; border: 1px dashed var(--border); border-radius: var(--r-md);
  font-size: 12px; color: var(--ink-2); background: var(--surface); min-height: 28px;
}
.umw-vc-form { display: flex; gap: 6px; }
.umw-vc-form .input { flex: 1; }
.umw-vc-log {
  margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--bg-subtle); font-size: 12px; flex: 1; min-height: 120px; max-height: none; overflow-y: auto;
  white-space: pre-wrap; word-break: break-word;
}
.umw-vc-meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 12px; color: var(--ink-3); }
`;

export default {
  name: "voice-cascaded",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const wsHttp = new URL("../api/voice", base);
    wsHttp.protocol = wsHttp.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = wsHttp.href;

    // Default the right pane to this Voice panel (overriding Beats) once adopted.
    ctx.declare({
      inject: [workbenchKey],
      apply(_subCtx, subView) {
        const activate = () => {
          if (disposed) return;
          const wb = subView.get(workbenchKey);
          if (wb.getState().panels.some((p) => p.id === "voice-cascaded")) {
            wb.openRightTab("voice-cascaded");
          } else {
            setTimeout(activate, 25);
          }
        };
        queueMicrotask(activate);
      },
    });

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-vc";
    card.dataset.component = "voice-cascaded";
    card.dataset.zone = "right";
    card.dataset.fill = "true";
    card.dataset.title = "Voice: Cascaded";

    const head = document.createElement("div");
    head.className = "umw-vc-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "umw-vc-title";
    const dot = document.createElement("span");
    dot.className = "live-dot off";
    const heading = document.createElement("h2");
    heading.textContent = "Voice: Cascaded Stream";
    const stateTag = document.createElement("span");
    stateTag.className = "tag";
    stateTag.textContent = "connecting";
    titleWrap.append(dot, heading, stateTag);

    const bargeBtn = document.createElement("button");
    bargeBtn.type = "button";
    bargeBtn.className = "btn danger sm";
    bargeBtn.textContent = "Barge-In (Abort)";
    head.append(titleWrap, bargeBtn);

    const meta = document.createElement("div");
    meta.className = "umw-vc-meta";
    meta.textContent = "Pipeline: AudioWorklet -> STT -> LiveDoc -> Chunker -> TTS";

    const controls = document.createElement("div");
    controls.className = "umw-vc-controls";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "btn primary sm";
    micBtn.textContent = "Start Mic";
    const pttBtn = document.createElement("button");
    pttBtn.type = "button";
    pttBtn.className = "btn secondary sm";
    pttBtn.textContent = "Hold to Talk";
    const finishBtn = document.createElement("button");
    finishBtn.type = "button";
    finishBtn.className = "btn secondary sm";
    finishBtn.textContent = "Finish Turn";
    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = "btn ghost sm";
    muteBtn.textContent = "Audio On";
    const echoBtn = document.createElement("button");
    echoBtn.type = "button";
    echoBtn.className = "btn secondary sm";
    echoBtn.textContent = "Mode: Full-Duplex";
    echoBtn.title = "Full-Duplex lets you interrupt anytime by speaking (use headphones). Click for Half-Duplex Echo Gate on unmuted speakers.";
    const reconnectBtn = document.createElement("button");
    reconnectBtn.type = "button";
    reconnectBtn.className = "btn ghost sm";
    reconnectBtn.textContent = "Reconnect";
    const voiceSelect = document.createElement("select");
    voiceSelect.className = "umw-vc-select";
    voiceSelect.setAttribute("aria-label", "Speaking voice");
    voiceSelect.title = "Select TTS speaking voice";
    controls.append(micBtn, pttBtn, finishBtn, muteBtn, echoBtn, voiceSelect, reconnectBtn);

    const meter = document.createElement("div");
    meter.className = "umw-vc-meter";
    const meterFill = document.createElement("div");
    meterFill.className = "umw-vc-meter-fill";
    meter.append(meterFill);

    const interimBox = document.createElement("div");
    interimBox.className = "umw-vc-live mono";
    interimBox.textContent = "Mic idle — click Start Mic or type below.";

    const form = document.createElement("form");
    form.className = "umw-vc-form";
    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.placeholder = "Simulate spoken utterance (e.g. 'Show me a TypeScript code snippet')…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn secondary sm";
    sendBtn.textContent = "Speak";
    form.append(input, sendBtn);

    const log = document.createElement("pre");
    log.className = "umw-vc-log mono";

    card.append(head, meta, controls, meter, interimBox, form, log);
    region.append(card);

    let disposed = false;
    let ws = null;
    let muted = false;
    let echoGate = false;
    let isPlaying = false;
    let serverSpeaking = false;
    let spokenChars = 0;
    let txFrames = 0;
    let loudWhilePlaying = 0;
    let lastLocalBargeAt = 0;

    let lastSttName = "";
    let lastTtsName = "";
    let lastConvId = "";
    let lastVoiceName = "Kore";

    function refreshMeta() {
      meta.textContent = `STT: ${lastSttName || "?"} · TTS: ${lastTtsName || "?"} · Voice: ${lastVoiceName} · conv #${lastConvId || "?"}`;
    }

    function appendLog(line) {
      const lines = (log.textContent ? log.textContent.split("\n") : []).slice(-60);
      lines.push(`[${new Date().toLocaleTimeString()}] ${line}`);
      log.textContent = lines.join("\n");
      log.scrollTop = log.scrollHeight;
    }

    function setState(state, label) {
      stateTag.textContent = label || state;
      if (state === "listening" || state === "connected") {
        dot.className = "live-dot";
        stateTag.className = "tag live";
      } else if (state === "speaking" || state === "thinking") {
        dot.className = "live-dot warn";
        stateTag.className = "tag warn";
      } else if (state === "interrupted" || state === "error") {
        dot.className = "live-dot danger";
        stateTag.className = "tag danger";
      } else {
        dot.className = "live-dot off";
        stateTag.className = "tag";
      }
    }

    const audio = createVoiceAudioPipeline({
      onPlayingChange(nextPlaying) {
        if (nextPlaying !== isPlaying) {
          isPlaying = nextPlaying;
          if (ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "playback_state", active: isPlaying }));
          }
        }
        if (!isPlaying && !serverSpeaking && audio.isMicActive()) {
          interimBox.textContent = `Streaming mic audio (TX: ${txFrames} frames @ 16kHz)…`;
        }
      },
      onRms(rms) {
        const gated = echoGate && (isPlaying || serverSpeaking);
        meterFill.style.width = `${gated ? 0 : Math.min(100, Math.round(rms * 350))}%`;
        if (gated) return;
        // Full-duplex instant barge-in: if user speaks over active playback, flush speaker locally right away.
        if (!echoGate && isPlaying && rms > 0.035) {
          loudWhilePlaying += 1;
          if (loudWhilePlaying >= 3 && Date.now() - lastLocalBargeAt > 600) {
            lastLocalBargeAt = Date.now();
            loudWhilePlaying = 0;
            isPlaying = false;
            serverSpeaking = false;
            audio.flushPlayback();
            if (ws?.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: "playback_state", active: false }));
              ws.send(JSON.stringify({ type: "barge_in", spokenChars }));
            }
            appendLog("[duplex] Local speech detected over playback -> flushed speaker");
          }
        } else {
          loudWhilePlaying = 0;
        }
      },
      onPcm16(pcm) {
        const gated = echoGate && (isPlaying || serverSpeaking);
        if (gated) return;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(pcm);
          txFrames += 1;
          if (txFrames === 1 || txFrames % 25 === 0) {
            interimBox.textContent = `Streaming mic audio (TX: ${txFrames} frames @ 16kHz)…`;
          }
        }
      },
    });

    async function toggleMic() {
      if (audio.isMicActive()) {
        audio.stopMic();
        micBtn.textContent = "Start Mic";
        meterFill.style.width = "0%";
        interimBox.textContent = `Mic stopped (sent ${txFrames} PCM frames).`;
        return;
      }
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        appendLog("WebSocket not connected — click Reconnect before starting mic.");
      }
      txFrames = 0;
      await audio.startMic();
      micBtn.textContent = "Stop Mic";
      interimBox.textContent = "Mic active — speak naturally (or click Finish Turn).";
      appendLog("Mic capture started (16kHz PCM16 AudioWorklet)");
    }

    function connect() {
      if (disposed) return;
      if (ws) {
        try { ws.close(); } catch {}
      }
      setState("connecting", "connecting");
      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      ws = socket;

      socket.onmessage = async (ev) => {
        if (disposed || ws !== socket) return;
        if (typeof ev.data !== "string") {
          if (!muted) {
            await audio.playPcm24(ev.data).catch(() => {});
          }
          return;
        }
        const msg = JSON.parse(ev.data);
        if (msg.type === "ready") {
          lastSttName = msg.stt;
          lastTtsName = msg.tts;
          lastConvId = msg.conversationId;
          if (Array.isArray(msg.voices)) {
            voiceSelect.replaceChildren(
              ...msg.voices.map((v) => {
                const opt = document.createElement("option");
                opt.value = v.name;
                opt.textContent = `${v.name} — ${v.style}`;
                return opt;
              }),
            );
          }
          if (msg.voice) {
            lastVoiceName = msg.voice;
            voiceSelect.value = msg.voice;
          }
          refreshMeta();
          setState("listening", "listening");
          appendLog(`Connected (${msg.stt} / ${msg.tts}, voice=${lastVoiceName})`);
        } else if (msg.type === "voice_changed") {
          lastVoiceName = msg.voice;
          voiceSelect.value = msg.voice;
          refreshMeta();
          appendLog(`[voice] Switched to ${msg.voice} (${msg.style}) via ${msg.source}`);
        } else if (msg.type === "state") {
          serverSpeaking = msg.state === "speaking";
          setState(msg.state, msg.state);
          if (serverSpeaking && echoGate && audio.isMicActive()) {
            interimBox.textContent = "Echo-gated while agent speaks (turn Echo Gate Off for headphones barge-in)";
          }
        } else if (msg.type === "stage") {
          appendLog(`[${msg.stage}] ${msg.detail}`);
        } else if (msg.type === "tts_clause") {
          spokenChars += String(msg.text ?? "").length;
          appendLog(`[tts -> ${msg.contextId}] "${msg.text}" (${msg.bytes}B)`);
        } else if (msg.type === "interrupt") {
          serverSpeaking = false;
          audio.flushPlayback();
          setState("interrupted", `interrupted (${msg.bargeIns})`);
          appendLog(`INTERRUPT: ${msg.reason} (total barge-ins: ${msg.bargeIns})`);
        } else if (msg.type === "turn_done") {
          serverSpeaking = false;
        } else if (msg.type === "transcript") {
          if (msg.final) {
            interimBox.textContent = `${msg.role === "user" ? "Heard" : "Spoke"}: ${msg.text}`;
            appendLog(`${msg.role}: ${msg.text}`);
          } else {
            interimBox.textContent = `${msg.role === "user" ? "Hearing" : "Streaming"}: ${msg.text}`;
          }
        } else if (msg.type === "error") {
          appendLog(`ERROR: ${msg.message}`);
        }
      };

      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        setState("off", "disconnected");
      };
    }

    micBtn.onclick = () => {
      void toggleMic().catch((err) => appendLog(`Mic error: ${err.message}`));
    };

    pttBtn.onpointerdown = () => {
      if (!audio.isMicActive()) void toggleMic().catch((err) => appendLog(`Mic error: ${err.message}`));
    };
    const sendEndTurn = () => {
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "ptt_end" }));
        appendLog("[client] Sent Finish Turn (audioStreamEnd / ForceEndTurn)");
      }
    };
    pttBtn.onpointerup = sendEndTurn;
    pttBtn.onpointercancel = sendEndTurn;
    finishBtn.onclick = sendEndTurn;

    muteBtn.onclick = () => {
      muted = !muted;
      muteBtn.textContent = muted ? "Muted" : "Audio On";
      if (muted) audio.flushPlayback();
    };

    echoBtn.onclick = () => {
      echoGate = !echoGate;
      echoBtn.textContent = echoGate ? "Mode: Half-Duplex (Echo Gate)" : "Mode: Full-Duplex";
      echoBtn.className = echoGate ? "btn ghost sm" : "btn secondary sm";
      appendLog(
        echoGate
          ? "Switched to Half-Duplex Echo Gate (speaker-safe; mic paused while agent speaks)"
          : "Switched to Full-Duplex (speak anytime to interrupt; headphones recommended)",
      );
    };

    bargeBtn.onclick = () => {
      audio.flushPlayback();
      if (ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "barge_in", spokenChars }));
      }
    };

    voiceSelect.onchange = () => {
      if (!voiceSelect.value || ws?.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "set_voice", voice: voiceSelect.value }));
    };

    reconnectBtn.onclick = () => connect();

    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
      spokenChars = 0;
      ws.send(JSON.stringify({ type: "utterance", text }));
      input.value = "";
    };

    connect();

    return () => {
      disposed = true;
      audio.close();
      if (ws) try { ws.close(); } catch {}
      style.remove();
      card.remove();
    };
  },
};
