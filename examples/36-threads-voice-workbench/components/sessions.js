/**
 * Custom Substrate component: `sessions` (left sidebar)
 *
 * Top actions: New conversation, Voice conversation (separate dedicated voice thread),
 * Automations, Plugins.
 * Below: Active DurableAgent threads and Idle DurableAgent threads.
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-sb {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0;
  border: none;
  background: transparent;
  box-shadow: none;
}
.umw-sb-top {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.umw-sb-action {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-2);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}
.umw-sb-action:hover {
  background: var(--bg-subtle);
  color: var(--ink);
}
.umw-sb-action.primary {
  background: var(--action);
  color: var(--on-action);
  font-weight: 600;
  margin-bottom: 4px;
}
.umw-sb-action.primary:hover {
  background: var(--action-hover);
  color: var(--on-action);
}
.umw-sb-action[aria-current="true"] {
  background: var(--surface);
  border-color: var(--border-strong);
  color: var(--ink);
  font-weight: 600;
}
.umw-sb-action-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.umw-sb-badge {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  color: var(--ink-3);
}
.umw-sb-divider {
  height: 1px;
  background: var(--border);
  margin: 2px 0;
}
.umw-sb-group {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.umw-sb-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px;
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ink-3);
}
.umw-sb-thread {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-sm);
  background: transparent;
  color: var(--ink-2);
  font-family: var(--font-sans);
  font-size: var(--text-sm);
  text-align: left;
  cursor: pointer;
}
.umw-sb-thread:hover {
  background: var(--bg-subtle);
  color: var(--ink);
}
.umw-sb-thread[aria-current="true"] {
  background: var(--surface);
  border-color: var(--border-strong);
  color: var(--ink);
  font-weight: 600;
}
.umw-sb-thread-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.umw-sb-pill {
  font-family: var(--font-mono);
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--info-bg);
  border: 1px solid var(--info-border);
  color: var(--info);
  flex-shrink: 0;
}
.umw-sb-pill.live {
  background: var(--live-bg);
  border-color: var(--live-border);
  color: var(--live);
}
.umw-sb-empty {
  padding: 4px 8px;
  font-size: var(--text-xs);
  color: var(--ink-4);
}
.umw-sb-foot {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
`;

export default {
  name: "sessions",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-sb";
    card.dataset.component = "custom:sessions";
    card.dataset.zone = "left";
    card.dataset.order = "5";
    card.dataset.title = "Threads";

    const topNav = document.createElement("div");
    topNav.className = "umw-sb-top";

    const newBtn = document.createElement("button");
    newBtn.type = "button";
    newBtn.className = "umw-sb-action primary";
    newBtn.innerHTML = `<span aria-hidden="true">+</span><span class="umw-sb-action-label">New conversation</span>`;

    const voiceBtn = document.createElement("button");
    voiceBtn.type = "button";
    voiceBtn.className = "umw-sb-action";
    voiceBtn.dataset.navTarget = "custom:voice-conversation";
    const voiceDot = document.createElement("span");
    voiceDot.className = "live-dot off";
    const voiceLabel = document.createElement("span");
    voiceLabel.className = "umw-sb-action-label";
    voiceLabel.textContent = "Voice conversation";
    const voiceBadge = document.createElement("span");
    voiceBadge.className = "umw-sb-badge";
    voiceBadge.textContent = "thread";
    voiceBtn.append(voiceDot, voiceLabel, voiceBadge);

    const autoBtn = document.createElement("button");
    autoBtn.type = "button";
    autoBtn.className = "umw-sb-action";
    autoBtn.dataset.navTarget = "custom:automations";
    const autoIcon = document.createElement("span");
    autoIcon.textContent = "⏱";
    autoIcon.setAttribute("aria-hidden", "true");
    const autoLabel = document.createElement("span");
    autoLabel.className = "umw-sb-action-label";
    autoLabel.textContent = "Automations";
    const autoBadge = document.createElement("span");
    autoBadge.className = "umw-sb-badge";
    autoBadge.textContent = "0";
    autoBtn.append(autoIcon, autoLabel, autoBadge);

    const pluginsBtn = document.createElement("button");
    pluginsBtn.type = "button";
    pluginsBtn.className = "umw-sb-action";
    pluginsBtn.dataset.navTarget = "custom:plugins";
    const pluginsIcon = document.createElement("span");
    pluginsIcon.textContent = "⬡";
    pluginsIcon.setAttribute("aria-hidden", "true");
    const pluginsLabel = document.createElement("span");
    pluginsLabel.className = "umw-sb-action-label";
    pluginsLabel.textContent = "Plugins";
    const pluginsBadge = document.createElement("span");
    pluginsBadge.className = "umw-sb-badge";
    pluginsBadge.textContent = "0";
    pluginsBtn.append(pluginsIcon, pluginsLabel, pluginsBadge);

    topNav.append(newBtn, voiceBtn, autoBtn, pluginsBtn);

    const divider = document.createElement("div");
    divider.className = "umw-sb-divider";

    const activeGroup = document.createElement("div");
    activeGroup.className = "umw-sb-group";
    const activeHead = document.createElement("div");
    activeHead.className = "umw-sb-group-head";
    const activeTitle = document.createElement("span");
    activeTitle.textContent = "Active";
    const activeCount = document.createElement("span");
    activeCount.textContent = "0";
    activeHead.append(activeTitle, activeCount);
    const activeList = document.createElement("div");
    activeList.className = "umw-sb-group";
    activeGroup.append(activeHead, activeList);

    const idleGroup = document.createElement("div");
    idleGroup.className = "umw-sb-group";
    const idleHead = document.createElement("div");
    idleHead.className = "umw-sb-group-head";
    const idleTitle = document.createElement("span");
    idleTitle.textContent = "Idle";
    const idleCount = document.createElement("span");
    idleCount.textContent = "0";
    idleHead.append(idleTitle, idleCount);
    const idleList = document.createElement("div");
    idleList.className = "umw-sb-group";
    idleGroup.append(idleHead, idleList);

    const foot = document.createElement("div");
    foot.className = "umw-sb-foot";
    const subtasksBtn = document.createElement("button");
    subtasksBtn.type = "button";
    subtasksBtn.className = "umw-sb-action";
    const subDot = document.createElement("span");
    subDot.className = "live-dot off";
    const subLabel = document.createElement("span");
    subLabel.className = "umw-sb-action-label";
    subLabel.textContent = "Subtasks & alerts";
    const subBadge = document.createElement("span");
    subBadge.className = "umw-sb-badge";
    subBadge.textContent = "0";
    subtasksBtn.append(subDot, subLabel, subBadge);
    foot.append(subtasksBtn);

    card.append(topNav, divider, activeGroup, idleGroup, foot);
    region.append(card);

    let disposed = false;
    let pollTimer;
    let currentAbort = null;
    let activeCenterId = "custom:voice-conversation";
    let selectedThreadId = null;
    let voiceThreadId = null;
    let voiceMicLive = false;
    let lastSig = "";

    function getWb() {
      try {
        return ctx.get(workbenchKey);
      } catch {
        return null;
      }
    }

    function updateNavCurrent() {
      for (const btn of [voiceBtn, autoBtn, pluginsBtn]) {
        btn.setAttribute("aria-current", btn.dataset.navTarget === activeCenterId ? "true" : "false");
      }
      for (const btn of card.querySelectorAll(".umw-sb-thread")) {
        const tid = Number(btn.dataset.threadId);
        const isCurrent =
          (activeCenterId === "chat" && tid === selectedThreadId) ||
          (activeCenterId === "custom:voice-conversation" && tid === voiceThreadId);
        btn.setAttribute("aria-current", isCurrent ? "true" : "false");
      }
    }

    function makeThreadRow(t, runningForThread, unreadForThread) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "umw-sb-thread";
      btn.dataset.threadId = String(t.id);

      const isBusy = Boolean(t.busy || runningForThread > 0);
      const dot = document.createElement("span");
      dot.className = `live-dot ${isBusy ? "" : "off"}`;
      const title = document.createElement("span");
      title.className = "umw-sb-thread-title";
      title.textContent = t.title || `Thread #${t.id}`;
      btn.append(dot, title);

      if (t.id === voiceThreadId || t.source === "voice") {
        const pill = document.createElement("span");
        pill.className = "umw-sb-pill";
        pill.textContent = "voice";
        btn.append(pill);
      } else if (runningForThread > 0) {
        const pill = document.createElement("span");
        pill.className = "umw-sb-pill live";
        pill.textContent = `${runningForThread} run`;
        btn.append(pill);
      } else if (unreadForThread > 0) {
        const pill = document.createElement("span");
        pill.className = "umw-sb-pill";
        pill.textContent = "new";
        btn.append(pill);
      }

      btn.onclick = () => {
        if (t.id === voiceThreadId) {
          activeCenterId = "custom:voice-conversation";
          updateNavCurrent();
          getWb()?.activate("center", "custom:voice-conversation");
          return;
        }
        selectedThreadId = t.id;
        activeCenterId = "chat";
        updateNavCurrent();
        getWb()?.activate("center", "chat");
        window.dispatchEvent(new CustomEvent("shell:thread-select", { detail: { conversationId: t.id } }));
        void fetch(apiUrl("/api/notifications/read"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ conversationId: t.id }),
        }).catch(() => {});
        void poll();
      };
      return btn;
    }

    function renderSnapshot(st, subs, notifs, autos, srvData, voiceMeta) {
      const conversations = Array.isArray(st?.conversations) ? st.conversations : [];
      if (st?.conversationId !== undefined) selectedThreadId = st.conversationId;
      if (voiceMeta?.conversationId !== undefined) {
        voiceThreadId = voiceMeta.conversationId;
        if (!voiceMicLive) voiceBadge.textContent = `#${voiceThreadId}`;
      }

      const runningByConv = new Map();
      for (const s of subs ?? []) {
        if (s.status === "running") {
          runningByConv.set(s.conversationId, (runningByConv.get(s.conversationId) ?? 0) + 1);
        }
      }
      const unreadByConv = new Map();
      for (const n of notifs ?? []) {
        if (!n.read) {
          unreadByConv.set(n.conversationId, (unreadByConv.get(n.conversationId) ?? 0) + 1);
        }
      }

      const voiceThreadObj = conversations.find((c) => c.id === voiceThreadId || c.source === "voice");
      voiceDot.className = `live-dot ${voiceMicLive || voiceThreadObj?.busy ? "" : "off"}`;

      const listed = conversations.filter((c) => c.id !== voiceThreadId && c.source !== "voice");
      const active = listed.filter((c) => c.busy || (runningByConv.get(c.id) ?? 0) > 0);
      const idle = listed.filter((c) => !c.busy && (runningByConv.get(c.id) ?? 0) === 0);

      activeCount.textContent = String(active.length);
      idleCount.textContent = String(idle.length);

      activeList.replaceChildren(
        ...(active.length
          ? active.map((c) => makeThreadRow(c, runningByConv.get(c.id) ?? 0, unreadByConv.get(c.id) ?? 0))
          : [Object.assign(document.createElement("div"), { className: "umw-sb-empty", textContent: "No active threads" })]),
      );
      idleList.replaceChildren(
        ...(idle.length
          ? idle.map((c) => makeThreadRow(c, 0, unreadByConv.get(c.id) ?? 0))
          : [Object.assign(document.createElement("div"), { className: "umw-sb-empty", textContent: "No idle threads" })]),
      );

      if (Array.isArray(autos)) {
        autoBadge.textContent = String(autos.filter((a) => a.enabled).length);
      }
      const serversCount = Array.isArray(srvData?.servers) ? srvData.servers.length : 0;
      pluginsBadge.textContent = String(serversCount);

      const runningSubs = (subs ?? []).filter((s) => s.status === "running").length;
      const unreadTotal = (notifs ?? []).filter((n) => !n.read).length;
      subDot.className = `live-dot ${runningSubs > 0 ? "" : "off"}`;
      subBadge.textContent = runningSubs > 0 ? `${runningSubs} active` : String(unreadTotal);

      updateNavCurrent();
    }

    async function poll() {
      if (disposed) return;
      currentAbort?.abort();
      currentAbort = new AbortController();
      try {
        const [stRes, subRes, notifRes, autoRes, srvRes, voiceRes] = await Promise.all([
          fetch(apiUrl("/api/state"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/subtasks"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/notifications"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/automations"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/servers"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/voice/thread"), { signal: currentAbort.signal }),
        ]);
        const [st, subData, notifData, autoData, srvData, voiceMeta] = await Promise.all([
          stRes.json(),
          subRes.json().catch(() => ({})),
          notifRes.json().catch(() => ({})),
          autoRes.json().catch(() => ({})),
          srvRes.json().catch(() => ({})),
          voiceRes.json().catch(() => ({})),
        ]);
        const sig = JSON.stringify({
          c: st.conversations,
          id: st.conversationId,
          s: (subData.subtasks ?? []).map((x) => [x.id, x.status]),
          n: (notifData.notifications ?? []).map((x) => [x.id, x.read]),
          a: (autoData.automations ?? []).map((x) => [x.id, x.enabled, x.runCount]),
          p: (srvData.servers ?? []).map((x) => [x.label, x.connected]),
          v: voiceMeta.conversationId,
        });
        if (sig !== lastSig) {
          lastSig = sig;
          renderSnapshot(
            st,
            subData.subtasks,
            notifData.notifications,
            autoData.automations,
            srvData,
            voiceMeta,
          );
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 1100);
    }

    newBtn.onclick = async () => {
      newBtn.disabled = true;
      try {
        const res = await fetch(apiUrl("/api/chat/new"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        const data = await res.json();
        selectedThreadId = data.conversationId;
        activeCenterId = "chat";
        getWb()?.activate("center", "chat");
        window.dispatchEvent(new CustomEvent("shell:thread-new", { detail: { conversationId: data.conversationId } }));
        lastSig = "";
        await poll();
      } finally {
        newBtn.disabled = false;
      }
    };

    for (const btn of [voiceBtn, autoBtn, pluginsBtn]) {
      btn.onclick = () => {
        const target = btn.dataset.navTarget;
        activeCenterId = target;
        updateNavCurrent();
        getWb()?.activate("center", target);
      };
    }

    subtasksBtn.onclick = () => {
      getWb()?.openRightTab("custom:subtasks");
    };

    const onWbState = (e) => {
      if (e?.detail?.activeCenterId) {
        activeCenterId = e.detail.activeCenterId;
        updateNavCurrent();
      }
    };
    const onVoiceStatus = (e) => {
      voiceMicLive = Boolean(e?.detail?.live);
      voiceDot.className = `live-dot ${voiceMicLive ? "" : "off"}`;
      voiceBadge.textContent = voiceMicLive
        ? "on air"
        : voiceThreadId !== null
          ? `#${voiceThreadId}`
          : "thread";
    };
    const onRefresh = () => {
      lastSig = "";
      void poll();
    };

    window.addEventListener("shell:workbench-state", onWbState);
    window.addEventListener("shell:voice-status", onVoiceStatus);
    window.addEventListener("shell:thread-refresh", onRefresh);

    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      currentAbort?.abort();
      window.removeEventListener("shell:workbench-state", onWbState);
      window.removeEventListener("shell:voice-status", onVoiceStatus);
      window.removeEventListener("shell:thread-refresh", onRefresh);
      card.remove();
      style.remove();
    };
  },
};
