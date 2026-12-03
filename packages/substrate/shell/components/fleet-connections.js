/**
 * Umwelten Shell built-in component: `fleet-connections`
 *
 * Generic live WebSocket connection status panel. Configured via entry `config`:
 * `{ endpoint?: string, title?: string, pollMs?: number, itemsKey?: string }`.
 * Supports `/api/fleet` (Gaia Hub) and `/api/customer/suppliers` (Mycel).
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

function formatWhen(value) {
  if (!value) return "Never";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : d.toLocaleString();
}

function extractItems(payload, itemsKey) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  if (itemsKey && Array.isArray(payload[itemsKey])) return payload[itemsKey];
  for (const key of ["nodes", "agents", "suppliers", "supplierConnections", "connections", "items"]) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  return [];
}

export default {
  name: "fleet-connections",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const cfg = config && typeof config === "object" ? config : {};
    const endpoint = typeof cfg.endpoint === "string" && cfg.endpoint ? cfg.endpoint : "/api/fleet";
    const titleText = typeof cfg.title === "string" && cfg.title ? cfg.title : "Live Connections";
    const pollMs = typeof cfg.pollMs === "number" && cfg.pollMs >= 500 ? cfg.pollMs : 5000;
    const itemsKey = typeof cfg.itemsKey === "string" ? cfg.itemsKey : undefined;
    const targetUrl = new URL(endpoint, base).href;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "fleet-connections";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;";
    const heading = document.createElement("h2");
    heading.style.margin = "0";
    heading.textContent = titleText;
    const summaryTag = document.createElement("span");
    summaryTag.className = "tag";
    summaryTag.textContent = "0 / 0";
    head.append(heading, summaryTag);

    const list = document.createElement("ul");
    card.append(head, list);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let abort = null;
    let lastSig = "";

    function render(items) {
      const connectedCount = items.filter(
        (it) => it.connected === true || it.online === true || it.status === "connected" || it.status === "online",
      ).length;
      summaryTag.className = `tag ${connectedCount > 0 ? "live" : ""}`;
      summaryTag.textContent = `${connectedCount} / ${items.length} online`;

      if (!items.length) {
        const empty = document.createElement("li");
        empty.className = "note";
        empty.textContent = "No WebSocket peers connected.";
        list.replaceChildren(empty);
        return;
      }

      list.replaceChildren(
        ...items.map((item) => {
          const online =
            item.connected === true ||
            item.online === true ||
            item.status === "connected" ||
            item.status === "online";
          const li = document.createElement("li");
          li.className = "list-row";
          li.style.cursor = "default";

          const dot = document.createElement("span");
          dot.className = `live-dot ${online ? "" : "off"}`;

          const info = document.createElement("div");
          info.style.minWidth = "0";
          const name = document.createElement("span");
          name.className = "name";
          name.textContent = String(item.displayName || item.name || item.id || "peer");

          const sub = document.createElement("span");
          sub.className = "sub";
          if (online) {
            const extra = [];
            if (item.connectedAt) extra.push(`since ${formatWhen(item.connectedAt)}`);
            if (typeof item.inFlight === "number") extra.push(`${item.inFlight} in flight`);
            if (Array.isArray(item.agents)) extra.push(`${item.agents.length} agents`);
            sub.textContent = extra.join(" · ") || "Connected";
          } else {
            const reason = item.lastDisconnectReason ? ` (${item.lastDisconnectReason})` : "";
            sub.textContent = `Offline · last: ${formatWhen(item.lastDisconnectAt)}${reason}`;
          }

          info.append(name, sub);
          const idMeta = document.createElement("span");
          idMeta.className = "meta";
          idMeta.textContent = String(item.id || "");
          li.append(dot, info, idMeta);
          return li;
        }),
      );
    }

    async function poll() {
      if (disposed) return;
      abort?.abort();
      abort = new AbortController();
      try {
        const res = await fetch(targetUrl, { signal: abort.signal });
        const payload = await res.json();
        if (!res.ok) throw new Error(payload?.error || `HTTP ${res.status}`);
        const items = extractItems(payload, itemsKey);
        const sig = JSON.stringify(items);
        if (sig !== lastSig) {
          lastSig = sig;
          render(items);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        const li = document.createElement("li");
        li.className = "note";
        li.style.color = "var(--danger)";
        li.textContent = err.message;
        list.replaceChildren(li);
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, pollMs);
    }

    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      abort?.abort();
      card.remove();
    };
  },
};
