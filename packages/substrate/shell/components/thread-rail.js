/**
 * Umwelten Shell built-in component: `thread-rail` (left navigation rail)
 *
 * Unified thread & session switcher spanning pinned threads (e.g. voice),
 * active/idle DurableAgent threads, and historical sessions.
 *
 * Config: `{ title?, actions?, threads?, sessions?, activeId?, endpoint?,
 *            sessionsEndpoint?, newEndpoint?, pollMs?, zone? }`
 * Emits: `shell:session-select`, `shell:select`, `shell:thread-refresh`
 * Listens: `shell:thread-refresh`, `shell:session-select`
 */
import { serviceKey } from "../substrate/index.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createPanelHead,
  el,
  emitShellEvent,
  onShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "thread-rail",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "thread-rail";
    const title = config?.title || "Threads";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let threads = Array.isArray(config?.threads) ? [...config.threads] : [];
    let sessions = Array.isArray(config?.sessions) ? [...config.sessions] : [];
    let activeId = config?.activeId || threads[0]?.id || sessions[0]?.id || null;
    let query = "";
    let disposed = false;
    let pollTimer;

    const card = el("section", {
      className: "shell-card",
      style: "display:flex;flex-direction:column;gap:10px;",
      dataset: {
        component: id,
        zone: config?.zone || "left",
        title,
      },
    });

    const newBtn = el("button", {
      className: "btn primary sm",
      text: "+ New",
      attrs: { type: "button" },
    });
    const head = createPanelHead({ title, actions: [newBtn] });

    const searchInput = el("input", {
      className: "input",
      attrs: {
        type: "search",
        placeholder: "Filter threads or sessions...",
        "aria-label": "Filter threads or sessions",
      },
    });

    const body = el("div", { className: "umw-tr-root" });
    card.append(head, searchInput, body);
    region.append(card);

    function selectItem(item, sourceKind) {
      activeId = item.id;
      const detail = {
        source: id,
        kind: sourceKind,
        id: item.id,
        title: item.title || item.id,
        item,
      };
      emitShellEvent(SHELL_EVENTS.SESSION_SELECT, detail);
      emitShellEvent(SHELL_EVENTS.SELECT, {
        source: id,
        title: detail.title,
        item,
      });
      if (item.targetPanel) {
        const wb = ctx.get(workbenchKey);
        wb?.activate?.("center", item.targetPanel);
      }
      render();
    }

    function renderGroup(label, items, sourceKind) {
      const q = query.trim().toLowerCase();
      const filtered = q
        ? items.filter((it) =>
            `${it.title || ""} ${it.subtitle || ""} ${it.harness || ""}`
              .toLowerCase()
              .includes(q),
          )
        : items;
      if (filtered.length === 0) return null;

      const group = el("div", { className: "umw-tr-group" }, [
        el("div", { className: "umw-tr-group-label", text: label }),
      ]);

      for (const item of filtered) {
        const isCurrent = activeId !== null && String(activeId) === String(item.id);
        const statusTone =
          item.status === "running" || item.status === "active"
            ? "live"
            : item.status === "error"
              ? "danger"
              : item.status === "waiting_on_user"
                ? "warn"
                : "";
        const row = el(
          "button",
          {
            className: "umw-tr-row",
            attrs: {
              type: "button",
              ...(isCurrent ? { "aria-current": "true" } : {}),
            },
            on: {
              click: () => selectItem(item, sourceKind),
            },
          },
          [
            el("div", { className: "umw-tr-row-top" }, [
              el("span", {
                className: "umw-tr-title",
                text: item.title || `Thread ${item.id}`,
              }),
              item.unread
                ? el("span", { className: "umw-tr-dot", title: "Unread update" })
                : item.status
                  ? el("span", {
                      className: `tag ${statusTone}`.trim(),
                      text: String(item.status),
                    })
                  : null,
            ]),
            item.subtitle || item.updatedAt
              ? el("div", {
                  className: "note mono",
                  text: item.subtitle || item.updatedAt,
                })
              : null,
          ],
        );
        group.append(row);
      }
      return group;
    }

    function render() {
      body.textContent = "";

      const navActions = Array.isArray(config?.actions) ? config.actions : [];
      if (navActions.length > 0) {
        const wrap = el("div", { className: "umw-tr-actions" });
        for (const act of navActions) {
          const isCurrent =
            activeId !== null && String(activeId) === String(act.id);
          wrap.append(
            el(
              "button",
              {
                className: "umw-tr-btn",
                attrs: {
                  type: "button",
                  ...(isCurrent ? { "aria-current": "true" } : {}),
                },
                on: {
                  click: () => selectItem(act, "action"),
                },
              },
              [
                el("span", { text: act.label || act.id }),
                act.badge !== undefined
                  ? el("span", { className: "tag info", text: String(act.badge) })
                  : null,
              ],
            ),
          );
        }
        body.append(wrap);
      }

      const pinned = threads.filter((t) => t.pinned);
      const active = threads.filter(
        (t) => !t.pinned && (t.status === "running" || t.status === "active"),
      );
      const idle = threads.filter(
        (t) => !t.pinned && t.status !== "running" && t.status !== "active",
      );

      const groups = [
        renderGroup("Pinned", pinned, "thread"),
        renderGroup("Active", active, "thread"),
        renderGroup("Idle Threads", idle, "thread"),
        renderGroup("History", sessions, "session"),
      ].filter(Boolean);

      if (groups.length === 0 && navActions.length === 0) {
        body.append(
          createEmptyState({
            title: "No threads yet",
            description: "Start a fresh conversation or adjust your filter.",
            actionLabel: "New thread",
            onAction: () => createThread(),
          }),
        );
      } else {
        body.append(...groups);
      }
    }

    async function load() {
      if (disposed) return;
      try {
        if (config?.endpoint) {
          const res = await fetch(apiUrl(config.endpoint));
          if (res.ok) {
            const data = await res.json();
            const list = Array.isArray(data)
              ? data
              : Array.isArray(data?.threads)
                ? data.threads
                : Array.isArray(data?.conversations)
                  ? data.conversations
                  : [];
            threads = list.map((t) => ({
              id: t.id ?? t.conversationId,
              title: t.title || `Thread #${t.conversationId ?? t.id}`,
              subtitle:
                t.subtitle ||
                (t.messageCount !== undefined ? `${t.messageCount} msgs` : ""),
              status: t.busy ? "running" : t.status || (t.active ? "active" : "idle"),
              pinned: Boolean(t.pinned || t.threadKey === "voice-conversation"),
              unread: Boolean(t.unread),
            }));
          }
        }
        if (config?.sessionsEndpoint) {
          const res = await fetch(apiUrl(config.sessionsEndpoint));
          if (res.ok) {
            const data = await res.json();
            sessions = Array.isArray(data)
              ? data
              : Array.isArray(data?.sessions)
                ? data.sessions
                : [];
          }
        }
        render();
      } catch {
        render();
      }
    }

    async function createThread() {
      if (config?.newEndpoint) {
        try {
          const res = await fetch(apiUrl(config.newEndpoint), { method: "POST" });
          if (res.ok) {
            const created = await res.json();
            emitShellEvent(SHELL_EVENTS.THREAD_REFRESH, {
              source: id,
              conversationId: created?.conversationId ?? created?.id,
            });
            await load();
            return;
          }
        } catch {
          // fall through to local creation
        }
      }
      const next = {
        id: `t-${Date.now()}`,
        title: `New conversation #${threads.length + 1}`,
        subtitle: "just now",
        status: "active",
      };
      threads = [next, ...threads];
      selectItem(next, "thread");
      emitShellEvent(SHELL_EVENTS.THREAD_REFRESH, { source: id, id: next.id });
    }

    newBtn.addEventListener("click", () => {
      void createThread();
    });
    const onInput = () => {
      query = searchInput.value;
      render();
    };
    searchInput.addEventListener("input", onInput);

    const stopRefresh = onShellEvent(SHELL_EVENTS.THREAD_REFRESH, () => {
      void load();
    });
    const stopSelect = onShellEvent(SHELL_EVENTS.SESSION_SELECT, (detail) => {
      if (detail && detail.source !== id && detail.id !== undefined) {
        activeId = detail.id;
        render();
      }
    });

    render();
    void load();
    if (config?.pollMs && Number(config.pollMs) > 0) {
      pollTimer = setInterval(() => void load(), Number(config.pollMs));
    }

    return () => {
      disposed = true;
      clearInterval(pollTimer);
      stopRefresh();
      stopSelect();
      searchInput.removeEventListener("input", onInput);
      card.remove();
    };
  },
};
