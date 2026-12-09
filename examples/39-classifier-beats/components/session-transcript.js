/**
 * Custom Substrate component: `session-transcript` (center pane)
 *
 * Displays historical cross-harness sessions beat-by-beat, inserting visual
 * topic-shift dividers wherever native Pi `models.classify()` flags a topic pivot.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-st-wrap {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  height: 100%;
  overflow-y: auto;
  padding: 16px 18px;
}
.umw-st-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.umw-st-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 6px 0 2px;
  color: #6d28d9;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}
.umw-st-divider::before,
.umw-st-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: #c4b5fd;
}
.umw-st-beat {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  cursor: pointer;
}
.umw-st-beat:hover {
  border-color: var(--border-strong);
}
.umw-st-beat.selected {
  border-color: var(--ink);
  box-shadow: 0 0 0 1px var(--ink);
}
.umw-st-beat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-st-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-st-user {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--bg-subtle);
  font-size: var(--text-sm);
  line-height: 1.45;
  white-space: pre-wrap;
}
.umw-st-assistant {
  font-size: var(--text-sm);
  line-height: 1.5;
  color: var(--ink);
}
.umw-st-assistant p:first-child { margin-top: 0; }
.umw-st-assistant p:last-child { margin-bottom: 0; }
`;

function qualityTagClass(q) {
  if (q === "satisfied") return "tag live";
  if (q === "partial") return "tag warn";
  return "tag danger";
}

export default {
  name: "session-transcript",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "shell-card umw-st-wrap";
    root.dataset.component = "custom:session-transcript";
    root.dataset.zone = "center";
    root.dataset.order = "20";
    root.dataset.title = "Session Transcript";

    const head = document.createElement("div");
    head.className = "umw-st-head";
    const titleEl = document.createElement("strong");
    titleEl.textContent = "Historical Session Transcript";
    const metaEl = document.createElement("span");
    metaEl.className = "tag mono";
    metaEl.textContent = "Select a session on the left";
    head.append(titleEl, metaEl);

    const listEl = document.createElement("div");
    listEl.style.cssText = "display:flex;flex-direction:column;gap:10px;";
    const emptyNote = document.createElement("div");
    emptyNote.className = "note";
    emptyNote.textContent =
      "Pick any historical Pi, Claude Code, or Cursor session in the left rail to inspect its beats, topic boundaries, and classifier breakdown.";
    listEl.append(emptyNote);

    root.append(head, listEl);
    region.append(root);

    let currentSession = null;
    let beats = [];
    let selectedBeatIndex = null;
    const cardMap = new Map();

    function render() {
      cardMap.clear();
      if (!currentSession) {
        titleEl.textContent = "Historical Session Transcript";
        metaEl.textContent = "Select a session on the left";
        listEl.replaceChildren(emptyNote);
        return;
      }

      titleEl.textContent = currentSession.title || currentSession.id;
      metaEl.textContent = `${currentSession.source} · ${beats.length} beat${beats.length === 1 ? "" : "s"}`;

      if (!beats.length) {
        const none = document.createElement("div");
        none.className = "note";
        none.textContent = "No beats found in this session.";
        listEl.replaceChildren(none);
        return;
      }

      const nodes = [];
      for (const b of beats) {
        const clf = b.classification;
        if (clf && clf.topicShift >= 0.5) {
          const div = document.createElement("div");
          div.className = "umw-st-divider";
          const pct = Math.round(clf.topicShift * 100);
          div.textContent = b.title
            ? `Topic Shift (${pct}%) · "${b.title}"`
            : `Topic Shift (${pct}%)`;
          nodes.push(div);
        }

        const card = document.createElement("div");
        card.className = `umw-st-beat${b.index === selectedBeatIndex ? " selected" : ""}`;
        cardMap.set(b.index, card);

        const cHead = document.createElement("div");
        cHead.className = "umw-st-beat-head";
        const left = document.createElement("div");
        left.className = "umw-st-tags";
        const numTag = document.createElement("span");
        numTag.className = "tag mono";
        numTag.textContent = `Beat #${b.index}`;
        left.append(numTag);
        if (b.title && (!clf || clf.topicShift < 0.5)) {
          const titleBadge = document.createElement("span");
          titleBadge.className = "tag info";
          titleBadge.textContent = b.title;
          left.append(titleBadge);
        }
        if (b.toolCalls > 0) {
          const toolTag = document.createElement("span");
          toolTag.className = "tag mono";
          toolTag.textContent = `${b.toolCalls} tool${b.toolCalls === 1 ? "" : "s"}`;
          left.append(toolTag);
        }

        const right = document.createElement("div");
        right.className = "umw-st-tags";
        if (clf) {
          const stTag = document.createElement("span");
          stTag.className = "tag mono";
          stTag.textContent = clf.turnStatus;
          const qTag = document.createElement("span");
          qTag.className = qualityTagClass(clf.quality);
          qTag.textContent = clf.quality;
          right.append(stTag, qTag);
          if (clf.hasOpenLoops >= 0.5) {
            const openTag = document.createElement("span");
            openTag.className = "tag warn mono";
            openTag.textContent = `open loop ${Math.round(clf.hasOpenLoops * 100)}%`;
            right.append(openTag);
          }
        } else {
          const unclf = document.createElement("span");
          unclf.className = "tag";
          unclf.textContent = "unclassified";
          right.append(unclf);
        }

        cHead.append(left, right);

        const userBox = document.createElement("div");
        userBox.className = "umw-st-user";
        userBox.textContent = b.prompt;

        const asstBox = document.createElement("div");
        asstBox.className = "umw-st-assistant";
        if (b.answer) {
          asstBox.append(renderMarkdown(b.answer));
        } else {
          const emptyA = document.createElement("span");
          emptyA.className = "note";
          emptyA.textContent = "(no assistant text)";
          asstBox.append(emptyA);
        }

        card.append(cHead, userBox, asstBox);
        card.onclick = () => {
          selectedBeatIndex = b.index;
          render();
          window.dispatchEvent(
            new CustomEvent("lab39:select-beat", { detail: { beatIndex: b.index } }),
          );
        };
        nodes.push(card);
      }

      listEl.replaceChildren(...nodes);
    }

    const onBeatsUpdated = (ev) => {
      const detail = ev?.detail;
      if (!detail) return;
      if (detail.mode !== "live" && detail.session) {
        currentSession = detail.session ?? null;
        beats = Array.isArray(detail.beats) ? detail.beats : [];
        selectedBeatIndex = detail.selectedBeatIndex ?? selectedBeatIndex;
        render();
      }
    };

    const onFocusBeat = (ev) => {
      const idx = ev?.detail?.beatIndex;
      if (typeof idx !== "number") return;
      selectedBeatIndex = idx;
      render();
      const target = cardMap.get(idx);
      target?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };

    window.addEventListener("lab39:beats-updated", onBeatsUpdated);
    window.addEventListener("lab39:focus-beat", onFocusBeat);

    return () => {
      window.removeEventListener("lab39:beats-updated", onBeatsUpdated);
      window.removeEventListener("lab39:focus-beat", onFocusBeat);
      root.remove();
      style.remove();
    };
  },
};
