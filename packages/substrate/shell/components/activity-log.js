/**
 * Umwelten Shell built-in component: `activity-log`
 *
 * Config: `{ title?, entries?: Array<{ ts, level, source, message }>, endpoint?, pollMs?, zone? }`
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "activity-log",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "activity-log";
    const title = config?.title || "Activity Log";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let entries = Array.isArray(config?.entries) ? [...config.entries] : [];
    let levelFilter = "all";
    let textFilter = "";
    let paused = false;
    let disposed = false;
    let pollTimer;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const actions = document.createElement("div");
    actions.className = "umw-panel-actions";
    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "btn secondary sm";
    pauseBtn.textContent = "Pause";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn ghost sm";
    clearBtn.textContent = "Clear";
    actions.append(pauseBtn, clearBtn);
    head.append(h2, actions);

    const controls = document.createElement("div");
    controls.className = "umw-dt-toolbar";
    const pills = document.createElement("div");
    pills.className = "umw-log-pills";
    const pillBtns = new Map();
    for (const lvl of ["all", "info", "warn", "error"]) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn secondary sm umw-log-pill";
      b.dataset.level = lvl;
      b.textContent = lvl.toUpperCase();
      b.onclick = () => {
        levelFilter = lvl;
        render();
      };
      pillBtns.set(lvl, b);
      pills.append(b);
    }
    const filterIn = document.createElement("input");
    filterIn.type = "search";
    filterIn.className = "input";
    filterIn.placeholder = "Search events…";
    controls.append(pills, filterIn);

    const list = document.createElement("ul");
    list.className = "umw-log-list";

    card.append(head, controls, list);
    region.append(card);

    function render() {
      for (const [lvl, b] of pillBtns.entries()) {
        b.setAttribute("aria-pressed", lvl === levelFilter ? "true" : "false");
      }
      const q = textFilter.trim().toLowerCase();
      const visible = entries.filter((ev) => {
        const lvl = String(ev.level || "info").toLowerCase();
        if (levelFilter !== "all" && lvl !== levelFilter) return false;
        if (q) {
          const hay = `${ev.source || ""} ${ev.message || ""} ${lvl}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (visible.length === 0) {
        const empty = document.createElement("li");
        empty.className = "umw-log-row note";
        empty.textContent = "No matching events.";
        list.replaceChildren(empty);
        return;
      }

      list.replaceChildren(
        ...visible.map((ev) => {
          const li = document.createElement("li");
          li.className = "umw-log-row";
          const ts = document.createElement("span");
          ts.className = "mono";
          ts.textContent = String(ev.ts || "—");
          const lvl = String(ev.level || "info").toLowerCase();
          const badge = document.createElement("span");
          badge.className =
            lvl === "error" ? "tag danger" : lvl === "warn" ? "tag warn" : "tag info";
          badge.textContent = lvl;
          const msg = document.createElement("span");
          msg.textContent = ev.source ? `[${ev.source}] ${ev.message}` : String(ev.message || "");
          li.append(ts, badge, msg);
          return li;
        }),
      );
    }

    filterIn.oninput = () => {
      textFilter = filterIn.value;
      render();
    };
    pauseBtn.onclick = () => {
      paused = !paused;
      pauseBtn.textContent = paused ? "Resume" : "Pause";
    };
    clearBtn.onclick = () => {
      entries = [];
      render();
    };

    const onLocalAction = (e) => {
      if (paused) return;
      entries.unshift({
        ts: new Date().toLocaleTimeString(),
        level: "info",
        source: e?.detail?.source || "form",
        message: JSON.stringify(e?.detail?.values || e?.detail || {}),
      });
      render();
    };
    window.addEventListener("shell:form-submit", onLocalAction);

    async function poll() {
      if (disposed || !config?.endpoint) return;
      if (!paused) {
        try {
          const res = await fetch(apiUrl(config.endpoint));
          if (res.ok) {
            const data = await res.json();
            entries = Array.isArray(data) ? data : Array.isArray(data.entries) ? data.entries : [];
            render();
          }
        } catch {
          /* ignore */
        }
      }
      if (!disposed) {
        pollTimer = setTimeout(poll, Math.max(1500, config?.pollMs || 3500));
      }
    }

    render();
    if (config?.endpoint) void poll();

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      window.removeEventListener("shell:form-submit", onLocalAction);
      card.remove();
    };
  },
};
