/**
 * Custom Substrate component: `classifier-beats` (right pane)
 *
 * Classifier-first replacement for the legacy spec-distill `beats` panel:
 *   - Session Pulse header with overall state, active auto-title, and SVG health strip
 *   - Beat timeline list with status pills, quality dots, and topic-shift badges
 *   - Calibrated probability breakdown for the selected beat
 *   - Optional free-form System 2 side question per beat (no spec-distill)
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, children = []) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (typeof child === "string") el.append(document.createTextNode(child));
    else if (child) el.append(child);
  }
  return el;
}

const STYLE_CSS = `
.umw-cb-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding: 14px 16px;
}
.umw-cb-pulse {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-cb-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-cb-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-cb-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 210px;
  overflow-y: auto;
}
.umw-cb-beat-btn {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  text-align: left;
}
.umw-cb-beat-btn:hover {
  background: var(--bg-subtle);
}
.umw-cb-beat-btn[aria-selected="true"] {
  border-color: var(--ink);
  box-shadow: inset 3px 0 0 var(--ink);
}
.umw-cb-prompt {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.umw-cb-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
}
.umw-cb-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
}
.umw-cb-bars {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.umw-cb-bar-row {
  display: grid;
  grid-template-columns: 126px 1fr 42px;
  align-items: center;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-2);
}
.umw-cb-bar-track {
  height: 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  overflow: hidden;
}
.umw-cb-bar-fill {
  height: 100%;
  transition: width 160ms ease;
}
.umw-cb-qa-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-cb-qa-item {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  font-size: 12.5px;
}
.umw-cb-form {
  display: flex;
  gap: 6px;
}
.umw-cb-form .input {
  flex: 1;
  min-width: 0;
  padding: 6px 10px;
  font-size: 12.5px;
}
.umw-cb-err-banner {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid #fca5a5;
  background: #fef2f2;
  color: #991b1b;
  font-size: 12px;
  line-height: 1.4;
  word-break: break-word;
}
`;

function qualityColor(q) {
  if (q === "satisfied") return "#10b981";
  if (q === "partial") return "#f59e0b";
  if (q === "needs_work") return "#ef4444";
  return "#94a3b8";
}

function statusPillText(ts) {
  if (ts === "finished") return "Finished";
  if (ts === "waiting_on_user") return "Waiting on you";
  if (ts === "waiting_on_agent") return "Waiting on agent";
  return "Running";
}

function statusPillClass(ts) {
  if (ts === "finished") return "tag live";
  if (ts === "waiting_on_user") return "tag warn";
  if (ts === "waiting_on_agent") return "tag info";
  return "tag";
}

export default {
  name: "classifier-beats",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "shell-card umw-cb-wrap";
    root.dataset.component = "custom:classifier-beats";
    root.dataset.zone = "right";
    root.dataset.order = "10";
    root.dataset.title = "Classifier Beats";

    const headRow = document.createElement("div");
    headRow.className = "umw-cb-row";
    const hLeft = document.createElement("div");
    hLeft.className = "umw-cb-tags";
    const hTitle = document.createElement("strong");
    hTitle.textContent = "Classifier Beats";
    const clfTag = document.createElement("span");
    clfTag.className = "tag info mono";
    clfTag.textContent = "pi classify";
    hLeft.append(hTitle, clfTag);

    const headRight = document.createElement("div");
    headRight.className = "umw-cb-tags";
    const newThreadBtn = document.createElement("button");
    newThreadBtn.type = "button";
    newThreadBtn.className = "btn secondary sm";
    newThreadBtn.textContent = "New thread";
    const classifyAllBtn = document.createElement("button");
    classifyAllBtn.type = "button";
    classifyAllBtn.className = "btn primary sm";
    classifyAllBtn.textContent = "Classify All";
    headRight.append(newThreadBtn, classifyAllBtn);
    headRow.append(hLeft, headRight);

    const pulseBox = document.createElement("div");
    pulseBox.className = "umw-cb-pulse";
    const pulseTop = document.createElement("div");
    pulseTop.className = "umw-cb-row";
    const pulseTopic = document.createElement("strong");
    pulseTopic.textContent = "Live Conversation";
    const pulseStatus = document.createElement("span");
    pulseStatus.className = "tag";
    pulseStatus.textContent = "idle";
    pulseTop.append(pulseTopic, pulseStatus);

    const pulseMeta = document.createElement("div");
    pulseMeta.style.cssText = "font-family:var(--font-mono);font-size:11px;color:var(--ink-3);";
    const svgStripWrap = document.createElement("div");
    pulseBox.append(pulseTop, pulseMeta, svgStripWrap);

    const beatListEl = document.createElement("div");
    beatListEl.className = "umw-cb-list";

    const detailBox = document.createElement("div");
    detailBox.className = "umw-cb-detail";

    root.append(headRow, pulseBox, beatListEl, detailBox);
    region.append(root);

    let disposed = false;
    let pollTimer = null;
    let classifyAbort = null;
    let mode = "live";
    let sessionId = "root";
    let sessionMeta = null;
    let beats = [];
    let selectedIndex = null;
    let busyClassify = false;
    let askingBeat = false;
    let errorMsg = "";
    let liveError = "";

    function broadcast() {
      window.dispatchEvent(
        new CustomEvent("lab39:beats-updated", {
          detail: {
            mode,
            session: sessionMeta,
            beats,
            selectedBeatIndex: selectedIndex,
          },
        }),
      );
    }

    function addBarRow(container, label, p, color) {
      const row = document.createElement("div");
      row.className = "umw-cb-bar-row";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      const track = document.createElement("div");
      track.className = "umw-cb-bar-track";
      const fill = document.createElement("div");
      fill.className = "umw-cb-bar-fill";
      fill.style.width = `${Math.round((p || 0) * 100)}%`;
      fill.style.background = color;
      track.append(fill);
      const pct = document.createElement("span");
      pct.textContent = `${Math.round((p || 0) * 100)}%`;
      row.append(lbl, track, pct);
      container.append(row);
    }

    function renderSvgStrip() {
      if (!beats.length) {
        svgStripWrap.replaceChildren();
        return;
      }
      const W = 380;
      const H = 28;
      const n = beats.length;
      const gap = 4;
      const slotW = Math.max(8, (W - gap * (n - 1)) / n);
      const nodes = [];

      beats.forEach((b, i) => {
        const x = i * (slotW + gap);
        const clf = b.classification;
        if (clf && clf.topicShift >= 0.5 && i > 0) {
          nodes.push(
            svgEl("line", {
              x1: (x - gap / 2).toFixed(1),
              y1: 0,
              x2: (x - gap / 2).toFixed(1),
              y2: H,
              stroke: "#7c3aed",
              "stroke-width": 2,
            }),
          );
        }
        const rect = svgEl("rect", {
          x: x.toFixed(1),
          y: 4,
          width: slotW.toFixed(1),
          height: 16,
          rx: 3,
          fill: b.error ? "#ef4444" : clf ? qualityColor(clf.quality) : "#cbd5e1",
          stroke: b.index === selectedIndex ? "#0f172a" : "none",
          "stroke-width": b.index === selectedIndex ? 2 : 0,
          style: "cursor:pointer;",
        });
        rect.addEventListener("click", () => {
          selectedIndex = b.index;
          render();
          window.dispatchEvent(new CustomEvent("lab39:focus-beat", { detail: { beatIndex: b.index } }));
        });
        nodes.push(rect);

        if (clf && clf.hasOpenLoops >= 0.5) {
          nodes.push(
            svgEl("circle", {
              cx: (x + slotW / 2).toFixed(1),
              cy: 24,
              r: 2.5,
              fill: "#f59e0b",
            }),
          );
        }
      });

      svgStripWrap.replaceChildren(
        svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: "28" }, nodes),
      );
    }

    function renderDetail() {
      const cur = beats.find((b) => b.index === selectedIndex);
      if (!cur) {
        const note = document.createElement("div");
        note.className = "note";
        note.textContent = beats.length
          ? "Click a beat above to inspect its classifier probabilities."
          : mode === "live"
            ? "Send a message in chat to see automatic real-time beat classification."
            : "Select a session in the left rail to view its beats.";
        detailBox.replaceChildren(note);
        return;
      }

      const dHead = document.createElement("div");
      dHead.className = "umw-cb-row";
      const dTitle = document.createElement("strong");
      dTitle.textContent = cur.title
        ? `Beat #${cur.index} · ${cur.title}`
        : `Beat #${cur.index}`;
      const reBtn = document.createElement("button");
      reBtn.type = "button";
      reBtn.className = "btn ghost sm";
      reBtn.textContent = busyClassify ? "Classifying…" : "Re-classify beat";
      reBtn.disabled = busyClassify || cur.status !== "finished";
      reBtn.onclick = () => void runClassify([cur.index], true);
      dHead.append(dTitle, reBtn);

      const children = [dHead];

      if (cur.error || (mode === "live" && liveError)) {
        const errBanner = document.createElement("div");
        errBanner.className = "umw-cb-err-banner";
        errBanner.textContent = `Turn error: ${cur.error || liveError}`;
        children.push(errBanner);
      }

      if (cur.classification) {
        const c = cur.classification;
        const latencyMeta = document.createElement("div");
        latencyMeta.style.cssText = "font-family:var(--font-mono);font-size:11px;color:var(--ink-3);";
        latencyMeta.textContent = `${c.backend} · ${c.durationMs}ms`;
        children.push(latencyMeta);

        const bars = document.createElement("div");
        bars.className = "umw-cb-bars";
        addBarRow(bars, "turn: finished", c.turnStatusProbs.finished, "#10b981");
        addBarRow(bars, "turn: wait_user", c.turnStatusProbs.waiting_on_user, "#f59e0b");
        addBarRow(bars, "turn: wait_agent", c.turnStatusProbs.waiting_on_agent, "#3b82f6");
        addBarRow(bars, "quality: satisfied", c.qualityProbs.satisfied, "#10b981");
        addBarRow(bars, "quality: partial", c.qualityProbs.partial, "#f59e0b");
        addBarRow(bars, "topic_shift", c.topicShift, "#7c3aed");
        addBarRow(bars, "has_open_loops", c.hasOpenLoops, "#f97316");
        children.push(bars);
      } else {
        const pending = document.createElement("div");
        pending.className = "note";
        pending.textContent =
          cur.status === "running"
            ? "Beat still running — auto-classifies as soon as the turn finishes."
            : "Not classified yet. Click Classify All or Re-classify beat.";
        children.push(pending);
      }

      if (cur.qa?.length) {
        const qaList = document.createElement("div");
        qaList.className = "umw-cb-qa-list";
        for (const item of cur.qa) {
          const box = document.createElement("div");
          box.className = "umw-cb-qa-item";
          const qLine = document.createElement("div");
          qLine.style.cssText = "font-size:11px;color:var(--ink-3);margin-bottom:4px;font-weight:600;";
          qLine.textContent = `Q: ${item.question} (${item.durationMs}ms)`;
          const aLine = document.createElement("div");
          aLine.append(renderMarkdown(item.answer));
          box.append(qLine, aLine);
          qaList.append(box);
        }
        children.push(qaList);
      }

      const form = document.createElement("form");
      form.className = "umw-cb-form";
      const input = document.createElement("input");
      input.type = "text";
      input.className = "input";
      input.placeholder = `Optional side question about beat #${cur.index}…`;
      const askBtn = document.createElement("button");
      askBtn.type = "submit";
      askBtn.className = "btn secondary sm";
      askBtn.textContent = askingBeat ? "Asking…" : "Ask";
      askBtn.disabled = askingBeat || cur.status !== "finished";
      form.onsubmit = async (e) => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q || askingBeat) return;
        askingBeat = true;
        renderDetail();
        try {
          const res = await fetch(apiUrl("/api/clf-beats/ask"), {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              source: mode,
              sessionId,
              beatIndex: cur.index,
              question: q,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
          cur.qa = data.qa ?? [];
          input.value = "";
        } catch (err) {
          errorMsg = err?.message || "Ask failed";
        } finally {
          askingBeat = false;
          render();
        }
      };
      form.append(input, askBtn);
      children.push(form);

      detailBox.replaceChildren(...children);
    }

    function render() {
      const last = beats.at(-1);
      const lastClf = last?.classification;
      const latestTitle = [...beats].reverse().find((b) => b.title)?.title;
      const topicShifts = beats.filter((b) => (b.classification?.topicShift ?? 0) >= 0.5).length;
      const openLoops = beats.filter((b) => (b.classification?.hasOpenLoops ?? 0) >= 0.5).length;

      pulseTopic.textContent =
        latestTitle ||
        sessionMeta?.title ||
        (mode === "live" ? "Live Conversation" : "Historical Session");
      pulseStatus.className = last?.status === "running"
        ? "tag info"
        : statusPillClass(lastClf?.turnStatus);
      pulseStatus.textContent = last?.status === "running"
        ? "Running…"
        : lastClf
          ? statusPillText(lastClf.turnStatus)
          : `${beats.length} beat${beats.length === 1 ? "" : "s"}`;

      const unclfCount = beats.filter((b) => b.status === "finished" && !b.classification).length;
      classifyAllBtn.disabled = busyClassify || unclfCount === 0;
      classifyAllBtn.textContent = busyClassify
        ? "Classifying…"
        : unclfCount > 0
          ? `Classify All (${unclfCount})`
          : "All Classified";

      pulseMeta.textContent = errorMsg
        ? errorMsg
        : `${beats.length} beat${beats.length === 1 ? "" : "s"} · ${topicShifts} topic shift${topicShifts === 1 ? "" : "s"} · ${openLoops} open loop${openLoops === 1 ? "" : "s"}`;

      renderSvgStrip();

      if (!beats.length) {
        const empty = document.createElement("div");
        empty.className = "note";
        empty.textContent = "No beats yet.";
        beatListEl.replaceChildren(empty);
      } else {
        beatListEl.replaceChildren(
          ...beats.map((b) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "umw-cb-beat-btn";
            btn.setAttribute("aria-selected", String(b.index === selectedIndex));

            const dot = document.createElement("span");
            dot.className = "umw-cb-dot";
            dot.style.background = b.error
              ? "#ef4444"
              : b.classification
                ? qualityColor(b.classification.quality)
                : "#cbd5e1";

            const idxEl = document.createElement("span");
            idxEl.className = "tag mono";
            idxEl.style.cssText = "padding:1px 5px;font-size:10px;";
            idxEl.textContent = `#${b.index}`;

            const promptEl = document.createElement("span");
            promptEl.className = "umw-cb-prompt";
            promptEl.textContent = b.prompt || "(empty)";

            btn.append(dot, idxEl, promptEl);

            if (b.error) {
              const errTag = document.createElement("span");
              errTag.className = "tag danger";
              errTag.style.cssText = "padding:1px 5px;font-size:10px;";
              errTag.textContent = "error";
              btn.append(errTag);
            }

            if (b.classification && b.classification.topicShift >= 0.5) {
              const shiftTag = document.createElement("span");
              shiftTag.className = "tag";
              shiftTag.style.cssText = "padding:1px 5px;font-size:10px;color:#6d28d9;border-color:#c4b5fd;";
              shiftTag.textContent = "shift";
              btn.append(shiftTag);
            }

            const stTag = document.createElement("span");
            stTag.className = "tag mono";
            stTag.style.cssText = "padding:1px 5px;font-size:10px;";
            stTag.textContent = b.status === "running"
              ? "running"
              : b.classification
                ? b.classification.turnStatus.replace("waiting_on_", "wait:")
                : `${b.toolCalls}t`;
            btn.append(stTag);

            btn.onclick = () => {
              selectedIndex = b.index;
              render();
              window.dispatchEvent(new CustomEvent("lab39:focus-beat", { detail: { beatIndex: b.index } }));
            };
            return btn;
          }),
        );
      }

      renderDetail();
      broadcast();
    }

    async function runClassify(beatIndices, force = false) {
      if (busyClassify) return;
      classifyAbort?.abort();
      classifyAbort = new AbortController();
      busyClassify = true;
      errorMsg = "";
      render();
      try {
        const res = await fetch(apiUrl("/api/clf-beats/classify"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            source: mode,
            sessionId,
            includeTitle: true,
            force,
            ...(beatIndices ? { beatIndices } : {}),
          }),
          signal: classifyAbort.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (!disposed && Array.isArray(data.beats)) {
          beats = data.beats;
        }
      } catch (err) {
        if (err?.name !== "AbortError" && !disposed) {
          errorMsg = err?.message || "Classification failed";
        }
      } finally {
        if (!disposed) {
          busyClassify = false;
          render();
        }
      }
    }

    async function loadConfig() {
      try {
        const res = await fetch(apiUrl("/api/clf-beats/config"));
        if (!res.ok) return;
        const cfg = await res.json();
        if (!disposed && cfg.classifier?.model) {
          clfTag.textContent = cfg.classifier.model;
        }
      } catch {
        // Non-fatal
      }
    }

    async function pollLive() {
      if (disposed || mode !== "live") return;
      try {
        const res = await fetch(apiUrl("/api/clf-beats/live"));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (disposed || mode !== "live") return;
        sessionId = String(data.conversationId ?? "root");
        beats = Array.isArray(data.beats) ? data.beats : [];
        liveError = data.lastError ? String(data.lastError) : "";
        if (selectedIndex == null || !beats.some((b) => b.index === selectedIndex)) {
          selectedIndex = beats.at(-1)?.index ?? null;
        }
        errorMsg = "";
        render();
      } catch (err) {
        if (!disposed && mode === "live") {
          errorMsg = err?.message || "Poll failed";
          render();
        }
      } finally {
        if (!disposed && mode === "live") {
          clearTimeout(pollTimer);
          pollTimer = setTimeout(() => void pollLive(), 2000);
        }
      }
    }

    async function loadHistory(src, id, title) {
      clearTimeout(pollTimer);
      mode = src;
      sessionId = id;
      liveError = "";
      sessionMeta = { id, source: src, title };
      beats = [];
      selectedIndex = null;
      errorMsg = "";
      render();
      try {
        const params = new URLSearchParams({ source: src, sessionId: id });
        const res = await fetch(apiUrl(`/api/clf-beats/history?${params.toString()}`));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (disposed) return;
        sessionMeta = data.session ?? sessionMeta;
        beats = Array.isArray(data.beats) ? data.beats : [];
        selectedIndex = beats[0]?.index ?? null;
        render();
        if (beats.some((b) => b.status === "finished" && !b.classification)) {
          void runClassify(undefined, false);
        }
      } catch (err) {
        if (!disposed) {
          errorMsg = err?.message || "History load failed";
          render();
        }
      }
    }

    classifyAllBtn.onclick = () => void runClassify(undefined, false);
    newThreadBtn.onclick = async () => {
      try {
        await fetch(apiUrl("/api/chat/new"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        mode = "live";
        sessionMeta = null;
        selectedIndex = null;
        liveError = "";
        errorMsg = "";
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
        void pollLive();
      } catch (err) {
        errorMsg = err?.message || "Failed to start new thread";
        render();
      }
    };

    const onSelectSession = (ev) => {
      const detail = ev?.detail;
      if (!detail) return;
      if (detail.mode === "live") {
        mode = "live";
        sessionMeta = null;
        selectedIndex = null;
        void pollLive();
      } else if (detail.mode === "history" && detail.source && detail.sessionId) {
        void loadHistory(detail.source, detail.sessionId, detail.title);
      }
    };

    const onSelectBeat = (ev) => {
      const idx = ev?.detail?.beatIndex;
      if (typeof idx === "number") {
        selectedIndex = idx;
        render();
      }
    };

    window.addEventListener("lab39:select-session", onSelectSession);
    window.addEventListener("lab39:select-beat", onSelectBeat);

    void loadConfig();
    void pollLive();

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      classifyAbort?.abort();
      window.removeEventListener("lab39:select-session", onSelectSession);
      window.removeEventListener("lab39:select-beat", onSelectBeat);
      root.remove();
      style.remove();
    };
  },
};
