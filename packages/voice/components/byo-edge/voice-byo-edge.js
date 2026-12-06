/**
 * Umwelten Shell custom component: `voice-byo-edge`
 *
 * Interactive simulator + config inspector for Managed Bidirectional Voice Edges
 * (ElevenLabs Agents Custom LLM, Deepgram Voice Agent API, Vapi) calling
 * `POST /api/v1/chat/completions` with tool-safe disconnect-triggered barge-in.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-byo { display: flex; flex-direction: column; gap: 10px; }
.umw-byo-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-byo-title { display: flex; align-items: center; gap: 8px; }
.umw-byo-title h2 { margin: 0; }
.umw-byo-controls { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.umw-byo-form { display: flex; gap: 6px; }
.umw-byo-form .input { flex: 1; }
.umw-byo-tabs { display: inline-flex; border: 1px solid var(--border); border-radius: var(--r-md); overflow: hidden; }
.umw-byo-tabs button {
  border: 0; background: var(--surface); color: var(--ink-3);
  padding: 4px 10px; font-size: 12px; cursor: pointer;
}
.umw-byo-tabs button + button { border-left: 1px solid var(--border); }
.umw-byo-tabs button[aria-selected="true"] { background: var(--bg-subtle); color: var(--ink); font-weight: 600; }
.umw-byo-pre {
  margin: 0; padding: 8px 10px; border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--bg-subtle); font-size: 12px; max-height: 190px; overflow-y: auto;
  white-space: pre-wrap; word-break: break-word;
}
.umw-byo-log { flex: 1; min-height: 100px; max-height: none; }
`;

export default {
  name: "voice-byo-edge",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    ctx.declare({
      inject: [workbenchKey],
      apply(_subCtx, subView) {
        const activate = () => {
          if (disposed) return;
          const wb = subView.get(workbenchKey);
          if (wb.getState().panels.some((p) => p.id === "voice-byo-edge")) {
            wb.openRightTab("voice-byo-edge");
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
    card.className = "shell-card umw-byo";
    card.dataset.component = "voice-byo-edge";
    card.dataset.zone = "right";
    card.dataset.fill = "true";
    card.dataset.title = "Voice: BYO Edge";

    const head = document.createElement("div");
    head.className = "umw-byo-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "umw-byo-title";
    const dot = document.createElement("span");
    dot.className = "live-dot";
    const heading = document.createElement("h2");
    heading.textContent = "Voice: BYO-LLM Edge";
    const tag = document.createElement("span");
    tag.className = "tag live";
    tag.textContent = "SSE ready";
    titleWrap.append(dot, heading, tag);

    const dropBtn = document.createElement("button");
    dropBtn.type = "button";
    dropBtn.className = "btn danger sm";
    dropBtn.textContent = "Drop HTTP (Barge-In)";
    dropBtn.disabled = true;
    head.append(titleWrap, dropBtn);

    const controls = document.createElement("div");
    controls.className = "umw-byo-controls";
    const toolBtn = document.createElement("button");
    toolBtn.type = "button";
    toolBtn.className = "btn secondary sm";
    toolBtn.textContent = "Test Tool Call";
    const slowBtn = document.createElement("button");
    slowBtn.type = "button";
    slowBtn.className = "btn secondary sm";
    slowBtn.textContent = "Test Slow + Drop";
    const speechBtn = document.createElement("button");
    speechBtn.type = "button";
    speechBtn.className = "btn ghost sm";
    speechBtn.textContent = "Speak Reply: Off";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "btn ghost sm";
    micBtn.textContent = "Browser Mic";
    controls.append(toolBtn, slowBtn, speechBtn, micBtn);

    const form = document.createElement("form");
    form.className = "umw-byo-form";
    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.placeholder = "Simulate edge transcript -> POST /api/v1/chat/completions…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn primary sm";
    sendBtn.textContent = "Stream SSE";
    form.append(input, sendBtn);

    const tabs = document.createElement("div");
    tabs.className = "umw-byo-tabs";
    const tabMap = { elevenlabs: "ElevenLabs Agents", deepgram: "Deepgram Agent API", vapi: "Vapi" };
    let activeTab = "elevenlabs";
    let configsData = {};
    const tabButtons = {};
    for (const [key, label] of Object.entries(tabMap)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = label;
      btn.setAttribute("aria-selected", key === activeTab ? "true" : "false");
      btn.onclick = () => {
        activeTab = key;
        for (const [k, b] of Object.entries(tabButtons)) {
          b.setAttribute("aria-selected", k === activeTab ? "true" : "false");
        }
        renderConfig();
      };
      tabButtons[key] = btn;
      tabs.append(btn);
    }

    const cfgPre = document.createElement("pre");
    cfgPre.className = "umw-byo-pre mono";
    const logPre = document.createElement("pre");
    logPre.className = "umw-byo-pre umw-byo-log mono";

    card.append(head, controls, form, tabs, cfgPre, logPre);
    region.append(card);

    let disposed = false;
    let activeAbort = null;
    let speakReply = false;
    let eventSource = null;

    function appendLog(line) {
      const lines = (logPre.textContent ? logPre.textContent.split("\n") : []).slice(-50);
      lines.push(`[${new Date().toLocaleTimeString()}] ${line}`);
      logPre.textContent = lines.join("\n");
      logPre.scrollTop = logPre.scrollHeight;
    }

    function renderConfig() {
      const payload = configsData[activeTab];
      cfgPre.textContent = payload ? JSON.stringify(payload, null, 2) : "Loading edge configs…";
    }

    async function loadConfigs() {
      try {
        const res = await fetch(apiUrl("api/voice-edge/configs"));
        if (!res.ok) return;
        const data = await res.json();
        configsData = data.configs || {};
        renderConfig();
      } catch {}
    }

    async function runCompletion(prompt) {
      if (activeAbort) activeAbort.abort();
      const ac = new AbortController();
      activeAbort = ac;
      dropBtn.disabled = false;
      tag.textContent = "streaming";
      tag.className = "tag warn";

      let full = "";
      try {
        const res = await fetch(apiUrl("api/v1/chat/completions"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            stream: true,
            messages: [{ role: "user", content: prompt }],
          }),
          signal: ac.signal,
        });
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const raw = line.slice(6).trim();
            if (raw === "[DONE]") continue;
            try {
              const parsed = JSON.parse(raw);
              const piece = parsed.choices?.[0]?.delta?.content;
              if (piece) full += piece;
            } catch {}
          }
        }
        tag.textContent = "SSE ready";
        tag.className = "tag live";
        appendLog(`Assistant: ${full}`);
        if (speakReply && typeof window.speechSynthesis === "object" && full) {
          window.speechSynthesis.cancel();
          window.speechSynthesis.speak(new SpeechSynthesisUtterance(full));
        }
      } catch (err) {
        if (err.name === "AbortError") {
          tag.textContent = "aborted";
          tag.className = "tag danger";
          appendLog("Client aborted HTTP stream -> server handles tool-safe barge-in");
        } else {
          appendLog(`Error: ${err.message}`);
        }
      } finally {
        if (activeAbort === ac) activeAbort = null;
        dropBtn.disabled = true;
        void loadConfigs();
      }
    }

    dropBtn.onclick = () => {
      if (typeof window.speechSynthesis === "object") window.speechSynthesis.cancel();
      activeAbort?.abort();
    };

    toolBtn.onclick = () => void runCompletion("Check the edge-voice status please.");
    slowBtn.onclick = () => void runCompletion("[HOLD_FOR_DISCONNECT] Explain everything slowly.");

    speechBtn.onclick = () => {
      speakReply = !speakReply;
      speechBtn.textContent = speakReply ? "Speak Reply: On" : "Speak Reply: Off";
      if (!speakReply && typeof window.speechSynthesis === "object") {
        window.speechSynthesis.cancel();
      }
    };

    micBtn.onclick = () => {
      const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Rec) {
        appendLog("Web SpeechRecognition unavailable in this browser; type an utterance above.");
        return;
      }
      const rec = new Rec();
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const text = ev.results?.[0]?.[0]?.transcript;
        if (text) {
          appendLog(`Mic: ${text}`);
          void runCompletion(text);
        }
      };
      rec.onerror = (ev) => appendLog(`Mic error: ${ev.error}`);
      rec.start();
      appendLog("Browser SpeechRecognition listening…");
    };

    form.onsubmit = (e) => {
      e.preventDefault();
      const txt = input.value.trim();
      if (!txt) return;
      input.value = "";
      void runCompletion(txt);
    };

    if (typeof EventSource === "function") {
      eventSource = new EventSource(apiUrl("api/voice-edge/events"));
      eventSource.onmessage = (ev) => {
        if (disposed) return;
        try {
          const msg = JSON.parse(ev.data);
          if (msg.kind === "ttft") appendLog(`Wire TTFT: ${msg.ms}ms`);
          else if (msg.kind === "tool") appendLog(`Tool ${msg.name}: ${msg.status}`);
          else if (msg.kind === "client_abort") {
            appendLog(
              msg.hasRunningTool
                ? `Server detected disconnect (${msg.emittedChars} chars) -> preserved running tool`
                : `Server detected disconnect (${msg.emittedChars} chars) -> conv.abort()`,
            );
          }
        } catch {}
      };
    }

    void loadConfigs();

    return () => {
      disposed = true;
      activeAbort?.abort();
      eventSource?.close();
      style.remove();
      card.remove();
    };
  },
};
