/**
 * Umwelten Shell built-in component: `workspace`
 *
 * Git branch, dirty/modified files, recent commits, and `notes/findings.md`
 * viewer backed by `GET /api/workspace`.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-ws { display: flex; flex-direction: column; gap: 10px; }
.umw-ws-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-ws-head h2 { margin: 0; }
.umw-ws-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.umw-ws-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.umw-ws-list li { font-size: 12.5px; display: flex; gap: 8px; align-items: baseline; border-bottom: 1px solid var(--border); padding: 4px 0; }
.umw-ws-list li:last-child { border-bottom: 0; }
.umw-ws-findings {
  border: 1px solid var(--border); border-radius: var(--r-md);
  padding: 10px 12px; background: var(--bg-subtle);
  max-height: 260px; overflow-y: auto; font-size: 13px;
}
`;

export default {
  name: "workspace",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-ws";
    card.dataset.component = "workspace";

    const head = document.createElement("div");
    head.className = "umw-ws-head";
    const heading = document.createElement("h2");
    heading.textContent = "Workspace";
    const badges = document.createElement("div");
    badges.className = "umw-ws-badges";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.textContent = "Refresh";
    head.append(heading, badges, refreshBtn);

    const body = document.createElement("div");
    body.className = "umw-ws";

    card.append(head, body);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let lastSig = "";

    function render(data) {
      badges.replaceChildren();
      body.replaceChildren();

      if (!data.configured) {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = "No workspace directory attached to this Habitat.";
        body.append(note);
        return;
      }

      if (data.branch) {
        const bTag = document.createElement("span");
        bTag.className = "tag";
        bTag.textContent = data.branch;
        badges.append(bTag);
      }

      const dTag = document.createElement("span");
      dTag.className = `tag ${data.dirty ? "warn" : "live"}`;
      dTag.textContent = data.dirty
        ? `dirty (${(data.modified || []).length})`
        : "clean";
      badges.append(dTag);

      if (data.root) {
        const rootLine = document.createElement("div");
        rootLine.className = "mono note";
        rootLine.textContent = data.root;
        body.append(rootLine);
      }

      const modified = Array.isArray(data.modified) ? data.modified : [];
      if (modified.length) {
        const mh = document.createElement("strong");
        mh.style.fontSize = "12.5px";
        mh.textContent = "Modified files";
        const mList = document.createElement("ul");
        mList.className = "umw-ws-list";
        for (const item of modified) {
          const li = document.createElement("li");
          const st = document.createElement("code");
          st.className = "mono tag";
          st.textContent = item.status || "?";
          const fp = document.createElement("code");
          fp.className = "mono";
          fp.textContent = item.path || String(item);
          li.append(st, fp);
          mList.append(li);
        }
        body.append(mh, mList);
      }

      const commits = Array.isArray(data.commits) ? data.commits : [];
      if (commits.length) {
        const ch = document.createElement("strong");
        ch.style.fontSize = "12.5px";
        ch.textContent = "Recent commits";
        const cList = document.createElement("ul");
        cList.className = "umw-ws-list";
        for (const c of commits.slice(0, 8)) {
          const li = document.createElement("li");
          const sha = document.createElement("code");
          sha.className = "mono";
          sha.textContent = c.shortHash || String(c.hash || "").slice(0, 7);
          const msg = document.createElement("span");
          msg.textContent = c.subject || "";
          li.append(sha, msg);
          cList.append(li);
        }
        body.append(ch, cList);
      }

      if (typeof data.findings === "string" && data.findings.trim()) {
        const fh = document.createElement("strong");
        fh.style.fontSize = "12.5px";
        fh.textContent = "notes/findings.md";
        const fBox = document.createElement("div");
        fBox.className = "umw-ws-findings";
        fBox.append(renderMarkdown(data.findings));
        body.append(fh, fBox);
      }
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const res = await fetch(apiUrl("/api/workspace"), { signal: abort.signal });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const sig = JSON.stringify(data);
        if (sig !== lastSig) {
          lastSig = sig;
          render(data);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        const p = document.createElement("p");
        p.className = "note";
        p.style.color = "var(--danger)";
        p.textContent = err.message;
        body.replaceChildren(p);
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 5000);
    }

    refreshBtn.onclick = () => {
      lastSig = "";
      void poll();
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
