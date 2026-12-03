/**
 * Umwelten Shell built-in component: `terminal`
 *
 * Interactive WebSocket terminal panel connecting to `ws(s)://.../api/terminal`
 * (resolved relative to `shell:base` `../api/terminal`).
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const MAX_BUFFER_CHARS = 120_000;

export function stripAnsi(text) {
  return String(text)
    // OSC sequences (BEL or ST terminated)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    // CSI sequences
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // Other single-char ESC sequences
    .replace(/\x1b[@-Z\\-_]/g, "")
    // Normalize CRLF -> LF and stray CR
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function keyEventToTerminalSequence(e) {
  if (e.ctrlKey && !e.metaKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k.length === 1 && k >= "a" && k <= "z") {
      return String.fromCharCode(k.charCodeAt(0) - 96);
    }
  }
  switch (e.key) {
    case "Enter":
      return "\r";
    case "Backspace":
      return "\x7f";
    case "Tab":
      return "\t";
    case "Escape":
      return "\x1b";
    case "ArrowUp":
      return "\x1b[A";
    case "ArrowDown":
      return "\x1b[B";
    case "ArrowRight":
      return "\x1b[C";
    case "ArrowLeft":
      return "\x1b[D";
    case "Home":
      return "\x1b[H";
    case "End":
      return "\x1b[F";
    case "Delete":
      return "\x1b[3~";
    default:
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        return e.key;
      }
      return null;
  }
}

export default {
  name: "terminal",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const httpUrl = new URL("../api/terminal", base);
    httpUrl.protocol = httpUrl.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = httpUrl.href;

    const card = document.createElement("section");
    card.className = "shell-card umw-term";
    card.dataset.component = "terminal";

    const head = document.createElement("div");
    head.className = "umw-term-head";

    const titleWrap = document.createElement("div");
    titleWrap.className = "umw-term-title";
    const dot = document.createElement("span");
    dot.className = "live-dot off";
    const heading = document.createElement("h2");
    heading.textContent = "Terminal";
    const statusTag = document.createElement("span");
    statusTag.className = "tag";
    statusTag.textContent = "connecting";
    titleWrap.append(dot, heading, statusTag);

    const actions = document.createElement("div");
    actions.className = "umw-term-actions";
    const piBtn = document.createElement("button");
    piBtn.type = "button";
    piBtn.className = "btn secondary sm";
    piBtn.textContent = "Launch pi";
    const rawBtn = document.createElement("button");
    rawBtn.type = "button";
    rawBtn.className = "btn ghost sm";
    rawBtn.textContent = "Raw keys";
    rawBtn.setAttribute("aria-pressed", "false");
    rawBtn.title = "Capture raw keystrokes directly inside the terminal viewport";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn ghost sm";
    clearBtn.textContent = "Clear";
    const reconnectBtn = document.createElement("button");
    reconnectBtn.type = "button";
    reconnectBtn.className = "btn secondary sm";
    reconnectBtn.textContent = "Reconnect";
    actions.append(piBtn, rawBtn, clearBtn, reconnectBtn);
    head.append(titleWrap, actions);

    const viewport = document.createElement("pre");
    viewport.className = "umw-term-out";
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "Terminal output");

    const form = document.createElement("form");
    form.className = "umw-term-bar";
    const input = document.createElement("input");
    input.className = "input mono";
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = "Command or input… (Enter sends)";
    const sendBtn = document.createElement("button");
    sendBtn.type = "submit";
    sendBtn.className = "btn primary sm";
    sendBtn.textContent = "Send";
    const sigIntBtn = document.createElement("button");
    sigIntBtn.type = "button";
    sigIntBtn.className = "btn secondary sm";
    sigIntBtn.textContent = "Ctrl+C";
    form.append(input, sendBtn, sigIntBtn);

    card.append(head, viewport, form);
    region.append(card);

    let disposed = false;
    let ws = null;
    let rawMode = false;
    let lastCols = 0;
    let lastRows = 0;

    function setConnState(state, label) {
      statusTag.textContent = label || state;
      if (state === "connected") {
        dot.className = "live-dot";
        statusTag.className = "tag live";
      } else if (state === "connecting") {
        dot.className = "live-dot warn";
        statusTag.className = "tag warn";
      } else if (state === "error") {
        dot.className = "live-dot danger";
        statusTag.className = "tag danger";
      } else {
        dot.className = "live-dot off";
        statusTag.className = "tag";
      }
    }

    function appendOutput(chunk) {
      const clean = stripAnsi(chunk);
      if (!clean) return;
      const nearBottom =
        viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 32;
      let next = viewport.textContent + clean;
      if (next.length > MAX_BUFFER_CHARS) {
        next = next.slice(-MAX_BUFFER_CHARS);
      }
      viewport.textContent = next;
      if (nearBottom) {
        viewport.scrollTop = viewport.scrollHeight;
      }
    }

    function sendFrame(frame) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(frame));
      return true;
    }

    function sendResize() {
      const width = viewport.clientWidth || 640;
      const height = viewport.clientHeight || 320;
      const cols = Math.max(20, Math.floor((width - 20) / 7.4));
      const rows = Math.max(8, Math.floor((height - 16) / 17.5));
      if (cols === lastCols && rows === lastRows) return;
      lastCols = cols;
      lastRows = rows;
      sendFrame({ type: "resize", cols, rows });
    }

    function connect() {
      if (disposed) return;
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
      setConnState("connecting", "connecting");
      let socket;
      try {
        socket = new WebSocket(wsUrl);
      } catch (err) {
        setConnState("error", "unavailable");
        appendOutput(`\n[terminal error: ${err.message}]\n`);
        return;
      }
      ws = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) return;
        setConnState("connected", "connected");
        lastCols = 0;
        lastRows = 0;
        sendResize();
      };

      socket.onmessage = (event) => {
        if (disposed || ws !== socket) return;
        const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
        try {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            if (parsed.type === "output" && typeof parsed.data === "string") {
              appendOutput(parsed.data);
              return;
            }
            if (parsed.type === "exit") {
              appendOutput(
                `\n[process exited${parsed.code !== undefined ? `: ${parsed.code}` : ""}]\n`,
              );
              return;
            }
            if (parsed.type === "error") {
              appendOutput(`\n[error: ${parsed.message || parsed.error || "unknown"}]\n`);
              return;
            }
          }
        } catch {
          // Fall through to raw text frame
        }
        appendOutput(raw);
      };

      socket.onerror = () => {
        if (disposed || ws !== socket) return;
        setConnState("error", "disconnected");
      };

      socket.onclose = () => {
        if (disposed || ws !== socket) return;
        setConnState("disconnected", "disconnected");
      };
    }

    viewport.addEventListener("keydown", (e) => {
      if (!rawMode) return;
      const seq = keyEventToTerminalSequence(e);
      if (seq !== null) {
        e.preventDefault();
        sendFrame({ type: "input", data: seq });
      }
    });

    rawBtn.onclick = () => {
      rawMode = !rawMode;
      rawBtn.setAttribute("aria-pressed", String(rawMode));
      rawBtn.className = rawMode ? "btn primary sm" : "btn ghost sm";
      if (rawMode) viewport.focus();
    };

    piBtn.onclick = () => {
      sendFrame({ type: "input", data: "pi\r" });
    };

    clearBtn.onclick = () => {
      viewport.textContent = "";
    };

    reconnectBtn.onclick = () => {
      connect();
    };

    sigIntBtn.onclick = () => {
      sendFrame({ type: "input", data: "\x03" });
    };

    form.onsubmit = (e) => {
      e.preventDefault();
      const val = input.value;
      if (sendFrame({ type: "input", data: `${val}\r` })) {
        input.value = "";
      }
    };

    let resizeObserver = null;
    if (typeof ResizeObserver === "function") {
      resizeObserver = new ResizeObserver(() => sendResize());
      resizeObserver.observe(viewport);
    }

    connect();

    return () => {
      disposed = true;
      resizeObserver?.disconnect();
      if (ws) {
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
      card.remove();
    };
  },
};
