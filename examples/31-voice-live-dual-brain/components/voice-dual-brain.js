/**
 * Umwelten Shell custom component: `voice-dual-brain` (Lab 31)
 *
 * Two-lane Substrate inspector for Prototype 3:
 *  - Fast Talker (`gemini-3.8-live` S2S audio + fillers + sessionResumption)
 *  - Durable Thinker (`DurableAgent` NON_BLOCKING delegated tasks + tools)
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-db { display: flex; flex-direction: column; gap: 10px; }
.umw-db-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-db-title { display: flex; align-items: center; gap: 8px; }
.umw-db-title h2 { margin: 0; }
.umw-db-controls { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.umw-db-select {
  height: 28px; padding: 0 8px; font-size: 12px; font-family: var(--font-sans);
  border: 1px solid var(--border-strong); border-radius: var(--r-sm);
  background: var(--surface); color: var(--ink); max-width: 190px;
}
.umw-db-meter { height: 6px; border-radius: 999px; background: var(--bg-subtle); overflow: hidden; border: 1px solid var(--border); }
.umw-db-meter-fill { height: 100%; width: 0%; background: var(--accent, #2563eb); transition: width 60ms linear; }
.umw-db-live {
  padding: 6px 10px; border: 1px dashed var(--border); border-radius: var(--r-md);
  font-size: 12px; color: var(--ink-2); background: var(--surface); min-height: 28px;
}
.umw-db-lanes { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; }
.umw-db-lane { border: 1px solid var(--border); border-radius: var(--r-md); padding: 8px; background: var(--bg-subtle); display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 4px; }
.umw-db-lane h3 { margin: 0; font-size: 12px; color: var(--ink-2); text-transform: uppercase; letter-spacing: 0.04em; }
.umw-db-lane pre { margin: 0; font-size: 12px; flex: 1; min-height: 0; max-height: none; overflow-y: auto; white-space: pre-wrap; word-break: break-word; }
.umw-db-form { display: flex; gap: 6px; }
.umw-db-form .input { flex: 1; }
.umw-db-meta { font-size: 12px; color: var(--ink-3); }
`;

const CAPTURE_WORKLET_JS = `
class DualPcm16Capture extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = []; }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input) return true;
    let sumSq = 0;
    for (let i = 0; i < input.length; i++) {
      sumSq += input[i] * input[i];
      this.acc.push(input[i]);
    }
    const rms = Math.sqrt(sumSq / input.length);
    const outCount = Math.floor(this.acc.length / this.ratio);
    if (outCount >= 320) {
      const pcm = new Int16Array(outCount);
      for (let i = 0; i < outCount; i++) {
        const src = Math.min(this.acc.length - 1, Math.floor(i * this.ratio));
        const s = Math.max(-1, Math.min(1, this.acc[src]));
        pcm[i] = s < 0 ? s * 32768 : s * 32767;
      }
      this.acc.splice(0, Math.floor(outCount * this.ratio));
      this.port.postMessage({ pcm: pcm.buffer, rms }, [pcm.buffer]);
    } else {
      this.port.postMessage({ rms });
    }
    return true;
  }
}
registerProcessor("dual-pcm16-capture", DualPcm16Capture);
`;

const PLAYBACK_WORKLET_JS = `
class DualPcm24Playback extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.ratio = 24000 / sampleRate;
    this.port.onmessage = (e) => {
      if (e.data?.type === "flush") { this.queue = []; this.offset = 0; }
      else if (e.data?.type === "pcm" && e.data.buffer) this.queue.push(new Int16Array(e.data.buffer));
    };
  }
  process(_inputs, outputs) {
    const out = outputs[0]?.[0];
    if (!out) return true;
    for (let i = 0; i < out.length; i++) {
      if (this.queue.length === 0) { out[i] = 0; continue; }
      const cur = this.queue[0];
      const idx = Math.floor(this.offset);
      out[i] = idx < cur.length ? cur[idx] / 32768 : 0;
      this.offset += this.ratio;
      while (this.queue.length > 0 && Math.floor(this.offset) >= this.queue[0].length) {
        this.offset -= this.queue[0].length;
        this.queue.shift();
      }
    }
    return true;
  }
}
registerProcessor("dual-pcm24-playback", DualPcm24Playback);
`;

export default {
  name: "voice-dual-brain",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const wsHttp = new URL("../api/voice-live", base);
    wsHttp.protocol = wsHttp.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = wsHttp.href;

    ctx.declare({
      inject: [workbenchKey],
      apply(_subCtx, subView) {
        const activate = () => {
          if (disposed) return;
          const wb = subView.get(workbenchKey);
          if (wb.getState().panels.some((p) => p.id === "voice-dual-brain")) {
            wb.openRightTab("voice-dual-brain");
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
    card.className = "shell-card umw-db";
    card.dataset.component = "voice-dual-brain";
    card.dataset.zone = "right";
    card.dataset.fill = "true";
    card.dataset.title = "Voice: Dual-Brain";

    const head = document.createElement("div");
    head.className = "umw-db-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "umw-db-title";
    const dot = document.createElement("span");
    dot.className = "live-dot off";
    const heading = document.createElement("h2");
    heading.textContent = "Voice: Dual-Brain Live";
    const stateTag = document.createElement("span");
    stateTag.className = "tag";
    stateTag.textContent = "connecting";
    titleWrap.append(dot, heading, stateTag);

    const bargeBtn = document.createElement("button");
    bargeBtn.type = "button";
    bargeBtn.className = "btn danger sm";
    bargeBtn.textContent = "Barge-In (Abort Both)";
    head.append(titleWrap, bargeBtn);

    const meta = document.createElement("div");
    meta.className = "umw-db-meta mono";
    meta.textContent = "sessionResumption handle: (pending)";

    const controls = document.createElement("div");
    controls.className = "umw-db-controls";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "btn primary sm";
    micBtn.textContent = "Start Mic";
    const chatBtn = document.createElement("button");
    chatBtn.type = "button";
    chatBtn.className = "btn secondary sm";
    chatBtn.textContent = "Chitchat (Talker)";
    const delegateBtn = document.createElement("button");
    delegateBtn.type = "button";
    delegateBtn.className = "btn secondary sm";
    delegateBtn.textContent = "Delegate Task (Both)";
    const goAwayBtn = document.createElement("button");
    goAwayBtn.type = "button";
    goAwayBtn.className = "btn ghost sm";
    goAwayBtn.textContent = "Simulate GoAway";
    const voiceSelect = document.createElement("select");
    voiceSelect.className = "umw-db-select";
    voiceSelect.setAttribute("aria-label", "Speaking voice");
    voiceSelect.title = "Select Gemini Live speaking voice";
    controls.append(micBtn, chatBtn, delegateBtn, voiceSelect, goAwayBtn);

    const meter = document.createElement("div");
    meter.className = "umw-db-meter";
    const meterFill = document.createElement("div");
    meterFill.className = "umw-db-meter-fill";
    meter.append(meterFill);

    const liveStrip = document.createElement("div");
    liveStrip.className = "umw-db-live mono";
    liveStrip.textContent = "Mic idle — click Start Mic or type below.";

    const form = document.createElement("form");
    form.className = "umw-db-form";
    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.placeholder = "Talk to Gemini 3.8 Live (NON_BLOCKING delegation triggers on 'check'/'run')…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn secondary sm";
    sendBtn.textContent = "Send";
    form.append(input, sendBtn);

    const lanes = document.createElement("div");
    lanes.className = "umw-db-lanes";

    const talkerLane = document.createElement("div");
    talkerLane.className = "umw-db-lane";
    const talkerH = document.createElement("h3");
    talkerH.textContent = "Fast Talker (gemini-3.8-live)";
    const talkerLog = document.createElement("pre");
    talkerLog.className = "mono";
    talkerLane.append(talkerH, talkerLog);

    const thinkerLane = document.createElement("div");
    thinkerLane.className = "umw-db-lane";
    const thinkerH = document.createElement("h3");
    thinkerH.textContent = "Durable Thinker (DurableAgent)";
    const thinkerLog = document.createElement("pre");
    thinkerLog.className = "mono";
    thinkerLane.append(thinkerH, thinkerLog);

    lanes.append(talkerLane, thinkerLane);
    card.append(head, meta, controls, meter, liveStrip, form, lanes);
    region.append(card);

    let disposed = false;
    let ws = null;
    let audioCtx = null;
    let micStream = null;
    let micSource = null;
    let captureNode = null;
    let silentGain = null;
    let playbackNode = null;
    let txFrames = 0;

    function pushLog(el, line) {
      const lines = (el.textContent ? el.textContent.split("\n") : []).slice(-40);
      lines.push(`[${new Date().toLocaleTimeString()}] ${line}`);
      el.textContent = lines.join("\n");
      el.scrollTop = el.scrollHeight;
    }

    async function ensureAudio() {
      if (!audioCtx) {
        audioCtx = new AudioContext();
        const capUrl = URL.createObjectURL(new Blob([CAPTURE_WORKLET_JS], { type: "application/javascript" }));
        const playUrl = URL.createObjectURL(new Blob([PLAYBACK_WORKLET_JS], { type: "application/javascript" }));
        await audioCtx.audioWorklet.addModule(capUrl);
        await audioCtx.audioWorklet.addModule(playUrl);
        URL.revokeObjectURL(capUrl);
        URL.revokeObjectURL(playUrl);
        playbackNode = new AudioWorkletNode(audioCtx, "dual-pcm24-playback");
        playbackNode.connect(audioCtx.destination);
      }
      if (audioCtx.state === "suspended") await audioCtx.resume();
    }

    async function toggleMic() {
      if (micStream) {
        micStream.getTracks().forEach((t) => t.stop());
        micStream = null;
        micSource?.disconnect();
        micSource = null;
        captureNode?.disconnect();
        captureNode = null;
        silentGain?.disconnect();
        silentGain = null;
        micBtn.textContent = "Start Mic";
        meterFill.style.width = "0%";
        liveStrip.textContent = "Mic idle — click Start Mic or type below.";
        pushLog(talkerLog, `Mic stopped (TX: ${txFrames} frames)`);
        return;
      }
      await ensureAudio();
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      txFrames = 0;
      micSource = audioCtx.createMediaStreamSource(micStream);
      captureNode = new AudioWorkletNode(audioCtx, "dual-pcm16-capture");
      silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      captureNode.port.onmessage = (e) => {
        const data = e.data;
        if (typeof data?.rms === "number") {
          const pct = Math.min(100, Math.round(data.rms * 360));
          meterFill.style.width = `${pct}%`;
        }
        if (data?.pcm && ws?.readyState === WebSocket.OPEN) {
          ws.send(data.pcm);
          txFrames += 1;
          if (txFrames === 1) {
            liveStrip.textContent = "Listening — streaming 16kHz PCM16 to Gemini Live…";
            pushLog(talkerLog, "Streaming 16kHz PCM16 audio frames to Talker…");
          }
        }
      };
      micSource.connect(captureNode);
      captureNode.connect(silentGain);
      silentGain.connect(audioCtx.destination);
      micBtn.textContent = "Stop Mic";
      pushLog(talkerLog, "Mic started (16kHz PCM16)");
    }

    function connect() {
      if (disposed) return;
      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      ws = socket;

      socket.onmessage = async (ev) => {
        if (disposed || ws !== socket) return;
        if (typeof ev.data !== "string") {
          await ensureAudio().catch(() => {});
          playbackNode?.port.postMessage({ type: "pcm", buffer: ev.data }, [ev.data]);
          return;
        }
        const msg = JSON.parse(ev.data);
        if (msg.type === "ready") {
          dot.className = "live-dot";
          stateTag.className = "tag live";
          stateTag.textContent = `${msg.mode} ready · ${msg.voice || "Kore"}`;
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
          if (msg.voice) voiceSelect.value = msg.voice;
          pushLog(
            talkerLog,
            `Connected (${msg.mode}, ${msg.persisted ? "SQLite" : "ephemeral"}, voice=${msg.voice || "Kore"}${msg.resumedFrom ? `, resumed=${msg.resumedFrom}` : ""})`,
          );
        } else if (msg.type === "memory_hydrated") {
          pushLog(
            talkerLog,
            `[memory] Hydrated ${msg.turns} prior turns from ${msg.persisted ? "SQLite" : "session"} ledger into Gemini Live`,
          );
        } else if (msg.type === "memory_synced") {
          pushLog(talkerLog, `[sync -> live] Chat ${msg.role}: ${msg.text}`);
        } else if (msg.type === "voice_changed") {
          voiceSelect.value = msg.voice;
          pushLog(talkerLog, `[voice] Switched to ${msg.voice} (${msg.style}) via ${msg.source}`);
        } else if (msg.type === "resumption_handle") {
          meta.textContent = `sessionResumption handle: ${msg.handle}`;
        } else if (msg.type === "talker_input") {
          liveStrip.textContent = `Heard: ${msg.text}`;
          if (msg.final) pushLog(talkerLog, `User: ${msg.text}`);
        } else if (msg.type === "talker_output") {
          if (msg.isFiller) {
            liveStrip.textContent = `Talker: ${msg.text}`;
            pushLog(talkerLog, `[FILLER] Talker: ${msg.text}`);
          } else if (msg.final) {
            liveStrip.textContent = `Talker: ${msg.text}`;
            pushLog(talkerLog, `Talker: ${msg.text}`);
          } else {
            liveStrip.textContent = `Talker: ${msg.text}`;
          }
        } else if (msg.type === "turn_done") {
          liveStrip.textContent = micStream ? "Listening…" : "Idle — click Start Mic or type below.";
        } else if (msg.type === "non_blocking_call") {
          pushLog(talkerLog, `-> NON_BLOCKING ${msg.name}()`);
        } else if (msg.type === "goaway") {
          pushLog(talkerLog, `GoAway: ${msg.reason} -> reconnecting with saved handle`);
        } else if (msg.type === "thinker_state") {
          pushLog(thinkerLog, `State: ${msg.status}${msg.task ? ` (${msg.task})` : ""}`);
        } else if (msg.type === "thinker_tools") {
          pushLog(thinkerLog, `Tools: ${msg.tools.map((t) => `${t.name}=${t.status}`).join(", ")}`);
        } else if (msg.type === "thinker_done") {
          pushLog(thinkerLog, `Done (#${msg.answerEntryId}): ${msg.text}`);
        } else if (msg.type === "interrupt") {
          playbackNode?.port.postMessage({ type: "flush" });
          pushLog(talkerLog, `INTERRUPT (${msg.source})`);
          pushLog(thinkerLog, `Aborted (${msg.source})`);
        } else if (msg.type === "error") {
          pushLog(talkerLog, `ERROR: ${msg.message}`);
        }
      };

      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        dot.className = "live-dot off";
        stateTag.className = "tag";
        stateTag.textContent = "disconnected";
      };
    }

    micBtn.onclick = () => void toggleMic().catch((e) => pushLog(talkerLog, e.message));
    chatBtn.onclick = () => ws?.send(JSON.stringify({ type: "utterance", text: "Hi there, quick chitchat!" }));
    delegateBtn.onclick = () => ws?.send(JSON.stringify({ type: "utterance", text: "Please run project check." }));
    voiceSelect.onchange = () => {
      if (!voiceSelect.value || ws?.readyState !== WebSocket.OPEN) return;
      playbackNode?.port.postMessage({ type: "flush" });
      ws.send(JSON.stringify({ type: "set_voice", voice: voiceSelect.value }));
    };

    goAwayBtn.onclick = () => ws?.send(JSON.stringify({ type: "simulate_goaway" }));
    bargeBtn.onclick = () => {
      playbackNode?.port.postMessage({ type: "flush" });
      ws?.send(JSON.stringify({ type: "barge_in" }));
    };

    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text || ws?.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: "utterance", text }));
      input.value = "";
    };

    connect();

    return () => {
      disposed = true;
      if (micStream) micStream.getTracks().forEach((t) => t.stop());
      if (audioCtx) void audioCtx.close().catch(() => {});
      if (ws) try { ws.close(); } catch {}
      style.remove();
      card.remove();
    };
  },
};
