/**
 * Umwelten Shell built-in component: `approval-gate` (right pane + topbar badge)
 *
 * Human-in-the-loop (HITL) approval queue for pending tool calls, shell
 * commands, or external writes. Registers a quiet topbar badge when inside
 * `workbench-layout` via reactive `ctx.declare({ inject: [workbenchKey] })`.
 *
 * Config: `{ title?, items?, endpoint?, decisionEndpoint?, zone? }`
 * Emits: `shell:approval-decision`, `shell:notify`
 */
import { serviceKey } from "../substrate/index.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createPanelHead,
  el,
  emitShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "approval-gate",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "approval-gate";
    const title = config?.title || "Approvals";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let items = Array.isArray(config?.items) ? [...config.items] : [];
    let filter = "pending";
    let disposed = false;
    let updateActionBadge = () => {};

    const card = el("section", {
      className: "shell-card",
      style: "display:flex;flex-direction:column;gap:10px;",
      dataset: {
        component: id,
        zone: config?.zone || "right",
        title,
      },
    });

    const approveAllBtn = el("button", {
      className: "btn primary sm",
      text: "Approve all",
      attrs: { type: "button" },
    });
    const head = createPanelHead({ title, actions: [approveAllBtn] });

    const tabs = el("div", { className: "umw-pill-row" });
    const list = el("div", { className: "umw-ap-list" });
    card.append(head, tabs, list);
    region.append(card);

    async function decide(item, decision, note = "") {
      item.status = decision;
      item.note = note;
      if (config?.decisionEndpoint) {
        try {
          await fetch(apiUrl(config.decisionEndpoint), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: item.id, decision, note }),
          });
        } catch {
          // retain optimistic UI update in standalone/offline mode
        }
      }
      emitShellEvent(SHELL_EVENTS.APPROVAL_DECISION, {
        source: id,
        id: item.id,
        decision,
        note,
        item,
      });
      emitShellEvent(SHELL_EVENTS.NOTIFY, {
        title: decision === "approved" ? "Action approved" : "Action rejected",
        message: `${item.tool || item.title} (${decision})`,
        tone: decision === "approved" ? "live" : "warn",
      });
      updateActionBadge();
      render();
    }

    function render() {
      const pendingCount = items.filter((it) => it.status === "pending").length;
      approveAllBtn.hidden = pendingCount === 0;

      tabs.textContent = "";
      for (const mode of ["pending", "resolved", "all"]) {
        const count =
          mode === "pending"
            ? pendingCount
            : mode === "resolved"
              ? items.length - pendingCount
              : items.length;
        tabs.append(
          el("button", {
            className: "btn secondary sm umw-theme-pill",
            text: `${mode} (${count})`,
            attrs: {
              type: "button",
              "aria-pressed": filter === mode ? "true" : "false",
            },
            on: {
              click: () => {
                filter = mode;
                render();
              },
            },
          }),
        );
      }

      const visible = items.filter((it) => {
        if (filter === "pending") return it.status === "pending";
        if (filter === "resolved") return it.status !== "pending";
        return true;
      });

      list.textContent = "";
      if (visible.length === 0) {
        list.append(
          createEmptyState({
            title:
              filter === "pending"
                ? "No pending approvals"
                : "No approval records match",
            description:
              "Tool calls needing human confirmation will appear here automatically.",
          }),
        );
        return;
      }

      for (const item of visible) {
        const riskTone =
          item.risk === "high"
            ? "danger"
            : item.risk === "medium"
              ? "warn"
              : "info";
        const statusTone =
          item.status === "approved"
            ? "live"
            : item.status === "rejected"
              ? "danger"
              : "warn";

        const noteInput = el("input", {
          className: "input",
          attrs: {
            type: "text",
            placeholder: "Optional reviewer note...",
            value: item.note || "",
          },
        });

        const row = el(
          "div",
          {
            className: "umw-ap-item",
            dataset: { risk: item.risk || "low" },
          },
          [
            el("div", { className: "umw-ap-head" }, [
              el("strong", { text: item.title || item.tool || "Tool call" }),
              el("div", { className: "umw-pill-row" }, [
                item.risk
                  ? el("span", {
                      className: `tag ${riskTone}`,
                      text: `${item.risk} risk`,
                    })
                  : null,
                el("span", {
                  className: `tag ${statusTone}`,
                  text: item.status || "pending",
                }),
              ]),
            ]),
            item.summary
              ? el("div", { className: "note", text: item.summary })
              : null,
            item.preview
              ? el("pre", {
                  className: "umw-ap-code",
                  text:
                    typeof item.preview === "string"
                      ? item.preview
                      : JSON.stringify(item.preview, null, 2),
                })
              : null,
          ],
        );

        if (item.status === "pending") {
          row.append(
            el("div", { className: "umw-ap-actions" }, [
              noteInput,
              el("button", {
                className: "btn primary sm",
                text: "Approve",
                attrs: { type: "button" },
                on: { click: () => void decide(item, "approved", noteInput.value) },
              }),
              el("button", {
                className: "btn danger sm",
                text: "Reject",
                attrs: { type: "button" },
                on: { click: () => void decide(item, "rejected", noteInput.value) },
              }),
            ]),
          );
        } else if (item.note) {
          row.append(
            el("div", { className: "note mono", text: `Note: ${item.note}` }),
          );
        }
        list.append(row);
      }
    }

    approveAllBtn.addEventListener("click", () => {
      const pending = items.filter((it) => it.status === "pending");
      for (const item of pending) {
        void decide(item, "approved");
      }
    });

    async function load() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (!res.ok) return;
        const data = await res.json();
        items = Array.isArray(data) ? data : data.items || [];
        updateActionBadge();
        render();
      } catch {
        // retain inline items
      }
    }

    let disposeAction = () => {};
    let attachedWb = null;
    function attachWorkbench() {
      const wb = ctx.get(workbenchKey);
      if (!wb?.registerAction || attachedWb === wb) return;
      disposeAction();
      attachedWb = wb;
      const sync = () => {
        const pending = items.filter((it) => it.status === "pending").length;
        disposeAction = wb.registerAction({
          id: `${id}-action`,
          label: "Approvals",
          side: "right",
          tooltip: "Open pending HITL approvals",
          badge: pending > 0 ? String(pending) : undefined,
          onClick: () => wb.openRightTab(id),
        });
      };
      updateActionBadge = sync;
      sync();
    }

    attachWorkbench();
    const onWbState = () => attachWorkbench();
    window.addEventListener("shell:workbench-state", onWbState);

    render();
    void load();

    return () => {
      disposed = true;
      window.removeEventListener("shell:workbench-state", onWbState);
      updateActionBadge = () => {};
      disposeAction();
      card.remove();
    };
  },
};
