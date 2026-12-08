/**
 * Custom Substrate component: `subtasks` (right drawer + notifications + toasts)
 *
 * - Right pane drawer showing all background subtasks, live progress, logs, and manual spawn form
 * - Registers topbar Notifications bell action with unread badge & popover
 * - Emits floating completion toasts and `shell:subtask-done` + `shell:thread-refresh` events
 */

import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

const STYLE_CSS = `
.umw-sub-drawer {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.umw-sub-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-sub-form-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.umw-sub-form-row .input {
  flex: 1;
}
.umw-sub-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.umw-sub-item {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-sub-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.umw-sub-bar {
  height: 5px;
  border-radius: 999px;
  background: var(--bg-subtle);
  overflow: hidden;
}
.umw-sub-bar-fill {
  height: 100%;
  background: var(--live);
  transition: width 220ms ease;
}
.umw-sub-logs {
  margin: 0;
  padding: 6px 8px;
  border-radius: var(--r-sm);
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  max-height: 110px;
  overflow-y: auto;
}
.umw-toast-stack {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(360px, calc(100vw - 32px));
  pointer-events: none;
}
.umw-toast {
  pointer-events: auto;
  padding: 10px 12px;
  border: 1px solid var(--live-border);
  border-radius: var(--r-md);
  background: var(--surface);
  box-shadow: var(--shadow-md);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.umw-toast-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--text-sm);
  font-weight: 600;
}
.umw-notif-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 320px;
  overflow-y: auto;
}
.umw-notif-row {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--r-sm);
  background: var(--bg-subtle);
  cursor: pointer;
  text-align: left;
  width: 100%;
}
.umw-notif-row.unread {
  border-color: var(--live-border);
  background: var(--live-bg);
}
`;

