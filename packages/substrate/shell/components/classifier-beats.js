/**
 * Umwelten Shell built-in component: `classifier-beats` (right inspector)
 *
 * System 1 classifier-first lens for conversation turns:
 *   - Synced live to the active Chat thread (`shell:thread-select` / `shell:thread-new` / `shell:thread-refresh`)
 *   - Powered by `/api/clf-beats/{config,live,classify,ask}` (Mycel `/v1/decisions`, `pi classify`, or calibrated heuristic)
 *   - Interactive SVG beat-health & topic-shift strip
 *   - Calibrated probability bars (`turn_status`, `quality`, `topic_shift`, `has_open_loops`)
 *   - Visible error banner + 1-click "New thread" recovery
 *   - Per-beat System 2 side Q&A (`/api/clf-beats/ask`)
 *   - Static/Gallery fixture compatible when `config.beats` is supplied
 *
 * Config: `{ id?, title?, autoTitle?, beats?, lastError?, endpoint?,
 *            classifyEndpoint?, askEndpoint?, newThreadEndpoint?, zone? }`
 * Emits: `shell:beat-select`, `shell:thread-new`, `shell:thread-refresh`
 * Listens: `shell:beat-select`, `shell:thread-select`, `shell:thread-new`, `shell:thread-refresh`
 */
