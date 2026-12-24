/**
 * Umwelten Shell built-in component: `chat`
 *
 * Thread switcher, Markdown-safe transcript renderer, compose box, pending
 * skill/tool approval cards, and sandboxed `ui://` iframe viewer with
 * MCP Apps JSON-RPC & legacy MCP-UI postMessage relay to `/api/apps/tools/call`.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";
import {
  blobTo16kMonoWavBase64,
  createChatAttachmentController,
  renderMessageAttachments,
} from "../substrate/attachments.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-chat {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 420px;
}
.umw-chat-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
  border-bottom: 1px solid var(--border);
  padding-bottom: 10px;
}
.umw-chat-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.umw-chat-title h2 { margin: 0; }
.umw-chat-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-chat-select {
  height: 28px;
  line-height: 26px;
  padding: 0 8px;
  font-size: 12.5px;
  font-family: var(--font-mono);
  border: 1px solid var(--border-strong);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  max-width: 320px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.umw-chat-log {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 58vh;
  overflow-y: auto;
  padding: 4px 2px;
}
.umw-chat-msg {
  flex-shrink: 0;
  align-self: flex-start;
  max-width: 88%;
  padding: 10px 14px;
  border-radius: var(--r-lg);
  border: 1px solid var(--border);
  background: var(--surface);
  overflow-wrap: anywhere;
}
.umw-chat-msg.user {
  align-self: flex-end;
  background: var(--ink);
  color: var(--on-action);
  border-color: var(--ink);
  white-space: pre-wrap;
}
.umw-chat-tool {
  flex-shrink: 0;
  align-self: flex-start;
  max-width: 92%;
  font-size: 12.5px;
  color: var(--ink-3);
}
.umw-chat-tool summary { cursor: pointer; }
.umw-chat-tool-arg {
  margin-left: 6px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-2);
}
.umw-chat-tool-label {
  margin: 6px 0 2px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--ink-3);
}
.umw-chat-tool pre {
  margin: 2px 0 0;
  padding: 8px 10px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  color: var(--ink);
  white-space: pre-wrap;
  max-height: 220px;
  overflow: auto;
}
.umw-ui-card {
  flex-shrink: 0;
  align-self: stretch;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface);
}
.umw-ui-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 11.5px;
  color: var(--ink-3);
}
.umw-ui-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-ui-promoted {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  font-size: 12px;
  color: var(--ink-2);
}
.umw-ui-promoted a {
  font-family: var(--font-mono);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ink);
}
.umw-ui-card iframe {
  display: block;
  width: 100%;
  min-height: 320px;
  border: 0;
  background: #fff;
}
dialog.umw-ui-modal {
  width: 94vw;
  height: 90vh;
  max-width: 1440px;
  max-height: 92vh;
  margin: auto;
  padding: 0;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-md);
  background: var(--surface);
  color: var(--ink);
  display: none;
  flex-direction: column;
  overflow: hidden;
}
dialog.umw-ui-modal[open] {
  display: flex;
}
dialog.umw-ui-modal::backdrop {
  background: rgba(14, 16, 20, 0.72);
}
.umw-ui-modal-frame {
  flex: 1;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}
.umw-ask-card {
  flex-shrink: 0;
  border: 1px solid var(--warn-border);
  background: var(--warn-bg);
  border-radius: var(--r-md);
  padding: 12px 14px;
}
.umw-ask-card .q { font-weight: 600; margin-bottom: 4px; }
.umw-ask-card .why { font-size: 12.5px; color: var(--ink-2); }
.umw-ask-card pre {
  margin: 8px 0 0;
  padding: 8px 10px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  white-space: pre-wrap;
  font-size: 12px;
}
.umw-ask-card .actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
.umw-chat-compose {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.umw-chat-compose .input { flex: 1; min-width: 0; }
.umw-chat-mic {
  flex-shrink: 0;
  font-family: var(--font-mono);
}
.umw-chat-error {
  color: var(--danger);
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  border-radius: var(--r-md);
  padding: 8px 12px;
  font-size: 12.5px;
}
.umw-chat-thinking {
  margin-bottom: 8px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
  padding: 6px 10px;
  font-size: 12px;
  color: var(--ink-2);
}
.umw-chat-thinking summary {
  cursor: pointer;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-3);
  user-select: none;
}
.umw-chat-thinking pre {
  margin: 6px 0 0;
  white-space: pre-wrap;
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-2);
  max-height: 240px;
  overflow: auto;
}
.umw-chat-stream {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.umw-chat-stream-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
`;

function summarizeToolArgs(args) {
  if (!args || typeof args !== "object") return "";
  const raw =
    typeof args.command === "string"
      ? args.command
      : typeof args.path === "string"
        ? args.path
        : typeof args.file_path === "string"
          ? args.file_path
          : typeof args.pattern === "string"
            ? args.pattern
            : typeof args.query === "string"
              ? args.query
              : typeof args.url === "string"
                ? args.url
                : Object.keys(args).length > 0
                  ? JSON.stringify(args)
                  : "";
  const flat = String(raw).replace(/\s+/g, " ").trim();
  if (!flat) return "";
  return flat.length > 88 ? `${flat.slice(0, 87)}…` : flat;
}

function formatToolArgs(args) {
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return args;
  if (typeof args === "object") {
    const keys = Object.keys(args);
    if (keys.length === 0) return "";
    if (typeof args.command === "string") {
      const rest = Object.fromEntries(Object.entries(args).filter(([k]) => k !== "command"));
      return Object.keys(rest).length
        ? `$ ${args.command}\n\n${JSON.stringify(rest, null, 2)}`
        : `$ ${args.command}`;
    }
    return JSON.stringify(args, null, 2);
  }
  return String(args);
}

function toolLabel(m, argsMap) {
  const args = argsMap.get(m.callId);
  const skill = String(args?.skill ?? "");
  if (m.toolName === "skill_load") {
    return m.isError
      ? `Didn't load skill ${skill}`
      : `Loaded skill ${skill.split("/").pop()} from ${skill.split("/")[0]}`;
  }
  if (m.toolName === "skill_read") {
    return m.isError
      ? `Couldn't read ${args?.path}`
      : `Read ${args?.path} from ${skill.split("/").pop()}`;
  }
  const mcp = String(m.toolName || "").match(/^mcp__(.+?)__(.+)$/);
  if (mcp) return `${m.isError ? "Failed" : "Called"} ${mcp[2]} on ${mcp[1]}`;
  return `${m.isError ? "Failed" : "Used"} ${m.toolName || "tool"}`;
}

const RESIZE_SNIPPET = `<script>new ResizeObserver(()=>{parent.postMessage({type:"ui-size-change",payload:{height:document.documentElement.scrollHeight}},"*")}).observe(document.documentElement)<\/script>`;

export default {
  name: "chat",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const hideThreadControls = Boolean(config?.hideThreadControls);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-chat";
    card.dataset.component = "chat";

    const head = document.createElement("div");
    head.className = "umw-chat-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "umw-chat-title";
    const dot = document.createElement("span");
    dot.className = "live-dot";
    const heading = document.createElement("h2");
    heading.textContent = "Chat";
    const modelTag = document.createElement("span");
    modelTag.className = "tag";
    modelTag.hidden = true;
    titleWrap.append(dot, heading, modelTag);

    const controls = document.createElement("div");
    controls.className = "umw-chat-controls";
    const threadLink = document.createElement("a");
    threadLink.className = "tag mono";
    threadLink.target = "_blank";
    threadLink.rel = "noopener noreferrer";
    threadLink.hidden = true;
    const threadSelect = document.createElement("select");
    threadSelect.className = "umw-chat-select";
    threadSelect.setAttribute("aria-label", "Select conversation thread");
    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "btn secondary sm";
    newBtn.textContent = "New thread";
    threadSelect.hidden = hideThreadControls;
    newBtn.hidden = hideThreadControls;
    controls.append(threadLink, threadSelect, newBtn);

    head.append(titleWrap, controls);

    const log = document.createElement("div");
    log.className = "umw-chat-log";

    const form = document.createElement("form");
    form.className = "umw-chat-compose";
    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "Message the agent, or drop/attach images, voice, or video…";
    const micBtn = document.createElement("button");
    micBtn.type = "button";
    micBtn.className = "btn secondary umw-chat-mic";
    micBtn.textContent = "🎙";
    micBtn.title = "Dictate message text with Speech-to-Text";
    micBtn.setAttribute("aria-label", "Speech to text");
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn primary";
    sendBtn.textContent = "Send";
    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "btn danger";
    stopBtn.textContent = "■ Stop";
    stopBtn.title = "Abort the current agent turn and running tools";
    stopBtn.hidden = true;

    const errLine = document.createElement("div");
    errLine.className = "umw-chat-error";
    errLine.hidden = true;

    let lastDataSnapshot = {};
    const mediaCache = new Map();

    const attCtrl = createChatAttachmentController({
      dropTarget: card,
      textInput: input,
      transcribeUrl: apiUrl("/api/audio/transcribe"),
      onChange: () => {
        sendBtn.disabled = Boolean(lastDataSnapshot?.busy || attCtrl.isBusy());
      },
      onError: (msg) => showErr(msg),
    });

    form.append(attCtrl.attachBtn, input, attCtrl.voiceBtn, attCtrl.videoBtn, micBtn, sendBtn, stopBtn);
    card.append(head, log, errLine, attCtrl.trayEl, form);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let currentAbort = null;
    let activeConversationId;
    let streamSource = null;
    let streamConvKey = null;
    let liveStream = { active: false, thinking: "", text: "", tools: [] };
    let liveStreamEl = null;
    let lastSig = "";
    const uiHeights = new Map();
    const viewResults = new Map();
    const openDetails = new Set();
    const promotedMap = new Map();

    const modal = document.createElement("dialog");
    modal.className = "umw-ui-modal";
    modal.setAttribute("aria-label", "Expanded UI Resource");
    const modalHead = document.createElement("div");
    modalHead.className = "umw-ui-head";
    const modalTitle = document.createElement("strong");
    const modalUri = document.createElement("span");
    modalUri.className = "mono";
    const modalActions = document.createElement("div");
    modalActions.className = "umw-ui-actions";
    const modalOpenBtn = document.createElement("button");
    modalOpenBtn.type = "button";
    modalOpenBtn.className = "btn secondary sm";
    modalOpenBtn.textContent = "Open ↗";
    const modalPromoteBtn = document.createElement("button");
    modalPromoteBtn.type = "button";
    modalPromoteBtn.className = "btn primary sm";
    modalPromoteBtn.textContent = "Promote to Artifact";
    const modalCloseBtn = document.createElement("button");
    modalCloseBtn.type = "button";
    modalCloseBtn.className = "btn secondary sm";
    modalCloseBtn.textContent = "Close";
    modalActions.append(modalOpenBtn, modalPromoteBtn, modalCloseBtn);
    modalHead.append(modalTitle, modalUri, modalActions);

    const modalStatus = document.createElement("div");
    modalStatus.className = "umw-ui-promoted";
    modalStatus.hidden = true;

    const modalFrame = document.createElement("iframe");
    modalFrame.className = "umw-ui-modal-frame";
    modalFrame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");

    modal.append(modalHead, modalStatus, modalFrame);
    document.body.append(modal);
    modalCloseBtn.onclick = () => modal.close();
    modal.addEventListener("click", (e) => {
      if (e.target === modal) modal.close();
    });

    async function requestJson(path, body, method) {
      const res = await fetch(apiUrl(path), {
        method: method ?? (body !== undefined ? "POST" : "GET"),
        headers: body !== undefined ? { "content-type": "application/json" } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: currentAbort?.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || res.statusText || `HTTP ${res.status}`);
      return json;
    }

    function buildThinkingDetails(thinkingText, detailKey, isLive = false) {
      const det = document.createElement("details");
      det.className = "umw-chat-thinking";
      if (isLive) {
        det.open = true;
      } else if (detailKey && openDetails.has(detailKey)) {
        det.open = true;
      }
      if (!isLive && detailKey) {
        det.addEventListener("toggle", () => {
          if (det.open) openDetails.add(detailKey);
          else openDetails.delete(detailKey);
        });
      }
      const sum = document.createElement("summary");
      sum.textContent = isLive ? "Thinking…" : "Thinking";
      const pre = document.createElement("pre");
      pre.textContent = String(thinkingText);
      det.append(sum, pre);
      return det;
    }

    function updateLiveStreamEl() {
      const hasLiveContent =
        liveStream.active &&
        (Boolean(liveStream.thinking) ||
          Boolean(liveStream.text) ||
          (Array.isArray(liveStream.tools) && liveStream.tools.length > 0));
      if (!hasLiveContent) {
        if (liveStreamEl) {
          liveStreamEl.remove();
          liveStreamEl = null;
        }
        return;
      }
      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      const workingNote = log.querySelector('[data-live-working="true"]');
      if (workingNote) workingNote.remove();
      if (!liveStreamEl || liveStreamEl.parentNode !== log) {
        liveStreamEl = document.createElement("div");
        liveStreamEl.className = "umw-chat-msg umw-chat-stream";
        log.append(liveStreamEl);
      }
      const liveChildren = [];
      if (liveStream.thinking) {
        liveChildren.push(buildThinkingDetails(liveStream.thinking, null, true));
      }
      if (Array.isArray(liveStream.tools) && liveStream.tools.length > 0) {
        const toolRow = document.createElement("div");
        toolRow.className = "umw-chat-stream-tools";
        for (const t of liveStream.tools) {
          const pill = document.createElement("span");
          pill.className = t.status === "error" ? "tag danger mono" : t.status === "running" ? "tag info mono" : "tag live mono";
          pill.textContent = `${t.name || "tool"} · ${t.status || "running"}`;
          toolRow.append(pill);
        }
        liveChildren.push(toolRow);
      }
      if (liveStream.text) {
        const mdWrap = document.createElement("div");
        mdWrap.append(renderMarkdown(String(liveStream.text)));
        liveChildren.push(mdWrap);
      }
      liveStreamEl.replaceChildren(...liveChildren);
      if (nearBottom) log.scrollTop = log.scrollHeight;
    }

    function disconnectStream() {
      if (streamSource) {
        streamSource.close();
        streamSource = null;
      }
      streamConvKey = null;
    }

    function connectStream(convId) {
      if (disposed || typeof EventSource !== "function") return;
      const nextKey = convId !== undefined && convId !== null ? String(convId) : "default";
      if (streamSource && streamConvKey === nextKey) return;
      disconnectStream();
      streamConvKey = nextKey;
      const qs =
        convId !== undefined && convId !== null
          ? `?conversationId=${encodeURIComponent(String(convId))}`
          : "";
      const es = new EventSource(apiUrl(`/api/chat/stream${qs}`));
      streamSource = es;

      const parseEventData = (ev) => {
        try {
          return JSON.parse(ev.data || "{}");
        } catch {
          return {};
        }
      };

      es.addEventListener("run_start", () => {
        if (disposed || streamSource !== es) return;
        liveStream = { active: true, thinking: "", text: "", tools: [] };
        updateLiveStreamEl();
      });

      es.addEventListener("thinking", (ev) => {
        if (disposed || streamSource !== es) return;
        const d = parseEventData(ev);
        liveStream.active = true;
        liveStream.thinking =
          typeof d.fullThinking === "string"
            ? d.fullThinking
            : liveStream.thinking + String(d.delta ?? "");
        updateLiveStreamEl();
      });

      es.addEventListener("delta", (ev) => {
        if (disposed || streamSource !== es) return;
        const d = parseEventData(ev);
        liveStream.active = true;
        liveStream.text =
          typeof d.fullText === "string"
            ? d.fullText
            : liveStream.text + String(d.delta ?? "");
        updateLiveStreamEl();
      });

      es.addEventListener("tools", (ev) => {
        if (disposed || streamSource !== es) return;
        const d = parseEventData(ev);
        liveStream.active = true;
        liveStream.tools = Array.isArray(d.tools) ? d.tools : [];
        updateLiveStreamEl();
      });

      es.addEventListener("committed", () => {
        if (disposed || streamSource !== es) return;
        void poll();
      });

      es.addEventListener("run_end", () => {
        if (disposed || streamSource !== es) return;
        liveStream = { active: false, thinking: "", text: "", tools: [] };
        updateLiveStreamEl();
        lastSig = "";
        void poll();
        window.dispatchEvent(
          new CustomEvent("shell:thread-refresh", {
            detail: { source: "chat", conversationId: activeConversationId },
          }),
        );
      });
    }

    function showErr(message) {
      if (!message) {
        errLine.hidden = true;
        errLine.textContent = "";
      } else {
        errLine.hidden = false;
        errLine.textContent = String(message);
      }
    }

    function renderPromotedBar(barEl, info) {
      barEl.replaceChildren();
      if (!info) {
        barEl.hidden = true;
        return;
      }
      barEl.hidden = false;
      if (info.promoting) {
        barEl.textContent = "Promoting to persistent artifact…";
        return;
      }
      if (info.error) {
        barEl.style.color = "var(--danger)";
        barEl.textContent = `Promote failed: ${info.error}`;
        return;
      }
      barEl.style.color = "";
      const label = document.createElement("span");
      label.textContent = "Artifact saved:";
      barEl.append(label);
      if (info.publishedUrl) {
        const ext = document.createElement("a");
        ext.href = info.publishedUrl;
        ext.target = "_blank";
        ext.rel = "noopener noreferrer";
        ext.textContent = `${info.publishedUrl} ↗`;
        barEl.append(ext);
      }
      if (info.localUrl) {
        const loc = document.createElement("a");
        loc.href = apiUrl(info.localUrl);
        loc.target = "_blank";
        loc.rel = "noopener noreferrer";
        loc.textContent = info.filename ? `${info.filename} ↗` : "Local Artifact ↗";
        barEl.append(loc);
      }
      if (info.publishError) {
        const note = document.createElement("span");
        note.className = "note";
        note.textContent = `(local only — artifacts.thefocus.ai CLI: ${info.publishError.split(/\r?\n/)[0]})`;
        barEl.append(note);
      }
    }

    async function promoteUiResource(uri) {
      const cleanUri = String(uri || "");
      if (!cleanUri) return;
      promotedMap.set(cleanUri, { promoting: true });
      lastSig = "";
      if (modal.open && modalUri.textContent === cleanUri) {
        renderPromotedBar(modalStatus, promotedMap.get(cleanUri));
      }
      renderState(lastDataSnapshot);
      try {
        const res = await requestJson("/api/ui-resources/promote", {
          uri: cleanUri,
          ...(activeConversationId !== undefined ? { conversationId: activeConversationId } : {}),
          publish: true,
        });
        promotedMap.set(cleanUri, res);
      } catch (err) {
        promotedMap.set(cleanUri, { error: err.message });
      }
      if (modal.open && modalUri.textContent === cleanUri) {
        renderPromotedBar(modalStatus, promotedMap.get(cleanUri));
      }
      renderState(lastDataSnapshot);
    }

    function resolveOpenUrl(r, bodyText, mime) {
      if (mime.startsWith("text/uri-list")) {
        const target = bodyText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => /^https?:\/\//i.test(l));
        if (target) return target;
      }
      const uri = String(r.uri || "");
      if (uri) {
        const convQ =
          activeConversationId !== undefined
            ? `&conversationId=${encodeURIComponent(activeConversationId)}`
            : "";
        return apiUrl(`/api/ui-resources/view?uri=${encodeURIComponent(uri)}${convQ}`);
      }
      return URL.createObjectURL(new Blob([bodyText], { type: "text/html" }));
    }

    function openUiModal(m, r, bodyText, mime, titleText) {
      const uri = String(r.uri || "");
      modalTitle.textContent = titleText;
      modalUri.textContent = uri;
      const targetUrl = resolveOpenUrl(r, bodyText, mime);
      modalOpenBtn.onclick = () => window.open(targetUrl, "_blank", "noopener,noreferrer");
      modalPromoteBtn.onclick = () => void promoteUiResource(uri);
      renderPromotedBar(modalStatus, promotedMap.get(uri));
      if (mime.startsWith("text/uri-list")) {
        modalFrame.removeAttribute("srcdoc");
        modalFrame.src = targetUrl;
      } else {
        modalFrame.removeAttribute("src");
        modalFrame.srcdoc = bodyText;
      }
      if (typeof modal.showModal === "function") modal.showModal();
    }

    function buildUiCard(m, r, idx) {
      const key = `${m.callId || "ui"}#${idx}`;
      const bodyText =
        typeof r.text === "string"
          ? r.text
          : typeof r.blob === "string"
            ? atob(r.blob)
            : "";
      const mime = String(r.mimeType || "text/html");
      const height = uiHeights.get(key) ?? 380;

      const wrap = document.createElement("div");
      wrap.className = "umw-ui-card";
      const uiHead = document.createElement("div");
      uiHead.className = "umw-ui-head";
      const serverName = (String(m.toolName || "").match(/^mcp__(.+?)__/) || [])[1];
      const titleText = serverName ?? m.toolName ?? "view";
      const titleEl = document.createElement("strong");
      titleEl.textContent = titleText;
      const uriEl = document.createElement("span");
      uriEl.className = "mono";
      uriEl.textContent = String(r.uri || "");

      const actions = document.createElement("div");
      actions.className = "umw-ui-actions";

      const expandBtn = document.createElement("button");
      expandBtn.type = "button";
      expandBtn.className = "btn secondary sm";
      expandBtn.textContent = "Expand";
      expandBtn.onclick = () => openUiModal(m, r, bodyText, mime, titleText);

      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn secondary sm";
      openBtn.textContent = "Open ↗";

      const promoteBtn = document.createElement("button");
      promoteBtn.type = "button";
      promoteBtn.className = "btn primary sm";
      const promoInfo = promotedMap.get(String(r.uri || ""));
      promoteBtn.textContent = promoInfo?.promoting
        ? "Promoting…"
        : promoInfo?.localUrl || promoInfo?.publishedUrl
          ? "Re-promote"
          : "Promote to Artifact";
      promoteBtn.disabled = Boolean(promoInfo?.promoting);
      promoteBtn.onclick = () => void promoteUiResource(r.uri);

      actions.append(expandBtn, openBtn, promoteBtn);
      uiHead.append(titleEl, uriEl, actions);

      const promotedBar = document.createElement("div");
      promotedBar.className = "umw-ui-promoted";
      renderPromotedBar(promotedBar, promoInfo);

      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
      iframe.dataset.ui = key;
      if (serverName) iframe.dataset.server = serverName;
      iframe.style.height = `${height}px`;

      const openTarget = resolveOpenUrl(r, bodyText, mime);
      openBtn.onclick = () => window.open(openTarget, "_blank", "noopener,noreferrer");

      if (mime.startsWith("text/uri-list")) {
        const target = bodyText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find((l) => /^https?:\/\//i.test(l));
        if (!target) return null;
        iframe.src = target;
      } else {
        iframe.srcdoc = bodyText + RESIZE_SNIPPET;
      }

      wrap.append(uiHead, promotedBar, iframe);
      return wrap;
    }

    function buildApprovalCard(p) {
      const box = document.createElement("div");
      box.className = "umw-ask-card";
      const q = document.createElement("div");
      q.className = "q";
      const why = document.createElement("div");
      why.className = "why";

      if (p.kind === "skill-load" && p.skill) {
        q.textContent = `Load skill "${p.skill.name}" from ${p.skill.serverLabel}?`;
        why.textContent = `${p.skill.description || ""} (${(p.skill.files || []).length} files)`;
        box.append(q, why);
      } else {
        q.textContent = `Run ${p.toolName || "tool"}?`;
        why.textContent = `Active skills: ${(p.activeSkills || []).join(", ") || "none"}`;
        const pre = document.createElement("pre");
        pre.className = "mono";
        pre.textContent =
          typeof p.arguments?.command === "string"
            ? p.arguments.command
            : JSON.stringify(p.arguments ?? {}, null, 2);
        box.append(q, why, pre);
      }

      const actions = document.createElement("div");
      actions.className = "actions";
      const allowBtn = document.createElement("button");
      allowBtn.type = "button";
      allowBtn.className = "btn primary sm";
      allowBtn.textContent = "Approve";
      const denyBtn = document.createElement("button");
      denyBtn.type = "button";
      denyBtn.className = "btn secondary sm";
      denyBtn.textContent = "Decline";
      const answer = async (allow) => {
        allowBtn.disabled = true;
        denyBtn.disabled = true;
        try {
          await requestJson("/api/skills/approve", { key: p.key, allow });
          await poll();
        } catch (err) {
          showErr(err.message);
        }
      };
      allowBtn.onclick = () => void answer(true);
      denyBtn.onclick = () => void answer(false);
      actions.append(allowBtn, denyBtn);
      box.append(actions);
      return box;
    }

    function renderState(st) {
      if (!st || typeof st !== "object") return;
      lastDataSnapshot = st;
      dot.className = "live-dot";
      const hostName = document.getElementById("host-name");
      if (hostName && st.agent?.name) hostName.textContent = st.agent.name;
      if (st.agent?.name) heading.textContent = st.agent.name;
      if (st.model) {
        modelTag.textContent = st.model;
        modelTag.hidden = false;
      }

      activeConversationId = st.conversationId;
      connectStream(activeConversationId);
      const conversations = Array.isArray(st.conversations) && st.conversations.length
        ? st.conversations
        : st.conversationId !== undefined
          ? [{ id: st.conversationId, title: `Thread #${st.conversationId}` }]
          : [];
      threadSelect.replaceChildren(
        ...conversations.map((c) => {
          const opt = document.createElement("option");
          opt.value = String(c.id);
          const baseLabel = c.title ? `#${c.id} · ${c.title}` : `Thread #${c.id}`;
          opt.textContent = c.busy ? `● ${baseLabel} (working…)` : baseLabel;
          opt.selected = c.id === st.conversationId;
          return opt;
        }),
      );
      threadSelect.hidden = hideThreadControls || conversations.length === 0;
      const activeConvObj = conversations.find((c) => c.id === st.conversationId);
      if (hideThreadControls) {
        heading.textContent = activeConvObj?.title || st.agent?.name || "Chat";
      }
      if (
        activeConvObj?.externalUrl &&
        /^https?:\/\//i.test(String(activeConvObj.externalUrl))
      ) {
        threadLink.href = String(activeConvObj.externalUrl);
        const srcLabel =
          activeConvObj.source === "github"
            ? "GitHub"
            : activeConvObj.source
              ? String(activeConvObj.source)
              : "Source";
        threadLink.textContent = `${srcLabel} ↗`;
        threadLink.hidden = false;
      } else {
        threadLink.hidden = true;
        threadLink.removeAttribute("href");
      }

      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      const argsMap = new Map();
      for (const m of st.messages ?? []) {
        if (m.role === "assistant") {
          for (const c of m.calls ?? []) argsMap.set(c.id, c.arguments);
        }
      }

      const nodes = [];
      const msgs = st.messages ?? [];
      for (let msgIdx = 0; msgIdx < msgs.length; msgIdx++) {
        const m = msgs[msgIdx];
        if (m.role === "user") {
          const div = document.createElement("div");
          div.className = "umw-chat-msg user";
          const mediaEl = renderMessageAttachments(m.attachments, (u) => apiUrl(u), mediaCache);
          if (mediaEl) div.append(mediaEl);
          if (m.text) {
            const txt = document.createElement("div");
            txt.textContent = String(m.text);
            div.append(txt);
          }
          nodes.push(div);
        } else if (m.role === "assistant") {
          const mediaEl = renderMessageAttachments(m.attachments, (u) => apiUrl(u), mediaCache);
          const thinkingText = typeof m.thinking === "string" ? m.thinking.trim() : "";
          if (m.text || mediaEl || thinkingText) {
            const div = document.createElement("div");
            div.className = "umw-chat-msg";
            if (thinkingText) {
              div.append(buildThinkingDetails(thinkingText, `think:${msgIdx}`, false));
            }
            if (mediaEl) div.append(mediaEl);
            if (m.text) div.append(renderMarkdown(String(m.text)));
            nodes.push(div);
          }
        } else {
          const details = document.createElement("details");
          details.className = "umw-chat-tool";
          const cid = String(m.callId ?? "");
          if (cid && openDetails.has(cid)) details.open = true;
          details.addEventListener("toggle", () => {
            if (!cid) return;
            if (details.open) openDetails.add(cid);
            else openDetails.delete(cid);
          });
          const summary = document.createElement("summary");
          summary.textContent = toolLabel(m, argsMap);
          const toolArgs = argsMap.get(m.callId);
          const preview =
            m.toolName === "skill_load" || m.toolName === "skill_read"
              ? ""
              : summarizeToolArgs(toolArgs);
          if (preview) {
            const code = document.createElement("code");
            code.className = "umw-chat-tool-arg";
            code.textContent = preview;
            summary.append(code);
          }
          details.append(summary);

          const formattedInput = formatToolArgs(toolArgs);
          if (formattedInput) {
            const inLabel = document.createElement("div");
            inLabel.className = "umw-chat-tool-label";
            inLabel.textContent = "Input";
            const inPre = document.createElement("pre");
            inPre.className = "mono";
            inPre.textContent = formattedInput;
            details.append(inLabel, inPre);

            const outLabel = document.createElement("div");
            outLabel.className = "umw-chat-tool-label";
            outLabel.textContent = "Output";
            details.append(outLabel);
          }

          const pre = document.createElement("pre");
          pre.className = "mono";
          pre.textContent = String(m.text ?? "") || "(no output)";
          details.append(pre);
          nodes.push(details);
          if (Array.isArray(m.ui)) {
            m.ui.forEach((r, idx) => {
              const uiNode = buildUiCard(m, r, idx);
              if (uiNode) nodes.push(uiNode);
            });
          }
        }
      }

      for (const p of st.pending ?? []) {
        nodes.push(buildApprovalCard(p));
      }

      const hasLiveContent =
        liveStream.active &&
        (Boolean(liveStream.thinking) ||
          Boolean(liveStream.text) ||
          (Array.isArray(liveStream.tools) && liveStream.tools.length > 0));

      if (st.busy && !(st.pending ?? []).length && !hasLiveContent) {
        const busy = document.createElement("div");
        busy.className = "note";
        busy.dataset.liveWorking = "true";
        busy.textContent = "Working…";
        nodes.push(busy);
      }

      if (!nodes.length && !hasLiveContent) {
        const empty = document.createElement("div");
        empty.className = "note";
        empty.textContent = "Send a message to start a conversation.";
        nodes.push(empty);
      }

      liveStreamEl = null;
      log.replaceChildren(...nodes);
      updateLiveStreamEl();
      if (nearBottom) log.scrollTop = log.scrollHeight;

      showErr(st.error || "");
      const isBusy = Boolean(st.busy);
      sendBtn.hidden = isBusy;
      sendBtn.disabled = Boolean(isBusy || attCtrl.isBusy());
      stopBtn.hidden = !isBusy;
      if (!isBusy) {
        stopBtn.disabled = false;
        stopBtn.textContent = "■ Stop";
      }
    }

    stopBtn.onclick = async () => {
      stopBtn.disabled = true;
      stopBtn.textContent = "Stopping…";
      try {
        await fetch(apiUrl("/api/chat/abort"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ...(activeConversationId !== undefined ? { conversationId: activeConversationId } : {}),
          }),
        });
        liveStream.active = false;
        liveStream.thinking = "";
        liveStream.text = "";
        liveStream.tools = [];
        updateLiveStreamEl();
        lastSig = "";
        await poll();
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
      } catch (err) {
        showErr(`Stop failed: ${err.message}`);
        stopBtn.disabled = false;
        stopBtn.textContent = "■ Stop";
      }
    };

    async function poll() {
      if (disposed) return;
      const requestedId = activeConversationId;
      currentAbort?.abort();
      currentAbort = new AbortController();
      try {
        const q = requestedId !== undefined ? `?conversationId=${encodeURIComponent(requestedId)}` : "";
        const st = await requestJson(`/api/state${q}`);
        if (disposed || (requestedId !== undefined && activeConversationId !== requestedId)) {
          return;
        }
        const sig = JSON.stringify(st);
        if (sig !== lastSig) {
          lastSig = sig;
          renderState(st);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        dot.className = "live-dot danger";
        showErr(err.message);
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 1200);
    }

    async function callForView(frame, name, args) {
      const server = frame.dataset.server;
      if (!server) throw new Error("This view did not come from an MCP server");
      const result = await requestJson("/api/apps/tools/call", {
        server,
        name,
        arguments: args ?? {},
      });
      if (result?.structuredContent !== undefined) {
        viewResults.set(frame.dataset.ui, result);
      }
      return result;
    }

    const onMessage = async (e) => {
      const frame = [...card.querySelectorAll("iframe[data-ui]")].find(
        (f) => f.contentWindow === e.source,
      );
      if (!frame) return;
      const d = e.data ?? {};
      if (d.type === "ui-size-change") {
        const h = Math.min(Math.max(Number(d.payload?.height) || 0, 240), 540);
        if (h) {
          uiHeights.set(frame.dataset.ui, h);
          frame.style.height = `${h}px`;
        }
        return;
      }
      const reply = (msg) => e.source?.postMessage(msg, "*");
      if (d.jsonrpc === "2.0" && typeof d.method === "string") {
        const ok = (result) => d.id !== undefined && reply({ jsonrpc: "2.0", id: d.id, result });
        const fail = (err) =>
          d.id !== undefined &&
          reply({ jsonrpc: "2.0", id: d.id, error: { code: -32000, message: err?.message ?? String(err) } });
        try {
          if (d.method === "ui/initialize") {
            return ok({
              protocolVersion: d.params?.protocolVersion ?? "2026-01-26",
              hostInfo: { name: "umwelten shell", version: "1.0.0" },
              hostCapabilities: { serverTools: {}, openLinks: {} },
              hostContext: { theme: "light", displayMode: "inline" },
            });
          }
          if (d.method === "ui/notifications/initialized") {
            const latest = viewResults.get(frame.dataset.ui);
            if (latest) reply({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: latest });
            return;
          }
          if (d.method === "tools/call") {
            return ok(await callForView(frame, d.params?.name, d.params?.arguments));
          }
          if (d.method === "ui/message") {
            const txt = (d.params?.content ?? [])
              .filter((c) => c.type === "text")
              .map((c) => c.text)
              .join("\n")
              .trim();
            if (txt) {
              await requestJson("/api/chat", { text: txt, conversationId: activeConversationId });
              await poll();
            }
            return ok({});
          }
          if (d.method === "ui/open-link") {
            const u = String(d.params?.url ?? "");
            if (!/^https?:\/\//i.test(u)) throw new Error("Only http(s) links open");
            window.open(u, "_blank", "noopener,noreferrer");
            return ok({});
          }
          if (d.id !== undefined) fail(new Error(`Unsupported method ${d.method}`));
        } catch (err) {
          fail(err);
        }
        return;
      }
      const p = d.payload ?? {};
      const respond = (response, error) =>
        d.messageId &&
        reply({
          type: "ui-message-response",
          payload: {
            messageId: d.messageId,
            ...(error ? { error: { message: error.message ?? String(error) } } : { response }),
          },
        });
      try {
        if (d.type === "tool" && p.toolName) {
          if (frame.dataset.server) return respond(await callForView(frame, p.toolName, p.params));
          await requestJson("/api/chat", {
            text: `Use ${p.toolName} with ${JSON.stringify(p.params ?? {})}`,
            conversationId: activeConversationId,
          });
          await poll();
          return respond({});
        }
        if (d.type === "prompt" && p.prompt) {
          await requestJson("/api/chat", {
            text: String(p.prompt).trim(),
            conversationId: activeConversationId,
          });
          await poll();
          return respond({});
        }
        if (d.type === "link" && /^https?:\/\//i.test(String(p.url ?? ""))) {
          window.open(String(p.url), "_blank", "noopener,noreferrer");
          return respond({});
        }
      } catch (err) {
        respond(undefined, err);
      }
    };
    window.addEventListener("message", onMessage);

    const selectThreadById = async (rawId, emit = false) => {
      const id = Number(rawId);
      if (!Number.isFinite(id)) return;
      activeConversationId = id;
      liveStream = { active: false, thinking: "", text: "", tools: [] };
      disconnectStream();
      connectStream(id);
      lastSig = "";
      try {
        await requestJson("/api/chat/select", { conversationId: id });
      } catch {
        // Fallback to query-based selection if host only supports ?conversationId=
      }
      if (emit) {
        window.dispatchEvent(
          new CustomEvent("shell:thread-select", {
            detail: { source: "chat", conversationId: id },
          }),
        );
      }
      await poll();
    };

    const onThreadSelect = (e) => {
      if (e?.detail?.source === "chat") return;
      void selectThreadById(e?.detail?.conversationId, false);
    };

    const onThreadNew = async (e) => {
      if (e?.detail?.source === "chat") return;
      const providedId = Number(e?.detail?.conversationId);
      if (Number.isFinite(providedId)) {
        activeConversationId = providedId;
        liveStream = { active: false, thinking: "", text: "", tools: [] };
        disconnectStream();
        connectStream(providedId);
        lastSig = "";
        await poll();
        return;
      }
      try {
        const res = await requestJson("/api/chat/new", {});
        activeConversationId = res.conversationId;
        liveStream = { active: false, thinking: "", text: "", tools: [] };
        disconnectStream();
        connectStream(res.conversationId);
        lastSig = "";
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    };

    const onThreadRefresh = () => {
      lastSig = "";
      void poll();
    };

    window.addEventListener("shell:thread-select", onThreadSelect);
    window.addEventListener("shell:thread-new", onThreadNew);
    window.addEventListener("shell:thread-refresh", onThreadRefresh);

    threadSelect.onchange = async () => {
      await selectThreadById(threadSelect.value, true);
    };

    newBtn.onclick = async () => {
      newBtn.disabled = true;
      try {
        const res = await requestJson("/api/chat/new", {});
        activeConversationId = res.conversationId;
        liveStream = { active: false, thinking: "", text: "", tools: [] };
        disconnectStream();
        connectStream(res.conversationId);
        lastSig = "";
        window.dispatchEvent(
          new CustomEvent("shell:thread-new", {
            detail: { source: "chat", conversationId: res.conversationId },
          }),
        );
        await poll();
      } catch (err) {
        showErr(err.message);
      } finally {
        newBtn.disabled = false;
      }
    };

    let activeRecorder = null;
    let activeStream = null;
    let recTimer = null;
    let recSeconds = 0;

    const stopRecordingTracks = () => {
      if (recTimer) {
        clearInterval(recTimer);
        recTimer = null;
      }
      if (activeStream) {
        for (const tr of activeStream.getTracks()) tr.stop();
        activeStream = null;
      }
      activeRecorder = null;
    };

    micBtn.onclick = async () => {
      if (activeRecorder && activeRecorder.state === "recording") {
        activeRecorder.stop();
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        showErr("Microphone access requires HTTPS or localhost.");
        return;
      }
      showErr("");
      try {
        activeStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chunks = [];
        const recorder = new MediaRecorder(activeStream);
        activeRecorder = recorder;
        recSeconds = 0;
        micBtn.className = "btn danger umw-chat-mic";
        micBtn.textContent = "⏹ 0:00";
        micBtn.title = "Stop recording and transcribe";
        recTimer = setInterval(() => {
          recSeconds += 1;
          const m = Math.floor(recSeconds / 60);
          const s = String(recSeconds % 60).padStart(2, "0");
          micBtn.textContent = `⏹ ${m}:${s}`;
        }, 1000);

        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          stopRecordingTracks();
          micBtn.disabled = true;
          micBtn.className = "btn secondary umw-chat-mic";
          micBtn.textContent = "…";
          try {
            const rawBlob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
            const { wavBase64: audioBase64 } = await blobTo16kMonoWavBase64(rawBlob);
            const res = await fetch(apiUrl("/api/audio/transcribe"), {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ audioBase64, format: "wav" }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.message || json.error || `HTTP ${res.status}`);
            const spoken = String(json.text ?? "").trim();
            if (spoken) {
              input.value = input.value.trim() ? `${input.value.trim()} ${spoken}` : spoken;
              input.focus();
            }
          } catch (err) {
            showErr(`Speech-to-Text: ${err.message}`);
          } finally {
            micBtn.disabled = false;
            micBtn.className = "btn secondary umw-chat-mic";
            micBtn.textContent = "🎙";
            micBtn.title = "Dictate message with Speech-to-Text";
          }
        };
        recorder.start();
      } catch (err) {
        stopRecordingTracks();
        micBtn.className = "btn secondary umw-chat-mic";
        micBtn.textContent = "🎙";
        showErr(err.message || "Microphone permission denied.");
      }
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (activeRecorder && activeRecorder.state === "recording") {
        activeRecorder.stop();
        return;
      }
      if (attCtrl.isBusy()) {
        showErr("Finishing attachment preparation — one moment…");
        return;
      }
      const text = input.value.trim();
      if (!text && !attCtrl.hasReadyAttachments()) return;
      const { payloads } = attCtrl.consumeReady();
      input.value = "";
      showErr("");
      try {
        await requestJson("/api/chat", {
          text,
          ...(payloads.length > 0 ? { attachments: payloads } : {}),
          ...(activeConversationId !== undefined ? { conversationId: activeConversationId } : {}),
        });
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    };

    void poll().then(schedule);

    return () => {
      disposed = true;
      disconnectStream();
      stopRecordingTracks();
      attCtrl.dispose();
      mediaCache.clear();
      clearTimeout(pollTimer);
      currentAbort?.abort();
      window.removeEventListener("message", onMessage);
      window.removeEventListener("shell:thread-select", onThreadSelect);
      window.removeEventListener("shell:thread-new", onThreadNew);
      window.removeEventListener("shell:thread-refresh", onThreadRefresh);
      if (modal.open) modal.close();
      modal.remove();
      card.remove();
      style.remove();
    };
  },
};
