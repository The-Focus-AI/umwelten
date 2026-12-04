/**
 * Umwelten Shell built-in component: `chat`
 *
 * Thread switcher, Markdown-safe transcript renderer, compose box, pending
 * skill/tool approval cards, and sandboxed `ui://` iframe viewer with
 * MCP Apps JSON-RPC & legacy MCP-UI postMessage relay to `/api/apps/tools/call`.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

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
  max-width: 240px;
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
  align-self: flex-start;
  max-width: 92%;
  font-size: 12.5px;
  color: var(--ink-3);
}
.umw-chat-tool summary { cursor: pointer; }
.umw-chat-tool pre {
  margin: 6px 0 0;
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
  align-self: stretch;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  overflow: hidden;
  background: var(--surface);
}
.umw-ui-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 11.5px;
  color: var(--ink-3);
}
.umw-ui-card iframe {
  display: block;
  width: 100%;
  border: 0;
  background: #fff;
}
.umw-ask-card {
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
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
}
.umw-chat-compose .input { flex: 1; min-width: 0; }
.umw-chat-error {
  color: var(--danger);
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  border-radius: var(--r-md);
  padding: 8px 12px;
  font-size: 12.5px;
}
`;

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
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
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
    const threadSelect = document.createElement("select");
    threadSelect.className = "umw-chat-select";
    threadSelect.setAttribute("aria-label", "Select conversation thread");
    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "btn secondary sm";
    newBtn.textContent = "New thread";
    controls.append(threadSelect, newBtn);

    head.append(titleWrap, controls);

    const log = document.createElement("div");
    log.className = "umw-chat-log";

    const form = document.createElement("form");
    form.className = "umw-chat-compose";
    const input = document.createElement("input");
    input.className = "input";
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "Message the agent…";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn primary";
    sendBtn.textContent = "Send";
    form.append(input, sendBtn);

    const errLine = document.createElement("div");
    errLine.className = "umw-chat-error";
    errLine.hidden = true;

    card.append(head, log, errLine, form);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let currentAbort = null;
    let activeConversationId;
    let lastSig = "";
    const uiHeights = new Map();
    const viewResults = new Map();
    const openDetails = new Set();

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

    function showErr(message) {
      if (!message) {
        errLine.hidden = true;
        errLine.textContent = "";
      } else {
        errLine.hidden = false;
        errLine.textContent = String(message);
      }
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
      const height = uiHeights.get(key) ?? 160;

      const wrap = document.createElement("div");
      wrap.className = "umw-ui-card";
      const uiHead = document.createElement("div");
      uiHead.className = "umw-ui-head";
      const serverName = (String(m.toolName || "").match(/^mcp__(.+?)__/) || [])[1];
      const titleEl = document.createElement("strong");
      titleEl.textContent = serverName ?? m.toolName ?? "view";
      const uriEl = document.createElement("span");
      uriEl.className = "mono";
      uriEl.textContent = String(r.uri || "");
      uiHead.append(titleEl, uriEl);

      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-scripts allow-forms");
      iframe.dataset.ui = key;
      if (serverName) iframe.dataset.server = serverName;
      iframe.style.height = `${height}px`;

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

      wrap.append(uiHead, iframe);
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
      dot.className = "live-dot";
      const hostName = document.getElementById("host-name");
      if (hostName && st.agent?.name) hostName.textContent = st.agent.name;
      if (st.agent?.name) heading.textContent = st.agent.name;
      if (st.model) {
        modelTag.textContent = st.model;
        modelTag.hidden = false;
      }

      activeConversationId = st.conversationId;
      const conversations = Array.isArray(st.conversations) && st.conversations.length
        ? st.conversations
        : st.conversationId !== undefined
          ? [{ id: st.conversationId, title: `Thread #${st.conversationId}` }]
          : [];
      threadSelect.replaceChildren(
        ...conversations.map((c) => {
          const opt = document.createElement("option");
          opt.value = String(c.id);
          opt.textContent = c.title ? `#${c.id} · ${c.title}` : `Thread #${c.id}`;
          opt.selected = c.id === st.conversationId;
          return opt;
        }),
      );
      threadSelect.hidden = conversations.length === 0;

      const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
      const argsMap = new Map();
      for (const m of st.messages ?? []) {
        if (m.role === "assistant") {
          for (const c of m.calls ?? []) argsMap.set(c.id, c.arguments);
        }
      }

      const nodes = [];
      for (const m of st.messages ?? []) {
        if (m.role === "user") {
          const div = document.createElement("div");
          div.className = "umw-chat-msg user";
          div.textContent = String(m.text ?? "");
          nodes.push(div);
        } else if (m.role === "assistant") {
          if (m.text) {
            const div = document.createElement("div");
            div.className = "umw-chat-msg";
            div.append(renderMarkdown(String(m.text)));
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
          const pre = document.createElement("pre");
          pre.className = "mono";
          pre.textContent = String(m.text ?? "");
          details.append(summary, pre);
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

      if (st.busy && !(st.pending ?? []).length) {
        const busy = document.createElement("div");
        busy.className = "note";
        busy.textContent = "Working…";
        nodes.push(busy);
      }

      if (!nodes.length) {
        const empty = document.createElement("div");
        empty.className = "note";
        empty.textContent = "Send a message to start this Habitat.";
        nodes.push(empty);
      }

      log.replaceChildren(...nodes);
      if (nearBottom) log.scrollTop = log.scrollHeight;

      showErr(st.error || "");
      sendBtn.disabled = Boolean(st.busy);
      newBtn.disabled = Boolean(st.busy) || (st.pending ?? []).length > 0;
    }

    async function poll() {
      if (disposed) return;
      currentAbort?.abort();
      currentAbort = new AbortController();
      try {
        const q = activeConversationId !== undefined ? `?conversationId=${encodeURIComponent(activeConversationId)}` : "";
        const st = await requestJson(`/api/state${q}`);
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
        const h = Math.min(Math.max(Number(d.payload?.height) || 0, 40), 2400);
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

    threadSelect.onchange = async () => {
      const id = Number(threadSelect.value);
      if (!Number.isFinite(id)) return;
      activeConversationId = id;
      lastSig = "";
      try {
        await requestJson("/api/chat/select", { conversationId: id });
      } catch {
        // Fallback to query-based selection if host only supports ?conversationId=
      }
      await poll();
    };

    newBtn.onclick = async () => {
      try {
        const res = await requestJson("/api/chat/new", {});
        activeConversationId = res.conversationId;
        lastSig = "";
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      try {
        await requestJson("/api/chat", {
          text,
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
      clearTimeout(pollTimer);
      currentAbort?.abort();
      window.removeEventListener("message", onMessage);
      card.remove();
      style.remove();
    };
  },
};
