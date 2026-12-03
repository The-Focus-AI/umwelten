/**
 * Umwelten Shell built-in component: `beats`
 *
 * Beat Lens timeline + side-question fork panel (`/api/beats`, `/api/beats/ask`).
 * Asks lens or free-form questions on a tool-less fork of any finished beat.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-beats { display: flex; flex-direction: column; gap: 10px; }
.umw-beats-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.umw-beats-head h2 { margin: 0; }
.umw-beats-list { display: flex; flex-direction: column; gap: 4px; max-height: 220px; overflow-y: auto; }
.umw-beat-btn {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  text-align: left; padding: 6px 10px; border: 1px solid var(--border);
  border-radius: var(--r-md); background: var(--surface); color: var(--ink);
  cursor: pointer; font: inherit; font-size: 13px;
}
.umw-beat-btn:hover { background: var(--bg-subtle); }
.umw-beat-btn[aria-selected="true"] {
  border-color: var(--ink);
  box-shadow: inset 3px 0 0 var(--ink);
}
.umw-beat-prompt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.umw-lenses { display: flex; flex-wrap: wrap; gap: 6px; }
.umw-lens-pill { border-radius: 999px; }
.umw-qa-list { display: flex; flex-direction: column; gap: 8px; }
.umw-qa-item {
  border: 1px solid var(--border); border-radius: var(--r-md);
  padding: 8px 10px; background: var(--bg-subtle);
}
.umw-qa-q { font-size: 12px; color: var(--ink-3); margin-bottom: 4px; font-weight: 500; }
.umw-qa-a { font-size: 13px; }
.umw-beats-form { display: flex; gap: 6px; }
.umw-beats-form .input { flex: 1; min-width: 0; padding: 6px 10px; font-size: 13px; }
`;

export default {
  name: "beats",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-beats";
    card.dataset.component = "beats";

    const head = document.createElement("div");
    head.className = "umw-beats-head";
    const heading = document.createElement("h2");
    heading.textContent = "Beats";
    const countTag = document.createElement("span");
    countTag.className = "tag";
    countTag.textContent = "0";
    head.append(heading, countTag);

    const body = document.createElement("div");
    body.className = "umw-beats";

    const errLine = document.createElement("div");
    errLine.className = "note";
    errLine.style.color = "var(--danger)";
    errLine.hidden = true;

    const form = document.createElement("form");
    form.className = "umw-beats-form";
    form.hidden = true;
    const qInput = document.createElement("input");
    qInput.className = "input";
    qInput.type = "text";
    qInput.autocomplete = "off";
    qInput.placeholder = "Ask a side-question on this beat…";
    const askBtn = document.createElement("button");
    askBtn.type = "submit";
    askBtn.className = "btn primary sm";
    askBtn.textContent = "Ask";
    form.append(qInput, askBtn);

    const forkFoot = document.createElement("div");
    forkFoot.className = "mono note";
    forkFoot.style.fontSize = "11.5px";

    card.append(head, body, form, errLine, forkFoot);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let selectedIndex;
    let autoSelect = true;
    let lastData = { lenses: [], beats: [] };
    let lastSig = "";

    async function requestJson(path, payload) {
      const res = await fetch(apiUrl(path), {
        method: payload !== undefined ? "POST" : "GET",
        headers: payload !== undefined ? { "content-type": "application/json" } : undefined,
        body: payload !== undefined ? JSON.stringify(payload) : undefined,
        signal: abort?.signal,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || res.statusText || `HTTP ${res.status}`);
      return json;
    }

    function showErr(msg) {
      errLine.hidden = !msg;
      errLine.textContent = msg ? String(msg) : "";
    }

    async function askBeat(beat, q) {
      if (!beat?.answerEntryId) return;
      showErr("");
      try {
        await requestJson("/api/beats/ask", {
          answerEntryId: beat.answerEntryId,
          ...(lastData.conversationId !== undefined ? { conversationId: lastData.conversationId } : {}),
          ...q,
        });
        autoSelect = false;
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    }

    function render(data) {
      const beats = Array.isArray(data.beats) ? data.beats : [];
      const lenses = Array.isArray(data.lenses) ? data.lenses : [];
      countTag.textContent = String(beats.length);

      if (autoSelect || !beats.some((b) => b.index === selectedIndex)) {
        selectedIndex = beats.at(-1)?.index;
      }
      const cur = beats.find((b) => b.index === selectedIndex);
      body.replaceChildren();

      if (!beats.length) {
        const empty = document.createElement("p");
        empty.className = "note";
        empty.textContent =
          "No beats yet. Each user turn and its tool calls form one beat; finished beats can be inspected on a tool-less fork.";
        body.append(empty);
        form.hidden = true;
        forkFoot.textContent = "";
        return;
      }

      const list = document.createElement("div");
      list.className = "umw-beats-list";
      for (const b of beats) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "umw-beat-btn";
        btn.setAttribute("aria-selected", String(b.index === selectedIndex));
        btn.onclick = () => {
          selectedIndex = b.index;
          autoSelect = false;
          showErr("");
          render(lastData);
        };

        const prompt = document.createElement("span");
        prompt.className = "umw-beat-prompt";
        prompt.textContent = `${b.index}. ${b.prompt || "(empty)"}`;

        const badge = document.createElement("span");
        badge.className = `tag ${b.status === "running" ? "warn" : ""}`;
        badge.textContent =
          b.status === "running"
            ? "running"
            : !b.answerEntryId
              ? "no answer"
              : `${b.lens?.qa?.length ?? 0} Q&A`;

        btn.append(prompt, badge);
        list.append(btn);
      }
      body.append(list);

      const askable = Boolean(cur && cur.status === "finished" && cur.answerEntryId);
      form.hidden = !askable;
      qInput.disabled = askBtn.disabled = !askable || Boolean(cur?.lens?.asking);

      if (cur?.status === "running") {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = `Beat ${cur.index} is running; lenses unlock once it completes.`;
        body.append(note);
        forkFoot.textContent = "";
      } else if (cur && !cur.answerEntryId) {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = `Beat ${cur.index} has no committed answer${cur.error ? `: ${cur.error}` : "."}`;
        body.append(note);
        forkFoot.textContent = "";
      } else if (cur) {
        const askedLenses = new Set((cur.lens?.qa ?? []).map((q) => q.lens).filter(Boolean));
        const pillWrap = document.createElement("div");
        pillWrap.className = "umw-lenses";
        for (const l of lenses) {
          const pill = document.createElement("button");
          pill.type = "button";
          pill.className = "btn secondary sm umw-lens-pill";
          pill.textContent = l.label;
          pill.disabled = askedLenses.has(l.id) || Boolean(cur.lens?.asking);
          pill.onclick = () => void askBeat(cur, { lens: l.id });
          pillWrap.append(pill);
        }
        body.append(pillWrap);

        const qaList = document.createElement("div");
        qaList.className = "umw-qa-list";
        for (const qa of cur.lens?.qa ?? []) {
          const item = document.createElement("div");
          item.className = "umw-qa-item";
          const qEl = document.createElement("div");
          qEl.className = "q umw-qa-q";
          const lensDef = lenses.find((l) => l.id === qa.lens);
          qEl.textContent = lensDef ? lensDef.label : qa.question;
          item.append(qEl);

          if (qa.answer !== undefined) {
            const aEl = document.createElement("div");
            aEl.className = "umw-qa-a";
            aEl.append(renderMarkdown(String(qa.answer)));
            item.append(aEl);
          } else if (qa.error) {
            const eEl = document.createElement("div");
            eEl.style.color = "var(--danger)";
            eEl.textContent = String(qa.error);
            item.append(eEl);
          } else {
            const waitEl = document.createElement("div");
            waitEl.className = "note";
            waitEl.textContent = "Answering on tool-less fork…";
            item.append(waitEl);
          }
          qaList.append(item);
        }
        body.append(qaList);

        forkFoot.textContent =
          cur.lens?.forkId !== undefined
            ? `fork #${cur.lens.forkId} at entry #${cur.answerEntryId} · tools: none`
            : `fork at entry #${cur.answerEntryId} on first question · tools: none`;
      }
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const data = await requestJson("/api/beats");
        const sig = JSON.stringify(data);
        if (sig !== lastSig) {
          lastSig = sig;
          lastData = data;
          render(data);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        showErr(err.message);
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 1500);
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const question = qInput.value.trim();
      if (!question) return;
      const cur = (lastData.beats ?? []).find((b) => b.index === selectedIndex);
      if (!cur) return;
      qInput.value = "";
      await askBeat(cur, { question });
    };

    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      abort?.abort();
      card.remove();
      style.remove();
    };
  },
};
