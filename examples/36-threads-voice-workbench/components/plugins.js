/**
 * Custom Substrate component: `plugins` (center stage)
 *
 * Wired to serveAgent's real `/api/servers` endpoints: connect MCP/A2A plugins,
 * inspect discovered tools & skills, refresh capabilities, or disconnect.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const STYLE_CSS = `
.umw-plug {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 420px;
}
.umw-plug-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-plug-form .input {
  flex: 1;
  min-width: 150px;
}
.umw-plug-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 10px;
}
.umw-plug-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
}
.umw-plug-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.umw-plug-name {
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
}
.umw-plug-url {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.umw-plug-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
  flex-wrap: wrap;
}
`;

export default {
  name: "plugins",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-plug";
    card.dataset.component = "custom:plugins";
    card.dataset.zone = "center";
    card.dataset.order = "30";
    card.dataset.title = "Plugins";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = "Plugins & MCP Connections";
    const countTag = document.createElement("span");
    countTag.className = "tag";
    countTag.textContent = "0 connected";
    head.append(h2, countTag);

    const intro = document.createElement("p");
    intro.className = "note";
    intro.textContent = "Connect live MCP or A2A plugin URLs to give the DurableAgent additional tools and skills.";

    const form = document.createElement("form");
    form.className = "umw-plug-form";
    const labelInput = document.createElement("input");
    labelInput.className = "input";
    labelInput.placeholder = "Label (e.g. focus-skills)";
    const urlInput = document.createElement("input");
    urlInput.className = "input mono";
    urlInput.placeholder = "https://skills.thefocus.ai/mcp";
    const addBtn = document.createElement("button");
    addBtn.type = "submit";
    addBtn.className = "btn primary sm";
    addBtn.textContent = "Connect plugin";
    form.append(labelInput, urlInput, addBtn);

    const errLine = document.createElement("div");
    errLine.className = "note";
    errLine.style.color = "var(--danger)";
    errLine.hidden = true;

    const grid = document.createElement("div");
    grid.className = "umw-plug-grid";

    card.append(head, intro, form, errLine, grid);
    region.append(card);

    let disposed = false;

    function render(data) {
      const servers = data?.servers ?? [];
      const skills = data?.skills ?? [];
      countTag.className = `tag ${servers.length > 0 ? "live" : ""}`;
      countTag.textContent = `${servers.length} connected · ${skills.length} skills`;

      if (!servers.length) {
        grid.innerHTML = `<p class="note">No external MCP/A2A plugins connected yet. Connect one above (for example your local Lab 35 MCP server or Focus Skills).</p>`;
        return;
      }

      grid.replaceChildren(
        ...servers.map((s) => {
          const item = document.createElement("div");
          item.className = "umw-plug-card";

          const top = document.createElement("div");
          top.className = "umw-plug-head";
          const nameWrap = document.createElement("div");
          nameWrap.className = "umw-plug-name";
          const dot = document.createElement("span");
          dot.className = `live-dot ${s.connected ? "" : "off"}`;
          const name = document.createElement("span");
          name.textContent = s.label;
          nameWrap.append(dot, name);

          const kindTag = document.createElement("span");
          kindTag.className = "tag info";
          kindTag.textContent = s.kind || "mcp";
          top.append(nameWrap, kindTag);

          const urlEl = document.createElement("div");
          urlEl.className = "umw-plug-url";
          urlEl.textContent = s.url;

          if (s.error) {
            const errEl = document.createElement("div");
            errEl.className = "note";
            errEl.style.color = "var(--danger)";
            errEl.textContent = s.error;
            item.append(top, urlEl, errEl);
          } else {
            item.append(top, urlEl);
          }

          if (s.auth?.url) {
            const authLink = document.createElement("a");
            authLink.href = s.auth.url;
            authLink.target = "_blank";
            authLink.rel = "noopener noreferrer";
            authLink.className = "btn primary sm";
            authLink.textContent = "Complete OAuth sign-in ↗";
            item.append(authLink);
          }

          const foot = document.createElement("div");
          foot.className = "umw-plug-foot";
          const cap = document.createElement("span");
          cap.className = "tag mono";
          const toolsCount = Array.isArray(s.tools) ? s.tools.length : 0;
          const skillsCount = skills.filter((sk) => sk.server === s.label).length;
          cap.textContent = `${toolsCount} tools · ${skillsCount} skills`;

          const btns = document.createElement("div");
          btns.style.cssText = "display:flex;gap:6px;";
          const refreshBtn = document.createElement("button");
          refreshBtn.type = "button";
          refreshBtn.className = "btn secondary sm";
          refreshBtn.textContent = "Refresh";
          refreshBtn.onclick = async () => {
            await fetch(apiUrl(`/api/servers/${encodeURIComponent(s.label)}/refresh`), { method: "POST" });
            await load();
          };
          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "btn danger sm";
          removeBtn.textContent = "Disconnect";
          removeBtn.onclick = async () => {
            await fetch(apiUrl(`/api/servers/${encodeURIComponent(s.label)}`), { method: "DELETE" });
            window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
            await load();
          };
          btns.append(refreshBtn, removeBtn);
          foot.append(cap, btns);

          item.append(foot);
          return item;
        }),
      );
    }

    async function load() {
      if (disposed) return;
      const res = await fetch(apiUrl("/api/servers"));
      const data = await res.json();
      if (!disposed) render(data);
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const url = urlInput.value.trim();
      const label = labelInput.value.trim();
      if (!url) return;
      errLine.hidden = true;
      addBtn.disabled = true;
      try {
        const res = await fetch(apiUrl("/api/servers"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url, ...(label ? { label } : {}) }),
        });
        const data = await res.json();
        if (!res.ok || data.error) {
          errLine.textContent = data.error || `Failed to connect (${res.status})`;
          errLine.hidden = false;
        } else {
          labelInput.value = "";
          urlInput.value = "";
        }
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
        await load();
      } finally {
        addBtn.disabled = false;
      }
    };

    void load();

    return () => {
      disposed = true;
      card.remove();
      style.remove();
    };
  },
};
