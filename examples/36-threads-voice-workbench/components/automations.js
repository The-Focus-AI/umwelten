/**
 * Custom Substrate component: `automations` (center stage)
 *
 * Manage scheduled agent runs, toggle enabled state, and trigger manual runs
 * (which spin up an active thread + background subtask and fire completion alerts).
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-auto {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 420px;
}
.umw-auto-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.umw-auto-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-auto-main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.umw-auto-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.umw-auto-title strong {
  font-size: var(--text-base);
}
.umw-auto-desc {
  margin: 0;
  font-size: var(--text-sm);
  color: var(--ink-2);
}
.umw-auto-meta {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
}
.umw-auto-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
`;

export default {
  name: "automations",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-auto";
    card.dataset.component = "custom:automations";
    card.dataset.zone = "center";
    card.dataset.order = "20";
    card.dataset.title = "Automations";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = "Automations";
    const actions = document.createElement("div");
    actions.className = "umw-panel-actions";
    const refreshBtn = document.createElement("button");
    refreshBtn.type = "button";
    refreshBtn.className = "btn secondary sm";
    refreshBtn.textContent = "Refresh";
    actions.append(refreshBtn);
    head.append(h2, actions);

    const intro = document.createElement("p");
    intro.className = "note";
    intro.textContent =
      "Recurring schedules that spawn an active thread and background subtask when triggered. Click Run now to test a live run.";

    const list = document.createElement("div");
    list.className = "umw-auto-list";

    card.append(head, intro, list);
    region.append(card);

    let disposed = false;

    function getWb() {
      try {
        return ctx.get(workbenchKey);
      } catch {
        return null;
      }
    }

    function render(items) {
      if (!items.length) {
        list.innerHTML = `<p class="note">No automations configured.</p>`;
        return;
      }
      list.replaceChildren(
        ...items.map((item) => {
          const row = document.createElement("div");
          row.className = "umw-auto-card";

          const main = document.createElement("div");
          main.className = "umw-auto-main";
          const title = document.createElement("div");
          title.className = "umw-auto-title";
          const dot = document.createElement("span");
          dot.className = `live-dot ${item.enabled ? "" : "off"}`;
          const strong = document.createElement("strong");
          strong.textContent = item.name;
          const cronTag = document.createElement("span");
          cronTag.className = "tag mono";
          cronTag.textContent = item.schedule;
          const statusTag = document.createElement("span");
          statusTag.className = `tag ${item.enabled ? "live" : ""}`;
          statusTag.textContent = item.enabled ? "enabled" : "paused";
          title.append(dot, strong, cronTag, statusTag);

          const desc = document.createElement("p");
          desc.className = "umw-auto-desc";
          desc.textContent = item.description;

          const meta = document.createElement("div");
          meta.className = "umw-auto-meta";
          const lastRun = item.lastRunAt ? new Date(item.lastRunAt).toLocaleTimeString() : "never";
          meta.textContent = `runs: ${item.runCount} · last run: ${lastRun}`;

          main.append(title, desc, meta);

          const btns = document.createElement("div");
          btns.className = "umw-auto-actions";
          const toggleBtn = document.createElement("button");
          toggleBtn.type = "button";
          toggleBtn.className = "btn secondary sm";
          toggleBtn.textContent = item.enabled ? "Pause" : "Enable";
          toggleBtn.onclick = async () => {
            await fetch(apiUrl(`/api/automations/${encodeURIComponent(item.id)}/toggle`), {
              method: "POST",
              body: "{}",
            });
            window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
            await load();
          };

          const runBtn = document.createElement("button");
          runBtn.type = "button";
          runBtn.className = "btn primary sm";
          runBtn.textContent = "Run now";
          runBtn.onclick = async () => {
            runBtn.disabled = true;
            try {
              const res = await fetch(apiUrl(`/api/automations/${encodeURIComponent(item.id)}/run`), {
                method: "POST",
                body: "{}",
              });
              const data = await res.json();
              const wb = getWb();
              wb?.openRightTab("custom:subtasks");
              window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
              if (data?.conversationId) {
                wb?.activate("center", "chat");
                window.dispatchEvent(
                  new CustomEvent("shell:thread-select", { detail: { conversationId: data.conversationId } }),
                );
              }
              await load();
            } finally {
              runBtn.disabled = false;
            }
          };

          btns.append(toggleBtn, runBtn);
          row.append(main, btns);
          return row;
        }),
      );
    }

    async function load() {
      if (disposed) return;
      const res = await fetch(apiUrl("/api/automations"));
      const data = await res.json();
      if (!disposed) render(data.automations ?? []);
    }

    refreshBtn.onclick = () => void load();
    void load();

    return () => {
      disposed = true;
      card.remove();
      style.remove();
    };
  },
};
