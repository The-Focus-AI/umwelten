/**
 * Umwelten Shell built-in component: `beats`
 *
 * Dual-scope introspection panel (`/api/beats`, `/api/beats/ask`, `/api/beats/session/ask`):
 * - `Session` (default): whole-conversation `spec-distill` introspection anchored to
 *   the latest finished beat, grounded in active workspace `docs/standards/` & `docs/specs/`.
 * - `Turns`: per-beat evaluation ("Is it over?", "Is it good?", "Still open") on isolated
 *   tool-less forks per turn.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-beats { display: flex; flex-direction: column; gap: 10px; }
.umw-beats-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-beats-head h2 { margin: 0; }
.umw-beats-head-right { display: flex; align-items: center; gap: 6px; }
.umw-beats-modes { display: inline-flex; gap: 4px; }
.umw-beats-list { display: flex; flex-direction: column; gap: 4px; max-height: 200px; overflow-y: auto; }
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
.umw-session-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  padding: 6px 8px; border: 1px solid var(--border); border-radius: var(--r-md); background: var(--bg-subtle);
  font-size: 12px;
}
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
    heading.textContent = "Session & Beats";

    const headRight = document.createElement("div");
    headRight.className = "umw-beats-head-right";
    const modeSwitch = document.createElement("div");
    modeSwitch.className = "umw-beats-modes";
    modeSwitch.setAttribute("role", "tablist");
    modeSwitch.setAttribute("aria-label", "Introspection scope");
    const sessionTabBtn = document.createElement("button");
    sessionTabBtn.type = "button";
    sessionTabBtn.textContent = "Session";
    const turnsTabBtn = document.createElement("button");
    turnsTabBtn.type = "button";
    turnsTabBtn.textContent = "Turns";
    modeSwitch.append(sessionTabBtn, turnsTabBtn);

    const countTag = document.createElement("span");
    countTag.className = "tag";
    countTag.textContent = "0";
    headRight.append(modeSwitch, countTag);
    head.append(heading, headRight);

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
    let mode = "session"; // "session" | "turns"
    let selectedIndex;
    let autoSelect = true;
    let lastData = { lenses: [], sessionLenses: [], beats: [], session: null };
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

    async function askSession(q) {
      showErr("");
      try {
        await requestJson("/api/beats/session/ask", {
          ...(lastData.conversationId !== undefined ? { conversationId: lastData.conversationId } : {}),
          ...q,
        });
        await poll();
      } catch (err) {
        showErr(err.message);
      }
    }

    function renderQaItems(qaItems, lensDefs, pendingLabel) {
      const qaList = document.createElement("div");
      qaList.className = "umw-qa-list";
      for (const qa of qaItems) {
        const item = document.createElement("div");
        item.className = "umw-qa-item";
        const qEl = document.createElement("div");
        qEl.className = "q umw-qa-q";
        const lensDef = lensDefs.find((l) => l.id === qa.lens);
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
          waitEl.textContent = pendingLabel;
          item.append(waitEl);
        }
        qaList.append(item);
      }
      return qaList;
    }

    function renderSession(data) {
      const sess = data.session || {
        totalBeats: (data.beats || []).length,
        finishedBeats: 0,
        stale: false,
        asking: false,
        qa: [],
      };
      const sessionLenses = Array.isArray(data.sessionLenses) ? data.sessionLenses : [];

      if (!sess.latestAnswerEntryId) {
        const empty = document.createElement("p");
        empty.className = "note";
        empty.textContent =
          sess.totalBeats > 0
            ? "Waiting for a finished turn before running whole-session spec distillation."
            : "No conversation yet. Send a message, then distill whole-session intent, decisions, standards compliance, and OGIS questions.";
        body.append(empty);
        form.hidden = true;
        forkFoot.textContent = "";
        return;
      }

      const bar = document.createElement("div");
      bar.className = "umw-session-bar";
      const scopeText = document.createElement("span");
      if (!sess.asOfBeatIndex) {
        scopeText.textContent = `Ready across beats 1–${sess.latestBeatIndex} (spec-distill · Tier 0–2)`;
      } else if (sess.stale) {
        scopeText.textContent = `Snapshot covers beats 1–${sess.asOfBeatIndex} (stale · beat ${sess.latestBeatIndex} available)`;
      } else {
        scopeText.textContent = `Introspecting entire session · beats 1–${sess.asOfBeatIndex}`;
      }
      bar.append(scopeText);

      if (sess.stale) {
        const refreshTag = document.createElement("span");
        refreshTag.className = "tag warn";
        refreshTag.textContent = "updates cleanly on next ask";
        bar.append(refreshTag);
      }
      body.append(bar);

      const askedLenses = new Set(
        sess.stale ? [] : (sess.qa || []).map((q) => q.lens).filter(Boolean),
      );
      const pillWrap = document.createElement("div");
      pillWrap.className = "umw-lenses";
      for (const l of sessionLenses) {
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = "btn secondary sm umw-lens-pill";
        pill.textContent = l.label;
        pill.disabled = askedLenses.has(l.id) || Boolean(sess.asking);
        pill.onclick = () => void askSession({ lens: l.id });
        pillWrap.append(pill);
      }
      body.append(pillWrap);

      if ((sess.qa || []).length > 0) {
        body.append(
          renderQaItems(
            sess.qa,
            sessionLenses,
            `Distilling across beats 1–${sess.asOfBeatIndex || sess.latestBeatIndex} on tool-less fork…`,
          ),
        );
      }

      form.hidden = false;
      qInput.placeholder = "Ask about the entire session (intent, standards conflicts, decisions)…";
      qInput.disabled = askBtn.disabled = Boolean(sess.asking);

      forkFoot.textContent = sess.forkId !== undefined
        ? `session fork #${sess.forkId} · beats 1–${sess.asOfBeatIndex} (entry #${sess.asOfEntryId}) · tools: none`
        : `forks at beat #${sess.latestBeatIndex} (entry #${sess.latestAnswerEntryId}) on first ask · tools: none`;
    }

    function renderTurns(data) {
      const beats = Array.isArray(data.beats) ? data.beats : [];
      const lenses = Array.isArray(data.lenses) ? data.lenses : [];

      if (autoSelect || !beats.some((b) => b.index === selectedIndex)) {
        selectedIndex = beats.at(-1)?.index;
      }
      const cur = beats.find((b) => b.index === selectedIndex);

      if (!beats.length) {
        const empty = document.createElement("p");
        empty.className = "note";
        empty.textContent =
          "No turns yet. Each user turn and its tool calls form one beat for single-turn quality checks.";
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
      qInput.placeholder = cur ? `Evaluate beat #${cur.index} (finished? good?)…` : "Evaluate this beat…";
      qInput.disabled = askBtn.disabled = !askable || Boolean(cur?.lens?.asking);

      if (cur?.status === "running") {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = `Beat ${cur.index} is running; evaluation lenses unlock once it finishes.`;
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

        if ((cur.lens?.qa ?? []).length > 0) {
          body.append(
            renderQaItems(
              cur.lens.qa,
              lenses,
              `Evaluating beat #${cur.index} on tool-less fork…`,
            ),
          );
        }

        forkFoot.textContent =
          cur.lens?.forkId !== undefined
            ? `beat #${cur.index} fork #${cur.lens.forkId} at entry #${cur.answerEntryId} · single turn · tools: none`
            : `forks at beat #${cur.index} (entry #${cur.answerEntryId}) on first check · tools: none`;
      }
    }

    function render(data) {
      const beats = Array.isArray(data.beats) ? data.beats : [];
      countTag.textContent = `${beats.length} turn${beats.length === 1 ? "" : "s"}`;

      sessionTabBtn.className = mode === "session" ? "btn primary sm" : "btn secondary sm";
      sessionTabBtn.setAttribute("aria-selected", String(mode === "session"));
      turnsTabBtn.className = mode === "turns" ? "btn primary sm" : "btn secondary sm";
      turnsTabBtn.setAttribute("aria-selected", String(mode === "turns"));

      body.replaceChildren();
      if (mode === "session") {
        renderSession(data);
      } else {
        renderTurns(data);
      }
    }

    sessionTabBtn.onclick = () => {
      mode = "session";
      showErr("");
      render(lastData);
    };
    turnsTabBtn.onclick = () => {
      mode = "turns";
      showErr("");
      render(lastData);
    };

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const data = await requestJson("/api/beats");
        showErr("");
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
      qInput.value = "";
      if (mode === "session") {
        await askSession({ question });
        return;
      }
      const cur = (lastData.beats ?? []).find((b) => b.index === selectedIndex);
      if (!cur) return;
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