import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";
import {
  SHELL_EVENTS,
  emitShellEvent,
  onShellEvent,
  svgEl,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-cb-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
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
.umw-cb-pulse {
  padding: 12px 14px;
  border-radius: var(--r-md, 10px);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.umw-cb-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-height: 230px;
  overflow-y: auto;
}
.umw-cb-beat-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md, 10px);
  background: var(--surface);
  color: var(--ink);
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
}
.umw-cb-beat-btn:hover { background: var(--bg-subtle); }
.umw-cb-beat-btn[aria-selected="true"] {
  border-color: var(--action);
  box-shadow: inset 3px 0 0 var(--action);
}
.umw-cb-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
}
.umw-cb-prompt {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.umw-cb-detail {
  padding: 12px 14px;
  border-radius: var(--r-md, 10px);
  border: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.umw-cb-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-cb-bar-row {
  display: grid;
  grid-template-columns: 126px 1fr 44px;
  gap: 8px;
  align-items: center;
  font-size: 11.5px;
  font-family: var(--font-mono, monospace);
  color: var(--ink-2);
}
.umw-cb-bar-track {
  height: 7px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  overflow: hidden;
}
.umw-cb-bar-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 160ms ease;
}
.umw-cb-err {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: var(--r-sm, 6px);
  border: 1px solid var(--danger-border, #f85149);
  background: var(--danger-bg, rgba(248, 81, 73, 0.12));
  color: var(--danger, #f85149);
  font-size: 12px;
  font-family: var(--font-mono, monospace);
}
.umw-cb-qa-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-cb-qa-item {
  padding: 8px 10px;
  border-radius: var(--r-sm, 6px);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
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
`;

function qualityColor(q) {
  if (q === "satisfied") return "var(--live, #10b981)";
  if (q === "partial") return "var(--warn, #f59e0b)";
  if (q === "needs_work") return "var(--danger, #ef4444)";
  return "var(--ink-3, #94a3b8)";
}

function statusPillText(ts) {
  if (ts === "finished") return "Finished";
  if (ts === "waiting_on_user") return "Waiting on user";
  if (ts === "waiting_on_agent") return "Waiting on agent";
  return "Unclassified";
}

function statusPillClass(ts) {
  if (ts === "finished") return "tag live";
  if (ts === "waiting_on_user") return "tag warn";
  if (ts === "waiting_on_agent") return "tag info";
  return "tag";
}

function normalizeStaticBeat(b, idx) {
  if (b && b.classification) {
    return {
      ...b,
      status: b.status === "running" ? "running" : "finished",
      qa: Array.isArray(b.qa) ? b.qa : [],
    };
  }
  const scores = b?.scores || {};
  const isOver = Number(scores.isOver ?? (b?.status === "finished" ? 0.91 : 0.14));
  const topicShift = Number(scores.topicShift ?? (b?.topicShift ? 0.89 : 0.09));
  const hasOpenLoops = Number(
    scores.openLoops ?? (b?.error ? 0.95 : b?.status === "finished" ? 0.08 : 0.72),
  );
  const turnStatus =
    b?.status === "waiting_on_user" || b?.status === "waiting_on_agent" || b?.status === "finished"
      ? b.status
      : isOver >= 0.5
        ? "finished"
        : "waiting_on_user";
  const quality =
    b?.quality === "satisfied" || b?.quality === "partial" || b?.quality === "needs_work"
      ? b.quality
      : b?.error
        ? "needs_work"
        : turnStatus === "finished"
          ? "satisfied"
          : "partial";
  return {
    index: b?.index ?? idx + 1,
    key: String(b?.key ?? `static-${b?.index ?? idx + 1}`),
    prompt: b?.prompt || "(turn)",
    answer: b?.answer || "",
    toolCalls: Number(b?.toolCalls ?? 0),
    status: "finished",
    error: b?.error,
    title: b?.title,
    qa: Array.isArray(b?.qa) ? b.qa : [],
    classification: {
      turnStatus,
      turnStatusProbs: {
        finished: turnStatus === "finished" ? Math.max(0.5, isOver) : 0.12,
        waiting_on_user: turnStatus === "waiting_on_user" ? 0.84 : 0.08,
        waiting_on_agent: turnStatus === "waiting_on_agent" ? 0.85 : 0.05,
      },
      topicShift,
      quality,
      qualityProbs: {
        satisfied: quality === "satisfied" ? 0.88 : quality === "partial" ? 0.28 : 0.08,
        partial: quality === "partial" ? 0.64 : 0.1,
        needs_work: quality === "needs_work" ? 0.86 : 0.04,
      },
      hasOpenLoops,
      backend: "fixture",
      durationMs: 12,
    },
  };
}

export default {
  name: "classifier-beats",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "classifier-beats";
    const panelTitle = config?.title || "Beats";
    const isStaticMode = Array.isArray(config?.beats);
    const liveEndpoint = config?.endpoint || "/api/clf-beats/live";
    const classifyEndpoint = config?.classifyEndpoint || "/api/clf-beats/classify";
    const askEndpoint = config?.askEndpoint || (isStaticMode ? "" : "/api/clf-beats/ask");
    const newThreadEndpoint = config?.newThreadEndpoint || "/api/chat/new";
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "shell-card umw-cb-wrap";
    root.dataset.component = id;
    root.dataset.zone = config?.zone || "right";
    root.dataset.title = panelTitle;

    const headRow = document.createElement("div");
    headRow.className = "umw-cb-row";
    const hLeft = document.createElement("div");
    hLeft.className = "umw-cb-tags";
    const hTitle = document.createElement("strong");
    hTitle.style.fontSize = "14px";
    hTitle.textContent = config?.title || "Classifier Beats";
    const clfTag = document.createElement("span");
    clfTag.className = "tag info mono";
    clfTag.textContent = isStaticMode ? "fixture" : "clef-flash";
    const threadTag = document.createElement("span");
    threadTag.className = "tag mono";
    threadTag.textContent = "latest";
    hLeft.append(hTitle, clfTag, threadTag);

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
    pulseTopic.textContent = config?.autoTitle || "Active Conversation";
    const pulseStatus = document.createElement("span");
    pulseStatus.className = "tag";
    pulseStatus.textContent = "idle";
    pulseTop.append(pulseTopic, pulseStatus);

    const pulseMeta = document.createElement("div");
    pulseMeta.style.cssText =
      "font-family:var(--font-mono,monospace);font-size:11px;color:var(--ink-3);";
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
    let activeConversationId = null;
    let beats = isStaticMode ? config.beats.map(normalizeStaticBeat) : [];
    let selectedIndex = beats.at(-1)?.index ?? null;
    let busyClassify = false;
    let askingBeat = false;
    let errorMsg = "";
    let liveError = config?.lastError ? String(config.lastError) : "";

    function selectBeat(beat) {
      if (!beat) return;
      selectedIndex = beat.index;
      emitShellEvent(SHELL_EVENTS.BEAT_SELECT, {
        source: id,
        beatIndex: beat.index,
        beat,
      });
      render();
    }

    function addBarRow(container, label, p, color) {
      const pctNum = Math.max(0, Math.min(100, Math.round((Number(p) || 0) * 100)));
      const row = document.createElement("div");
      row.className = "umw-cb-bar-row";
      const lbl = document.createElement("span");
      lbl.textContent = label;
      const track = document.createElement("div");
      track.className = "umw-cb-bar-track";
      const fill = document.createElement("div");
      fill.className = "umw-cb-bar-fill";
      fill.style.width = `${pctNum}%`;
      fill.style.background = color;
      track.append(fill);
      const pct = document.createElement("span");
      pct.style.textAlign = "right";
      pct.textContent = `${pctNum}%`;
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
              stroke: "#a855f7",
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
          fill: b.error ? "var(--danger, #ef4444)" : clf ? qualityColor(clf.quality) : "#64748b",
          stroke: Number(b.index) === Number(selectedIndex) ? "var(--ink)" : "none",
          "stroke-width": Number(b.index) === Number(selectedIndex) ? 2 : 0,
          style: "cursor:pointer;",
        });
        rect.addEventListener("click", () => selectBeat(b));
        nodes.push(rect);

        if (clf && clf.hasOpenLoops >= 0.5) {
          nodes.push(
            svgEl("circle", {
              cx: (x + slotW / 2).toFixed(1),
              cy: 24,
              r: 2.5,
              fill: "var(--warn, #f59e0b)",
            }),
          );
        }
      });

      svgStripWrap.replaceChildren(
        svgEl(
          "svg",
          {
            viewBox: `0 0 ${W} ${H}`,
            width: "100%",
            height: 28,
            "aria-label": "Beat health strip",
          },
          nodes,
        ),
      );
    }

    function makeErrorBanner(text) {
      const errBanner = document.createElement("div");
      errBanner.className = "umw-cb-err";
      const msg = document.createElement("span");
      msg.textContent = text;
      const recoverBtn = document.createElement("button");
      recoverBtn.type = "button";
      recoverBtn.className = "btn secondary sm";
      recoverBtn.textContent = "New thread";
      recoverBtn.onclick = () => void triggerNewThread();
      errBanner.append(msg, recoverBtn);
      return errBanner;
    }

    function renderDetail() {
      const cur = beats.find((b) => Number(b.index) === Number(selectedIndex));
      if (!cur) {
        const nodes = [];
        if (liveError) nodes.push(makeErrorBanner(`Session error: ${liveError}`));
        const note = document.createElement("div");
        note.className = "note";
        note.textContent = beats.length
          ? "Click a beat above to inspect its classifier probabilities."
          : "Send a message in Chat to see real-time beat classification.";
        nodes.push(note);
        detailBox.replaceChildren(...nodes);
        return;
      }

      const dHead = document.createElement("div");
      dHead.className = "umw-cb-row";
      const dTitle = document.createElement("strong");
      dTitle.textContent = cur.title ? `Beat #${cur.index} · ${cur.title}` : `Beat #${cur.index}`;
      const reBtn = document.createElement("button");
      reBtn.type = "button";
      reBtn.className = "btn ghost sm";
      reBtn.textContent = busyClassify ? "Classifying…" : "Re-classify";
      reBtn.disabled = busyClassify || cur.status !== "finished";
      reBtn.onclick = () => void runClassify([cur.index], true);
      dHead.append(dTitle, reBtn);

      const children = [dHead];

      if (cur.error || liveError) {
        children.push(makeErrorBanner(`Turn error: ${cur.error || liveError}`));
      }

      if (cur.classification) {
        const c = cur.classification;
        const latencyMeta = document.createElement("div");
        latencyMeta.style.cssText =
          "font-family:var(--font-mono,monospace);font-size:11px;color:var(--ink-3);";
        latencyMeta.textContent = `${c.backend} · ${c.durationMs}ms`;
        children.push(latencyMeta);

        const bars = document.createElement("div");
        bars.className = "umw-cb-bars";
        addBarRow(bars, "turn: finished", c.turnStatusProbs?.finished, "var(--live, #10b981)");
        addBarRow(bars, "turn: wait_user", c.turnStatusProbs?.waiting_on_user, "var(--warn, #f59e0b)");
        addBarRow(bars, "turn: wait_agent", c.turnStatusProbs?.waiting_on_agent, "var(--info, #3b82f6)");
        addBarRow(bars, "quality: good", c.qualityProbs?.satisfied, "var(--live, #10b981)");
        addBarRow(bars, "quality: partial", c.qualityProbs?.partial, "var(--warn, #f59e0b)");
        addBarRow(bars, "topic_shift", c.topicShift, "#a855f7");
        addBarRow(bars, "open_loops", c.hasOpenLoops, "#f97316");
        children.push(bars);
      } else {
        const pending = document.createElement("div");
        pending.className = "note";
        pending.textContent =
          cur.status === "running"
            ? "Turn in progress — auto-classifies as soon as the beat finishes."
            : "Classifying beat… (or click Classify All above).";
        children.push(pending);
      }

      if (Array.isArray(cur.qa) && cur.qa.length > 0) {
        const qaList = document.createElement("div");
        qaList.className = "umw-cb-qa-list";
        for (const item of cur.qa) {
          const box = document.createElement("div");
          box.className = "umw-cb-qa-item";
          const qLine = document.createElement("div");
          qLine.style.cssText =
            "font-size:11px;color:var(--ink-3);margin-bottom:4px;font-weight:600;";
          qLine.textContent = `Q: ${item.question}${item.durationMs ? ` (${item.durationMs}ms)` : ""}`;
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
      input.placeholder = `Side question about beat #${cur.index}…`;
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
          if (askEndpoint) {
            const res = await fetch(apiUrl(askEndpoint), {
              method: "POST",
              headers: { "content-type": "application/json" },
              credentials: "same-origin",
              body: JSON.stringify({
                ...(activeConversationId != null ? { conversationId: activeConversationId } : {}),
                beatIndex: cur.index,
                question: q,
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
            cur.qa = data.qa ?? [];
          } else {
            cur.qa = [
              ...(Array.isArray(cur.qa) ? cur.qa : []),
              {
                question: q,
                answer: `Beat **#${cur.index}** (${cur.classification?.turnStatus || "scored"}): ${q}`,
                durationMs: 1,
              },
            ];
          }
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
      const latestTitle =
        [...beats].reverse().find((b) => b.title)?.title || config?.autoTitle;
      const topicShifts = beats.filter((b) => (b.classification?.topicShift ?? 0) >= 0.5).length;
      const openLoops = beats.filter((b) => (b.classification?.hasOpenLoops ?? 0) >= 0.5).length;

      threadTag.textContent =
        activeConversationId != null ? `#${activeConversationId}` : isStaticMode ? "preview" : "latest";
      pulseTopic.textContent = latestTitle || "Active Conversation";
      pulseStatus.className =
        last?.status === "running" ? "tag info" : statusPillClass(lastClf?.turnStatus);
      pulseStatus.textContent =
        last?.status === "running"
          ? "Running…"
          : lastClf
            ? statusPillText(lastClf.turnStatus)
            : `${beats.length} beat${beats.length === 1 ? "" : "s"}`;

      const unclfCount = beats.filter((b) => b.status === "finished" && !b.classification).length;
      classifyAllBtn.disabled = isStaticMode || busyClassify || unclfCount === 0;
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
        empty.textContent = "No beats in this thread yet.";
        beatListEl.replaceChildren(empty);
      } else {
        beatListEl.replaceChildren(
          ...beats.map((b) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "umw-cb-beat-btn";
            btn.setAttribute("aria-selected", String(Number(b.index) === Number(selectedIndex)));

            const dot = document.createElement("span");
            dot.className = "umw-cb-dot";
            dot.style.background = b.error
              ? "var(--danger, #ef4444)"
              : b.classification
                ? qualityColor(b.classification.quality)
                : "#64748b";

            const idxEl = document.createElement("span");
            idxEl.className = "tag mono";
            idxEl.style.cssText = "padding:1px 5px;font-size:10px;";
            idxEl.textContent = `#${b.index}`;

            const promptEl = document.createElement("span");
            promptEl.className = "umw-cb-prompt";
            promptEl.textContent = b.prompt || "(turn)";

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
              shiftTag.className = "tag warn";
              shiftTag.style.cssText = "padding:1px 5px;font-size:10px;";
              shiftTag.textContent = "shift";
              btn.append(shiftTag);
            }

            const stTag = document.createElement("span");
            stTag.className = "tag mono";
            stTag.style.cssText = "padding:1px 5px;font-size:10px;";
            stTag.textContent =
              b.status === "running"
                ? "running"
                : b.classification
                  ? b.classification.turnStatus.replace("waiting_on_", "wait:")
                  : `${b.toolCalls || 0}t`;
            btn.append(stTag);

            btn.onclick = () => selectBeat(b);
            return btn;
          }),
        );
      }

      renderDetail();
    }

    async function runClassify(beatIndices, force = false) {
      if (isStaticMode) {
        render();
        return;
      }
      if (busyClassify) return;
      classifyAbort?.abort();
      classifyAbort = new AbortController();
      busyClassify = true;
      errorMsg = "";
      render();
      try {
        const res = await fetch(apiUrl(classifyEndpoint), {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({
            ...(activeConversationId != null ? { conversationId: activeConversationId } : {}),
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
      if (isStaticMode) return;
      try {
        const res = await fetch(apiUrl("/api/clf-beats/config"), { credentials: "same-origin" });
        if (!res.ok) return;
        const cfg = await res.json();
        if (!disposed && cfg?.classifier?.model) {
          clfTag.textContent = String(cfg.classifier.model).replace(/^mycel:/, "");
        }
      } catch {}
    }

    async function pollLive() {
      if (disposed || isStaticMode) return;
      try {
        const qs =
          activeConversationId != null
            ? `?conversationId=${encodeURIComponent(String(activeConversationId))}`
            : "";
        const res = await fetch(apiUrl(`${liveEndpoint}${qs}`), { credentials: "same-origin" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (disposed) return;
        if (data.conversationId !== undefined && activeConversationId == null) {
          activeConversationId = data.conversationId;
        }
        beats = Array.isArray(data.beats) ? data.beats : [];
        liveError = data.lastError ? String(data.lastError) : "";
        if (
          selectedIndex == null ||
          !beats.some((b) => Number(b.index) === Number(selectedIndex))
        ) {
          selectedIndex = beats.at(-1)?.index ?? null;
        }
        errorMsg = "";
        render();
      } catch (err) {
        if (!disposed) {
          errorMsg = err?.message || "Poll failed";
          render();
        }
      } finally {
        if (!disposed) {
          clearTimeout(pollTimer);
          pollTimer = setTimeout(() => void pollLive(), 2500);
        }
      }
    }

    async function triggerNewThread() {
      if (isStaticMode) {
        liveError = "";
        errorMsg = "";
        emitShellEvent(SHELL_EVENTS.THREAD_REFRESH, { source: id });
        render();
        return;
      }
      try {
        const res = await fetch(apiUrl(newThreadEndpoint), {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({}),
        });
        const j = res.ok ? await res.json().catch(() => ({})) : {};
        if (j?.conversationId !== undefined) {
          activeConversationId = j.conversationId;
        }
        selectedIndex = null;
        liveError = "";
        errorMsg = "";
        window.dispatchEvent(
          new CustomEvent("shell:thread-new", {
            detail:
              j?.conversationId !== undefined
                ? { source: id, conversationId: j.conversationId }
                : { source: id },
          }),
        );
        emitShellEvent(SHELL_EVENTS.THREAD_REFRESH, {
          source: id,
          ...(j?.conversationId !== undefined ? { conversationId: j.conversationId } : {}),
        });
        void pollLive();
      } catch (err) {
        errorMsg = err?.message || "Failed to start new thread";
        render();
      }
    }

    classifyAllBtn.onclick = () => void runClassify(undefined, false);
    newThreadBtn.onclick = () => void triggerNewThread();

    const stopBeat = onShellEvent(SHELL_EVENTS.BEAT_SELECT, (detail) => {
      if (detail && detail.source !== id && detail.beatIndex !== undefined) {
        selectedIndex = detail.beatIndex;
        render();
      }
    });

    const onThreadSelect = (ev) => {
      const cid = ev?.detail?.conversationId;
      if (cid !== undefined && cid !== null) {
        activeConversationId = cid;
        selectedIndex = null;
        void pollLive();
      }
    };
    const onThreadRefresh = () => {
      void pollLive();
    };

    window.addEventListener("shell:thread-select", onThreadSelect);
    window.addEventListener("shell:thread-new", onThreadSelect);
    window.addEventListener("shell:thread-refresh", onThreadRefresh);

    render();
    if (!isStaticMode) {
      void loadConfig();
      void pollLive();
    }

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      classifyAbort?.abort();
      stopBeat();
      window.removeEventListener("shell:thread-select", onThreadSelect);
      window.removeEventListener("shell:thread-new", onThreadSelect);
      window.removeEventListener("shell:thread-refresh", onThreadRefresh);
      root.remove();
      style.remove();
    };
  },
};
