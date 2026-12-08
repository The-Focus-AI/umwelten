/**
 * Umwelten Shell built-in component: `workspace`
 *
 * File browser, monospace editor, git diff/commit/push, branch/status badges,
 * recent commits, and `notes/findings.md` viewer backed by `/api/workspace*`.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-ws { display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.umw-ws-head, .umw-ws-gitbar, .umw-ws-status, .umw-ws-diff { flex-shrink: 0; }
.umw-ws-meta { display: flex; flex-direction: column; gap: 8px; flex-shrink: 0; max-height: 24%; overflow-y: auto; }
.umw-ws-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.umw-ws-head h2 { margin: 0; }
.umw-ws-badges { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.umw-ws-actions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-left: auto; }
.umw-ws-gitbar { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.umw-ws-gitbar .input { flex: 1; min-width: 140px; padding: 5px 10px; font-size: 12.5px; height: 30px; }
.umw-ws-status { font-size: 12px; font-family: var(--font-mono); color: var(--ink-3); }
.umw-ws-status.err { color: var(--danger); }
.umw-ws-status.ok { color: var(--live); }
.umw-ws-diff {
  border: 1px solid var(--border); border-radius: var(--r-md);
  background: var(--bg-subtle); max-height: 220px; overflow: auto;
  padding: 8px 10px; font-family: var(--font-mono); font-size: 11.5px; line-height: 1.5;
  white-space: pre;
}
.umw-ws-diff-add { color: var(--live); display: block; }
.umw-ws-diff-del { color: var(--danger); display: block; }
.umw-ws-diff-hunk { color: var(--info); display: block; }
.umw-ws-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; }
.umw-ws-list li { font-size: 12.5px; display: flex; gap: 8px; align-items: baseline; border-bottom: 1px solid var(--border); padding: 4px 0; }
.umw-ws-list li:last-child { border-bottom: 0; }
.umw-ws-findings {
  border: 1px solid var(--border); border-radius: var(--r-md);
  padding: 10px 12px; background: var(--bg-subtle);
  max-height: 220px; overflow-y: auto; font-size: 13px;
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
    card.dataset.fill = "true";

    // Header
    const head = document.createElement("div");
    head.className = "umw-ws-head";
    const heading = document.createElement("h2");
    heading.textContent = "Workspace";
    const badges = document.createElement("div");
    badges.className = "umw-ws-badges";
    const actions = document.createElement("div");
    actions.className = "umw-ws-actions";
    const diffBtn = document.createElement("button");
    diffBtn.type = "button";
    diffBtn.className = "btn secondary sm";
    diffBtn.textContent = "Diff";
    const pullBtn = document.createElement("button");
    pullBtn.type = "button";
    pullBtn.className = "btn ghost sm";
    pullBtn.textContent = "Pull";
    pullBtn.hidden = true;
    const pushBtn = document.createElement("button");
    pushBtn.type = "button";
    pushBtn.className = "btn secondary sm";
    pushBtn.textContent = "Push";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn ghost sm";
    refreshBtn.textContent = "Refresh";
    actions.append(diffBtn, pullBtn, pushBtn, refreshBtn);
    head.append(heading, badges, actions);

    // Git commit & branch-PR promote bar
    const gitForm = document.createElement("form");
    gitForm.className = "umw-ws-gitbar";
    const commitInput = document.createElement("input");
    commitInput.className = "input";
    commitInput.type = "text";
    commitInput.placeholder = "Commit message…";
    const commitBtn = document.createElement("button");
    commitBtn.type = "submit";
    commitBtn.className = "btn primary sm";
    commitBtn.textContent = "Commit";
    const branchInput = document.createElement("input");
    branchInput.className = "input mono";
    branchInput.type = "text";
    branchInput.placeholder = "feat/branch-name";
    branchInput.style.maxWidth = "175px";
    const promoteBtn = document.createElement("button");
    promoteBtn.type = "button";
    promoteBtn.className = "btn secondary sm";
    promoteBtn.textContent = "Promote PR ↗";
    promoteBtn.title = "Commit eligible files onto a non-main feature branch, push to origin, and open/link a GitHub PR";
    const prLinkBadge = document.createElement("a");
    prLinkBadge.className = "tag live";
    prLinkBadge.target = "_blank";
    prLinkBadge.rel = "noopener noreferrer";
    prLinkBadge.hidden = true;
    gitForm.append(commitInput, commitBtn, branchInput, promoteBtn, prLinkBadge);

    const statusLine = document.createElement("div");
    statusLine.className = "umw-ws-status";
    statusLine.hidden = true;

    // Diff viewer (toggled)
    const diffBox = document.createElement("div");
    diffBox.className = "umw-ws-diff";
    diffBox.hidden = true;

    // Editor split: file tree + textarea editor
    const editorWrap = document.createElement("div");
    editorWrap.className = "umw-editor";

    const treeCol = document.createElement("div");
    treeCol.className = "umw-editor-tree";
    const filterInput = document.createElement("input");
    filterInput.className = "input";
    filterInput.type = "search";
    filterInput.placeholder = "Filter files…";
    const fileListEl = document.createElement("div");
    fileListEl.className = "umw-editor-files";
    treeCol.append(filterInput, fileListEl);

    const paneCol = document.createElement("div");
    paneCol.className = "umw-editor-pane";
    const editorBar = document.createElement("div");
    editorBar.className = "umw-editor-bar";
    const activePathEl = document.createElement("span");
    activePathEl.className = "mono umw-editor-path";
    activePathEl.textContent = "Select a file…";
    const dirtyTag = document.createElement("span");
    dirtyTag.className = "tag warn";
    dirtyTag.textContent = "unsaved";
    dirtyTag.hidden = true;
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn primary sm";
    saveBtn.textContent = "Save";
    saveBtn.disabled = true;
    editorBar.append(activePathEl, dirtyTag, saveBtn);

    const textarea = document.createElement("textarea");
    textarea.className = "umw-editor-textarea";
    textarea.spellcheck = false;
    textarea.placeholder = "Select a file from the left tree to view or edit…";
    textarea.disabled = true;

    paneCol.append(editorBar, textarea);
    editorWrap.append(treeCol, paneCol);

    // Git metadata & findings footer
    const metaBody = document.createElement("div");
    metaBody.className = "umw-ws-meta";
    metaBody.hidden = true;

    card.append(head, gitForm, statusLine, diffBox, editorWrap, metaBody);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let lastSig = "";
    let lastFilesSig = "";
    let readOnly = false;
    let showDiff = false;

    /** @type {Array<{ path: string; size: number }>} */
    let allFiles = [];
    let modifiedPaths = new Set();
    let currentFilePath = null;
    let savedContent = "";
    let editorDirty = false;

    function setStatus(msg, kind = "") {
      statusLine.textContent = msg;
      statusLine.className = `umw-ws-status${kind ? ` ${kind}` : ""}`;
      statusLine.hidden = !msg;
    }

    function updateEditorBar() {
      activePathEl.textContent = currentFilePath || "Select a file…";
      dirtyTag.hidden = !editorDirty;
      saveBtn.disabled = !currentFilePath || !editorDirty || readOnly;
      textarea.readOnly = readOnly;
    }

    function renderFileTree() {
      const q = filterInput.value.trim().toLowerCase();
      const filtered = q
        ? allFiles.filter((f) => f.path.toLowerCase().includes(q))
        : allFiles;

      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.className = "note";
        empty.style.padding = "8px";
        empty.textContent = allFiles.length ? "No matching files." : "No workspace files.";
        fileListEl.replaceChildren(empty);
        return;
      }

      fileListEl.replaceChildren(
        ...filtered.map((file) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "umw-editor-file";
          btn.setAttribute("aria-current", file.path === currentFilePath ? "true" : "false");
          const nameSpan = document.createElement("span");
          nameSpan.className = "mono umw-editor-file-name";
          nameSpan.textContent = file.path;
          btn.append(nameSpan);
          if (modifiedPaths.has(file.path)) {
            const mDot = document.createElement("span");
            mDot.className = "live-dot warn";
            mDot.title = "Modified in git";
            btn.append(mDot);
          }
          btn.onclick = () => void openFile(file.path);
          return btn;
        }),
      );
    }

    async function openFile(filePath) {
      if (editorDirty && currentFilePath && currentFilePath !== filePath) {
        const discard = typeof globalThis.confirm === "function"
          ? globalThis.confirm(`Discard unsaved changes to ${currentFilePath}?`)
          : true;
        if (!discard) return;
      }
      setStatus(`Loading ${filePath}…`);
      try {
        const res = await fetch(apiUrl(`/api/workspace/file?path=${encodeURIComponent(filePath)}`));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        currentFilePath = data.path;
        savedContent = data.content ?? "";
        textarea.value = savedContent;
        textarea.disabled = false;
        editorDirty = false;
        updateEditorBar();
        renderFileTree();
        setStatus("");
      } catch (err) {
        setStatus(err.message, "err");
      }
    }

    async function saveCurrentFile() {
      if (!currentFilePath) return;
      saveBtn.disabled = true;
      setStatus(`Saving ${currentFilePath}…`);
      try {
        const res = await fetch(apiUrl("/api/workspace/file"), {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ path: currentFilePath, content: textarea.value }),
        });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 403) {
            readOnly = true;
            updateEditorBar();
          }
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        savedContent = textarea.value;
        editorDirty = false;
        updateEditorBar();
        setStatus(`Saved ${currentFilePath}`, "ok");
        lastSig = "";
        lastFilesSig = "";
        void poll();
        if (showDiff) void loadDiff();
      } catch (err) {
        setStatus(err.message, "err");
        updateEditorBar();
      }
    }

    async function loadDiff() {
      if (!showDiff) {
        diffBox.hidden = true;
        return;
      }
      diffBox.hidden = false;
      diffBox.textContent = "Loading diff…";
      try {
        const res = await fetch(apiUrl("/api/workspace/git/diff"));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const text = (data.diff || "").trim();
        if (!text) {
          diffBox.textContent = "(no uncommitted diff)";
          return;
        }
        diffBox.replaceChildren(
          ...text.split("\n").map((line) => {
            const span = document.createElement("span");
            if (line.startsWith("+") && !line.startsWith("+++")) {
              span.className = "umw-ws-diff-add";
            } else if (line.startsWith("-") && !line.startsWith("---")) {
              span.className = "umw-ws-diff-del";
            } else if (line.startsWith("@@")) {
              span.className = "umw-ws-diff-hunk";
            }
            span.textContent = line;
            return span;
          }),
        );
      } catch (err) {
        diffBox.textContent = `Diff error: ${err.message}`;
      }
    }

    function renderMeta(data) {
      badges.replaceChildren();
      metaBody.replaceChildren();

      readOnly = Boolean(data.readOnly);
      commitBtn.disabled = readOnly || !data.configured;
      commitInput.disabled = readOnly || !data.configured;
      branchInput.disabled = readOnly || !data.configured;
      promoteBtn.disabled = readOnly || !data.configured;
      pullBtn.disabled = readOnly || !data.configured;
      pullBtn.hidden = !data.remoteUrl;
      pushBtn.disabled = readOnly || !data.configured;
      diffBtn.disabled = !data.configured;
      editorWrap.hidden = !data.configured;
      gitForm.hidden = !data.configured;
      updateEditorBar();

      if (!data.configured) {
        const note = document.createElement("p");
        note.className = "note";
        note.textContent = "No workspace directory attached to this agent.";
        metaBody.append(note);
        return;
      }

      if (data.repoFullName && data.repoWebUrl) {
        const repoLink = document.createElement("a");
        repoLink.className = "tag mono";
        repoLink.href = data.repoWebUrl;
        repoLink.target = "_blank";
        repoLink.rel = "noopener noreferrer";
        repoLink.textContent = `${data.repoFullName} ↗`;
        badges.append(repoLink);
      }

      if (data.branch) {
        const bTag = document.createElement("span");
        bTag.className = "tag";
        bTag.textContent = data.branch;
        badges.append(bTag);
        if (!branchInput.value && data.branch !== "main" && data.branch !== "master" && data.branch !== "HEAD") {
          branchInput.value = data.branch;
        }
      }

      if (data.compareUrl && !prLinkBadge.dataset.pinned) {
        prLinkBadge.href = data.compareUrl;
        prLinkBadge.textContent = "Compare PR ↗";
        prLinkBadge.hidden = false;
      }

      const modified = Array.isArray(data.modified) ? data.modified : [];
      modifiedPaths = new Set(modified.map((m) => m.path));
      const dTag = document.createElement("span");
      dTag.className = `tag ${data.dirty ? "warn" : "live"}`;
      dTag.textContent = data.dirty ? `dirty (${modified.length})` : "clean";
      badges.append(dTag);

      if (readOnly) {
        const roTag = document.createElement("span");
        roTag.className = "tag";
        roTag.textContent = "read-only";
        badges.append(roTag);
      }

      if (data.root) {
        const rootLine = document.createElement("div");
        rootLine.className = "mono note";
        rootLine.textContent = data.root;
        metaBody.append(rootLine);
      }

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
        metaBody.append(mh, mList);
      }

      const commits = Array.isArray(data.commits) ? data.commits : [];
      if (commits.length) {
        const ch = document.createElement("strong");
        ch.style.fontSize = "12.5px";
        ch.textContent = "Recent commits";
        const cList = document.createElement("ul");
        cList.className = "umw-ws-list";
        for (const c of commits.slice(0, 6)) {
          const li = document.createElement("li");
          const sha = document.createElement("code");
          sha.className = "mono";
          sha.textContent = c.shortHash || String(c.hash || "").slice(0, 7);
          const msg = document.createElement("span");
          msg.textContent = c.subject || "";
          li.append(sha, msg);
          cList.append(li);
        }
        metaBody.append(ch, cList);
      }

      if (typeof data.findings === "string" && data.findings.trim()) {
        const fh = document.createElement("strong");
        fh.style.fontSize = "12.5px";
        fh.textContent = "notes/findings.md";
        const fBox = document.createElement("div");
        fBox.className = "umw-ws-findings";
        fBox.append(renderMarkdown(data.findings));
        metaBody.append(fh, fBox);
      }
      metaBody.hidden = metaBody.childElementCount === 0;
      renderFileTree();
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const [wsRes, filesRes] = await Promise.all([
          fetch(apiUrl("/api/workspace"), { signal: abort.signal }),
          fetch(apiUrl("/api/workspace/files"), { signal: abort.signal }).catch(() => null),
        ]);
        const data = await wsRes.json();
        if (!wsRes.ok) throw new Error(data.error || `HTTP ${wsRes.status}`);

        if (filesRes && filesRes.ok) {
          const filesData = await filesRes.json();
          const fSig = JSON.stringify(filesData.files || []);
          if (fSig !== lastFilesSig) {
            lastFilesSig = fSig;
            allFiles = Array.isArray(filesData.files) ? filesData.files : [];
            renderFileTree();
          }
        }

        const sig = JSON.stringify(data);
        if (sig !== lastSig) {
          lastSig = sig;
          renderMeta(data);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        setStatus(err.message, "err");
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 5000);
    }

    // Event bindings
    filterInput.oninput = () => renderFileTree();
    textarea.oninput = () => {
      editorDirty = textarea.value !== savedContent;
      updateEditorBar();
    };
    textarea.onkeydown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!saveBtn.disabled) void saveCurrentFile();
      }
    };
    saveBtn.onclick = () => void saveCurrentFile();

    diffBtn.onclick = () => {
      showDiff = !showDiff;
      diffBtn.setAttribute("aria-pressed", String(showDiff));
      void loadDiff();
    };

    gitForm.onsubmit = async (e) => {
      e.preventDefault();
      commitBtn.disabled = true;
      setStatus("Committing…");
      try {
        const res = await fetch(apiUrl("/api/workspace/git/commit"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: commitInput.value.trim() || undefined }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        commitInput.value = "";
        setStatus(`Committed ${data.hash || ""}`.trim(), "ok");
        lastSig = "";
        lastFilesSig = "";
        void poll();
        if (showDiff) void loadDiff();
      } catch (err) {
        setStatus(err.message, "err");
      } finally {
        commitBtn.disabled = readOnly;
      }
    };

    pullBtn.onclick = async () => {
      pullBtn.disabled = true;
      setStatus("Pulling --ff-only…");
      try {
        const res = await fetch(apiUrl("/api/workspace/git/pull"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setStatus(`Pulled ${data.hash || ""}`.trim(), "ok");
        lastSig = "";
        lastFilesSig = "";
        void poll();
      } catch (err) {
        setStatus(err.message, "err");
      } finally {
        pullBtn.disabled = readOnly;
      }
    };

    promoteBtn.onclick = async () => {
      const targetBranch =
        branchInput.value.trim() ||
        `feat/promote-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}`;
      branchInput.value = targetBranch;
      promoteBtn.disabled = true;
      setStatus(`Promoting ${targetBranch}…`);
      try {
        const res = await fetch(apiUrl("/api/workspace/git/promote"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            branch: targetBranch,
            message: commitInput.value.trim() || undefined,
            createPr: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        commitInput.value = "";
        const link = data.prUrl || data.compareUrl;
        if (link) {
          prLinkBadge.href = link;
          prLinkBadge.textContent = data.prNumber ? `PR #${data.prNumber} ↗` : "Open PR ↗";
          prLinkBadge.dataset.pinned = "1";
          prLinkBadge.hidden = false;
        }
        setStatus(
          `Promoted ${data.branch} (${data.shortHash || ""})${data.prNumber ? ` · PR #${data.prNumber}` : ""}`,
          "ok",
        );
        lastSig = "";
        lastFilesSig = "";
        void poll();
      } catch (err) {
        setStatus(err.message, "err");
      } finally {
        promoteBtn.disabled = readOnly;
      }
    };

    pushBtn.onclick = async () => {
      pushBtn.disabled = true;
      setStatus("Pushing…");
      try {
        const res = await fetch(apiUrl("/api/workspace/git/push"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        setStatus(`Pushed ${data.branch || ""}`.trim(), "ok");
      } catch (err) {
        setStatus(err.message, "err");
      } finally {
        pushBtn.disabled = readOnly;
      }
    };

    refreshBtn.onclick = () => {
      lastSig = "";
      lastFilesSig = "";
      void poll();
      if (showDiff) void loadDiff();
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