export default {
  name: "subtasks",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const card = document.createElement("section");
    card.className = "shell-card umw-sub-drawer";
    card.dataset.component = "custom:subtasks";
    card.dataset.zone = "right";
    card.dataset.order = "10";
    card.dataset.title = "Subtasks";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = "Background Subtasks";
    const summaryTag = document.createElement("span");
    summaryTag.className = "tag";
    summaryTag.textContent = "0 running";
    head.append(h2, summaryTag);

    // Quick spawn form
    const form = document.createElement("form");
    form.className = "umw-sub-form";
    const formRow = document.createElement("div");
    formRow.className = "umw-sub-form-row";
    const goalInput = document.createElement("input");
    goalInput.className = "input";
    goalInput.placeholder = "Spin up a subtask (e.g. Check bundle size)…";
    const spawnBtn = document.createElement("button");
    spawnBtn.type = "submit";
    spawnBtn.className = "btn primary sm";
    spawnBtn.textContent = "Spin up";
    formRow.append(goalInput, spawnBtn);

    const newThreadHint = document.createElement("div");
    newThreadHint.className = "note";
    newThreadHint.textContent = "Each subtask runs in its own DurableAgent thread and triggers an Alert on completion.";
    form.append(formRow, newThreadHint);

    const list = document.createElement("div");
    list.className = "umw-sub-list";

    card.append(head, form, list);
    region.append(card);

    // Floating toast stack (outside card, removed on dispose)
    const toastStack = document.createElement("div");
    toastStack.className = "umw-toast-stack";
    toastStack.setAttribute("aria-live", "polite");
    document.body.append(toastStack);

    let disposed = false;
    let pollTimer;
    let currentAbort = null;
    let lastSubSig = "";
    let initializedNotifs = false;
    const seenNotifIds = new Set();
    let latestNotifs = [];
    let activeConversationId = 3;

    function getWb() {
      try {
        return ctx.get(workbenchKey);
      } catch {
        return null;
      }
    }

    function openThread(conversationId) {
      const wb = getWb();
      wb?.activate("center", "chat");
      window.dispatchEvent(new CustomEvent("shell:thread-select", { detail: { conversationId } }));
      window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
    }

    async function markNotifRead(id) {
      await fetch(apiUrl("/api/notifications/read"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(id ? { id } : {}),
      }).catch(() => {});
    }

    function showToast(notif) {
      const toast = document.createElement("div");
      toast.className = "umw-toast";

      const tHead = document.createElement("div");
      tHead.className = "umw-toast-head";
      const tTitle = document.createElement("span");
      tTitle.textContent = `✓ ${notif.title}`;
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "btn ghost sm";
      closeBtn.textContent = "×";
      closeBtn.onclick = () => toast.remove();
      tHead.append(tTitle, closeBtn);

      const body = document.createElement("div");
      body.className = "note";
      body.textContent = `${notif.threadTitle}: ${notif.summary}`;

      const tActions = document.createElement("div");
      tActions.style.cssText = "display:flex;gap:6px;";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn primary sm";
      openBtn.textContent = "Open thread";
      openBtn.onclick = async () => {
        await markNotifRead(notif.id);
        openThread(notif.conversationId);
        toast.remove();
        void poll();
      };
      const inspectBtn = document.createElement("button");
      inspectBtn.type = "button";
      inspectBtn.className = "btn secondary sm";
      inspectBtn.textContent = "Inspect";
      inspectBtn.onclick = () => {
        getWb()?.openRightTab("custom:subtasks");
        toast.remove();
      };
      tActions.append(openBtn, inspectBtn);

      toast.append(tHead, body, tActions);
      toastStack.prepend(toast);
      setTimeout(() => {
        if (toast.isConnected) toast.remove();
      }, 7500);
    }

    function renderSubtasks(items) {
      const running = items.filter((s) => s.status === "running").length;
      summaryTag.className = `tag ${running > 0 ? "live" : ""}`;
      summaryTag.textContent = `${running} running · ${items.length} total`;

      if (!items.length) {
        list.innerHTML = `<p class="note">No background subtasks yet.</p>`;
        return;
      }

      list.replaceChildren(
        ...items.map((s) => {
          const item = document.createElement("div");
          item.className = "umw-sub-item";

          const top = document.createElement("div");
          top.className = "umw-sub-top";
          const title = document.createElement("strong");
          title.style.fontSize = "13px";
          title.textContent = s.title;
          const status = document.createElement("span");
          status.className = `tag ${s.status === "running" ? "live" : s.status === "done" ? "info" : ""}`;
          status.textContent = s.status;
          top.append(title, status);

          const meta = document.createElement("div");
          meta.className = "note mono";
          meta.style.fontSize = "11px";
          meta.textContent = `${s.id} · thread #${s.conversationId} · source:${s.source}`;

          const pct =
            s.status === "done"
              ? 100
              : s.status === "error" || s.status === "cancelled"
                ? 100
                : Math.min(90, 20 + (s.logs?.length ?? 1) * 15);
          const bar = document.createElement("div");
          bar.className = "umw-sub-bar";
          const fill = document.createElement("div");
          fill.className = "umw-sub-bar-fill";
          fill.style.width = `${pct}%`;
          bar.append(fill);

          const stage = document.createElement("div");
          stage.className = "note";
          stage.textContent =
            s.status === "done"
              ? s.summary || "Completed"
              : s.status === "cancelled"
                ? "Cancelled"
                : s.status === "error"
                  ? s.summary || "Failed"
                  : s.logs?.[s.logs.length - 1] || "Running on DurableAgent…";

          const logs = document.createElement("details");
          const sum = document.createElement("summary");
          sum.className = "note";
          sum.style.cursor = "pointer";
          sum.textContent = `Logs (${(s.logs ?? []).length})`;
          const pre = document.createElement("pre");
          pre.className = "umw-sub-logs";
          pre.textContent = (s.logs ?? []).join("\n");
          logs.append(sum, pre);

          const btns = document.createElement("div");
          btns.style.cssText = "display:flex;gap:6px;";
          const openBtn = document.createElement("button");
          openBtn.type = "button";
          openBtn.className = "btn secondary sm";
          openBtn.textContent = "Open thread";
          openBtn.onclick = () => openThread(s.conversationId);
          btns.append(openBtn);

          if (s.status === "running") {
            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "btn danger sm";
            cancelBtn.textContent = "Cancel";
            cancelBtn.onclick = async () => {
              await fetch(apiUrl(`/api/subtasks/${encodeURIComponent(s.id)}/cancel`), {
                method: "POST",
                body: "{}",
              });
              window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
              void poll();
            };
            btns.append(cancelBtn);
          }

          item.append(top, meta, bar, stage, logs, btns);
          return item;
        }),
      );
    }

    // Topbar bell action via optional shell:workbench service
    let disposeBell = null;
    let lastUnreadBadge = 0;
    function syncBellAction(unreadCount) {
      lastUnreadBadge = unreadCount;
      const wb = getWb();
      if (!wb || typeof wb.registerAction !== "function") return;
      disposeBell = wb.registerAction({
        id: "notifications",
        label: "Alerts",
        side: "right",
        badge: unreadCount > 0 ? String(unreadCount) : undefined,
        tooltip: "Subtask completion notifications",
        onClick: (ev) => {
          const wrap = document.createElement("div");
          wrap.className = "umw-notif-list";
          if (!latestNotifs.length) {
            wrap.innerHTML = `<p class="note">No notifications yet.</p>`;
          } else {
            const clearBtn = document.createElement("button");
            clearBtn.type = "button";
            clearBtn.className = "btn ghost sm";
            clearBtn.style.alignSelf = "flex-end";
            clearBtn.textContent = "Mark all read";
            clearBtn.onclick = async () => {
              await markNotifRead();
              wb.closePopover();
              window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
              void poll();
            };
            wrap.append(clearBtn);

            for (const n of latestNotifs) {
              const row = document.createElement("button");
              row.type = "button";
              row.className = `umw-notif-row ${n.read ? "" : "unread"}`;
              const nTitleWrap = document.createElement("div");
              const nStrong = document.createElement("strong");
              nStrong.textContent = n.title;
              nTitleWrap.append(nStrong);
              const nSub = document.createElement("div");
              nSub.className = "note";
              nSub.textContent = `${n.threadTitle} · ${n.summary}`;
              row.append(nTitleWrap, nSub);
              row.onclick = async () => {
                await markNotifRead(n.id);
                wb.closePopover();
                openThread(n.conversationId);
                void poll();
              };
              wrap.append(row);
            }
          }
          wb.openPopover({
            id: "notifications",
            anchor: ev?.currentTarget,
            title: "Notifications",
            content: wrap,
            width: 340,
          });
        },
      });
    }
    const onWbReady = () => {
      if (!disposed && !disposeBell) syncBellAction(lastUnreadBadge);
    };
    syncBellAction(0);
    window.addEventListener("shell:workbench-state", onWbReady);

    async function poll() {
      if (disposed) return;
      currentAbort?.abort();
      currentAbort = new AbortController();
      try {
        const [subRes, notifRes, stRes] = await Promise.all([
          fetch(apiUrl("/api/subtasks"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/notifications"), { signal: currentAbort.signal }),
          fetch(apiUrl("/api/state"), { signal: currentAbort.signal }),
        ]);
        const [subData, notifData, stData] = await Promise.all([
          subRes.json(),
          notifRes.json(),
          stRes.json(),
        ]);
        if (stData?.conversationId !== undefined) {
          activeConversationId = stData.conversationId;
        }
        const subs = subData.subtasks ?? [];
        const sig = JSON.stringify(subs.map((x) => [x.id, x.status, (x.logs ?? []).length]));
        if (sig !== lastSubSig) {
          lastSubSig = sig;
          renderSubtasks(subs);
          window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
        }

        const notifs = notifData.notifications ?? [];
        latestNotifs = notifs;
        if (!initializedNotifs) {
          for (const n of notifs) seenNotifIds.add(n.id);
          initializedNotifs = true;
        } else {
          for (const n of notifs) {
            if (!seenNotifIds.has(n.id)) {
              seenNotifIds.add(n.id);
              showToast(n);
              window.dispatchEvent(new CustomEvent("shell:subtask-done", { detail: n }));
              window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
            }
          }
        }
        syncBellAction(notifData.unreadCount ?? 0);
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
      }
    }

    function schedule() {
      if (disposed) return;
      pollTimer = setTimeout(async () => {
        await poll();
        schedule();
      }, 1000);
    }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const title = goalInput.value.trim();
      if (!title) return;
      spawnBtn.disabled = true;
      try {
        const res = await fetch(apiUrl("/api/subtasks"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title,
            prompt: title,
          }),
        });
        await res.json();
        goalInput.value = "";
        window.dispatchEvent(new CustomEvent("shell:thread-refresh"));
        await poll();
      } finally {
        spawnBtn.disabled = false;
      }
    };

    const onThreadSelect = (e) => {
      const id = Number(e?.detail?.conversationId);
      if (Number.isFinite(id)) activeConversationId = id;
    };
    window.addEventListener("shell:thread-select", onThreadSelect);
    window.addEventListener("shell:thread-new", onThreadSelect);

    void poll().then(schedule);

    return () => {
      disposed = true;
      clearTimeout(pollTimer);
      currentAbort?.abort();
      window.removeEventListener("shell:workbench-state", onWbReady);
      window.removeEventListener("shell:thread-select", onThreadSelect);
      window.removeEventListener("shell:thread-new", onThreadSelect);
      disposeBell?.();
      toastStack.remove();
      card.remove();
      style.remove();
    };
  },
};
