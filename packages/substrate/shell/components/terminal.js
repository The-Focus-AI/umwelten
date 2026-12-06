/**
 * Umwelten Shell built-in component: `terminal`
 *
 * Full xterm.js WebSocket PTY terminal panel with multi-session tabs connecting to
 * `ws(s)://.../api/terminal` (resolved relative to `shell:base` `../api/terminal`).
 */

import { serviceKey } from "../substrate/index.js";
import {
  Terminal,
  FitAddon,
  WebLinksAddon,
  Unicode11Addon,
  ClipboardAddon,
} from "../vendor/xterm.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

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

function ensureXtermCss(base) {
  if (document.querySelector('link[data-umw-xterm-css="true"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.dataset.umwXtermCss = "true";
  link.href = new URL("./vendor/xterm.css", base).href;
  document.head.append(link);
}

const SAFE_CLIPBOARD_PROVIDER = {
  async readText(selection) {
    if (selection !== "c" || !navigator.clipboard?.readText) return "";
    try {
      return await navigator.clipboard.readText();
    } catch {
      return "";
    }
  },
  async writeText(selection, text) {
    if (selection !== "c" || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore permission errors
    }
  },
};

function dotClassForState(state) {
  if (state === "connected") return "live-dot";
  if (state === "connecting") return "live-dot warn";
  if (state === "error") return "live-dot danger";
  return "live-dot off";
}

function tagClassForState(state) {
  if (state === "connected") return "tag live";
  if (state === "connecting") return "tag warn";
  if (state === "error") return "tag danger";
  return "tag";
}

export default {
  name: "terminal",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    ensureXtermCss(base);

    const baseHttpUrl = new URL("../api/terminal", base);
    baseHttpUrl.protocol = baseHttpUrl.protocol === "https:" ? "wss:" : "ws:";

    const card = document.createElement("section");
    card.className = "shell-card umw-term";
    card.dataset.component = "terminal";
    card.dataset.fill = "true";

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
    const dimsEl = document.createElement("span");
    dimsEl.className = "umw-term-dims";
    dimsEl.textContent = "80×24";
    titleWrap.append(dot, heading, statusTag, dimsEl);

    const actions = document.createElement("div");
    actions.className = "umw-term-actions";
    const piBtn = document.createElement("button");
    piBtn.type = "button";
    piBtn.className = "btn secondary sm";
    piBtn.textContent = "Launch pi";
    const sigIntBtn = document.createElement("button");
    sigIntBtn.type = "button";
    sigIntBtn.className = "btn ghost sm";
    sigIntBtn.textContent = "Ctrl+C";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn ghost sm";
    clearBtn.textContent = "Clear";
    const reconnectBtn = document.createElement("button");
    reconnectBtn.type = "button";
    reconnectBtn.className = "btn secondary sm";
    reconnectBtn.textContent = "Reconnect";
    actions.append(piBtn, sigIntBtn, clearBtn, reconnectBtn);
    head.append(titleWrap, actions);

    const tabsBar = document.createElement("div");
    tabsBar.className = "umw-term-tabs";
    tabsBar.setAttribute("role", "tablist");
    tabsBar.setAttribute("aria-label", "Terminal sessions");

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "umw-term-new";
    newBtn.dataset.termNew = "true";
    newBtn.title = "Open a new terminal session";
    newBtn.textContent = "+ New";
    tabsBar.append(newBtn);

    const stage = document.createElement("div");
    stage.className = "umw-term-stage";

    card.append(head, tabsBar, stage);
    region.append(card);

    let disposed = false;
    let sessionSeq = 0;
    let activeId = 0;
    const sessions = [];

    function getActiveSession() {
      return sessions.find((s) => s.id === activeId) ?? sessions[0] ?? null;
    }

    function syncHeader(session) {
      if (!session) return;
      dot.className = dotClassForState(session.state);
      statusTag.className = tagClassForState(session.state);
      statusTag.textContent = session.labelState || session.state;
      dimsEl.textContent = `${session.term.cols}×${session.term.rows}`;
    }

    function activateSession(id, focus = true) {
      const target = sessions.find((s) => s.id === id);
      if (!target) return;
      activeId = id;
      for (const s of sessions) {
        const isActive = s.id === id;
        s.viewport.hidden = !isActive;
        s.tabWrap.dataset.active = String(isActive);
        s.tabBtn.setAttribute("aria-selected", String(isActive));
      }
      syncHeader(target);
      target.scheduleFit();
      if (focus) {
        target.term.focus();
      }
    }

    function closeSession(id) {
      const idx = sessions.findIndex((s) => s.id === id);
      if (idx === -1) return;
      const [removed] = sessions.splice(idx, 1);
      removed.dispose();
      if (sessions.length === 0) {
        const fresh = createSession();
        activateSession(fresh.id, true);
      } else if (activeId === id) {
        const next = sessions[Math.min(idx, sessions.length - 1)];
        activateSession(next.id, true);
      }
    }

    function createSession() {
      const id = ++sessionSeq;
      const label = `Shell ${id}`;

      const tabWrap = document.createElement("div");
      tabWrap.className = "umw-term-tab";
      tabWrap.dataset.sessionId = String(id);
      tabWrap.dataset.active = "false";

      const tabBtn = document.createElement("button");
      tabBtn.type = "button";
      tabBtn.className = "umw-term-tab-btn";
      tabBtn.setAttribute("role", "tab");
      tabBtn.setAttribute("aria-selected", "false");
      const tabDot = document.createElement("span");
      tabDot.className = "live-dot off";
      const tabText = document.createElement("span");
      tabText.textContent = label;
      tabBtn.append(tabDot, tabText);

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "umw-term-tab-close";
      closeBtn.setAttribute("aria-label", `Close ${label}`);
      closeBtn.title = `Close ${label}`;
      closeBtn.textContent = "×";

      tabWrap.append(tabBtn, closeBtn);
      tabsBar.insertBefore(tabWrap, newBtn);

      const viewport = document.createElement("div");
      viewport.className = "umw-term-out";
      viewport.setAttribute("aria-label", label);
      viewport.hidden = true;
      stage.append(viewport);

      const term = new Terminal({
        allowProposedApi: true,
        cursorBlink: true,
        cursorStyle: "block",
        fontFamily: '"Geist Mono", ui-monospace, "SF Mono", Menlo, Monaco, Consolas, monospace',
        fontSize: 13,
        lineHeight: 1.25,
        scrollback: 10000,
        convertEol: false,
        macOptionIsMeta: true,
        macOptionClickForcesSelection: true,
        rightClickSelectsWord: true,
        drawBoldTextInBrightColors: true,
        scrollOnUserInput: true,
        theme: {
          background: "#0e1116",
          foreground: "#e6edf3",
          cursor: "#f2b33d",
          cursorAccent: "#0e1116",
          selectionBackground: "rgba(242, 179, 61, 0.28)",
          black: "#1b1f24",
          red: "#ff7b72",
          green: "#3fb950",
          yellow: "#d29922",
          blue: "#58a6ff",
          magenta: "#bc8cff",
          cyan: "#39c5cf",
          white: "#b1bac4",
          brightBlack: "#6e7681",
          brightRed: "#ffa198",
          brightGreen: "#56d364",
          brightYellow: "#e3b341",
          brightBlue: "#79c0ff",
          brightMagenta: "#d2a8ff",
          brightCyan: "#56d4dd",
          brightWhite: "#f0f6fc",
        },
      });

      const fitAddon = new FitAddon();
      const webLinksAddon = new WebLinksAddon((event, uri) => {
        if (event) event.preventDefault();
        window.open(uri, "_blank", "noopener,noreferrer");
      });
      const unicode11Addon = new Unicode11Addon();
      const clipboardAddon = new ClipboardAddon(undefined, SAFE_CLIPBOARD_PROVIDER);

      term.loadAddon(fitAddon);
      term.loadAddon(webLinksAddon);
      term.loadAddon(unicode11Addon);
      term.unicode.activeVersion = "11";
      term.loadAddon(clipboardAddon);
      term.open(viewport);

      let sessionDisposed = false;
      let ws = null;
      let fitRaf = 0;
      let lastSentCols = 0;
      let lastSentRows = 0;

      const session = {
        id,
        label,
        tabWrap,
        tabBtn,
        viewport,
        term,
        state: "connecting",
        labelState: "connecting",
        sendFrame(frame) {
          if (!ws || ws.readyState !== WebSocket.OPEN) return false;
          ws.send(JSON.stringify(frame));
          return true;
        },
        scheduleFit,
        reconnect() {
          term.reset();
          connect();
        },
        dispose() {
          sessionDisposed = true;
          if (fitRaf) {
            cancelAnimationFrame(fitRaf);
            fitRaf = 0;
          }
          viewport.removeEventListener("pointerdown", onPointerDown);
          resizeObserver?.disconnect();
          intersectionObserver?.disconnect();
          dataSub.dispose();
          binarySub.dispose();
          resizeSub.dispose();
          if (ws) {
            try {
              ws.close();
            } catch {
              // ignore
            }
            ws = null;
          }
          term.dispose();
          viewport.remove();
          tabWrap.remove();
        },
      };

      function setConnState(state, text) {
        session.state = state;
        session.labelState = text || state;
        tabDot.className = dotClassForState(state);
        if (session.id === activeId) {
          syncHeader(session);
        }
      }

      function sendResize(cols, rows) {
        if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 2 || rows < 1) return;
        if (cols === lastSentCols && rows === lastSentRows) return;
        if (session.sendFrame({ type: "resize", cols, rows })) {
          lastSentCols = cols;
          lastSentRows = rows;
        }
      }

      function performFit() {
        if (disposed || sessionDisposed || viewport.hidden) return;
        if (viewport.clientWidth < 40 || viewport.clientHeight < 40) return;
        try {
          fitAddon.fit();
        } catch {
          // ignore layout edge cases while hidden
        }
        if (session.id === activeId) {
          dimsEl.textContent = `${term.cols}×${term.rows}`;
        }
        sendResize(term.cols, term.rows);
      }

      function scheduleFit() {
        if (disposed || sessionDisposed || fitRaf) return;
        fitRaf = requestAnimationFrame(() => {
          fitRaf = 0;
          performFit();
        });
      }

      const isMac = /mac/i.test(navigator.platform || navigator.userAgent || "");
      term.attachCustomKeyEventHandler((ev) => {
        if (ev.type !== "keydown") return true;
        const key = ev.key.toLowerCase();

        const copyMatch = isMac
          ? ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "c"
          : ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "c";
        if (copyMatch && term.hasSelection()) {
          navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
          return false;
        }

        const pasteMatch = isMac
          ? ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "v"
          : ev.ctrlKey && ev.shiftKey && !ev.metaKey && !ev.altKey && key === "v";
        if (pasteMatch) {
          return false;
        }

        if (isMac && ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && key === "k") {
          term.clear();
          return false;
        }

        if (ev.key === "Enter" && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
          session.sendFrame({ type: "input", data: "\x1b\r" });
          return false;
        }

        return true;
      });

      const dataSub = term.onData((data) => {
        session.sendFrame({ type: "input", data });
      });

      const binarySub = term.onBinary((data) => {
        session.sendFrame({ type: "input", data });
      });

      const resizeSub = term.onResize(({ cols, rows }) => {
        if (session.id === activeId) {
          dimsEl.textContent = `${cols}×${rows}`;
        }
        sendResize(cols, rows);
      });

      const onPointerDown = () => {
        term.focus();
      };
      viewport.addEventListener("pointerdown", onPointerDown);

      function connect() {
        if (disposed || sessionDisposed) return;
        if (ws) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          ws = null;
        }

        performFit();

        const wsUrl = new URL(baseHttpUrl.href);
        wsUrl.searchParams.set("cols", String(term.cols));
        wsUrl.searchParams.set("rows", String(term.rows));

        setConnState("connecting", "connecting");
        let socket;
        try {
          socket = new WebSocket(wsUrl.href);
        } catch (err) {
          setConnState("error", "unavailable");
          term.write(`\r\n\x1b[31m[terminal error: ${err.message}]\x1b[0m\r\n`);
          return;
        }
        ws = socket;

        socket.onopen = () => {
          if (disposed || sessionDisposed || ws !== socket) return;
          setConnState("connected", "connected");
          lastSentCols = 0;
          lastSentRows = 0;
          scheduleFit();
          sendResize(term.cols, term.rows);
        };

        socket.onmessage = (event) => {
          if (disposed || sessionDisposed || ws !== socket) return;
          const raw = typeof event.data === "string" ? event.data : String(event.data ?? "");
          try {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") {
              if (parsed.type === "output" && typeof parsed.data === "string") {
                term.write(parsed.data);
                return;
              }
              if (parsed.type === "ready") {
                term.options.convertEol = parsed.pty === false;
                if (session.id === activeId) {
                  dimsEl.textContent = `${term.cols}×${term.rows}`;
                }
                return;
              }
              if (parsed.type === "exit") {
                setConnState("disconnected", "exited");
                term.write(
                  `\r\n\x1b[2m[process exited${parsed.code !== undefined && parsed.code !== null ? `: ${parsed.code}` : ""}]\x1b[0m\r\n`,
                );
                return;
              }
              if (parsed.type === "error") {
                term.write(`\r\n\x1b[31m[error: ${parsed.message || parsed.error || "unknown"}]\x1b[0m\r\n`);
                return;
              }
            }
          } catch {
            // Fall through to raw text frame
          }
          term.write(raw);
        };

        socket.onerror = () => {
          if (disposed || sessionDisposed || ws !== socket) return;
          setConnState("error", "disconnected");
        };

        socket.onclose = () => {
          if (disposed || sessionDisposed || ws !== socket) return;
          if (session.labelState !== "exited") {
            setConnState("disconnected", "disconnected");
          }
        };
      }

      tabBtn.onclick = () => {
        activateSession(id, true);
      };
      tabBtn.onauxclick = (e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeSession(id);
        }
      };
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeSession(id);
      };

      let resizeObserver = null;
      if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(() => scheduleFit());
        resizeObserver.observe(viewport);
      }

      let intersectionObserver = null;
      if (typeof IntersectionObserver === "function") {
        intersectionObserver = new IntersectionObserver((entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) scheduleFit();
          }
        });
        intersectionObserver.observe(viewport);
      }

      sessions.push(session);
      connect();
      return session;
    }

    newBtn.onclick = () => {
      const created = createSession();
      activateSession(created.id, true);
    };

    piBtn.onclick = () => {
      const active = getActiveSession();
      if (!active) return;
      active.sendFrame({ type: "input", data: "pi\r" });
      active.term.focus();
    };

    sigIntBtn.onclick = () => {
      const active = getActiveSession();
      if (!active) return;
      active.sendFrame({ type: "input", data: "\x03" });
      active.term.focus();
    };

    clearBtn.onclick = () => {
      const active = getActiveSession();
      if (!active) return;
      active.term.clear();
      active.term.focus();
    };

    reconnectBtn.onclick = () => {
      const active = getActiveSession();
      if (!active) return;
      active.reconnect();
      active.term.focus();
    };

    document.fonts?.ready?.then(() => getActiveSession()?.scheduleFit()).catch(() => {});

    const first = createSession();
    activateSession(first.id, false);

    return () => {
      disposed = true;
      for (const s of sessions.splice(0)) {
        s.dispose();
      }
      card.remove();
    };
  },
};
