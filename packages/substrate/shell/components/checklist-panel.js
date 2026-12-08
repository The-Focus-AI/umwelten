/**
 * Umwelten Shell built-in component: `checklist-panel` (right / center)
 *
 * Live step/plan tracker with overall completion bar, status filter pills,
 * and optional click-to-cycle status updates.
 *
 * Config: `{ title?, steps?: Array<{ id?, title, status, detail? }>,
 *            interactive?: boolean, endpoint?, zone? }`
 * Emits: `shell:select`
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

const STATUS_CYCLE = ["pending", "in_progress", "done", "failed"];

export default {
  name: "checklist-panel",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "checklist-panel";
    const title = config?.title || "Checklist";
    const interactive = config?.interactive !== false;
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let steps = Array.isArray(config?.steps)
      ? config.steps.map((s) => ({ ...s }))
      : [];
    let filter = "all";
    let disposed = false;

    const card = el("section", {
      className: "shell-card",
      style: "display:flex;flex-direction:column;gap:10px;",
      dataset: {
        component: id,
        zone: config?.zone || "right",
        title,
      },
    });

    const countTag = el("span", { className: "tag live", text: "0 / 0" });
    const head = createPanelHead({ title, actions: [countTag] });
    const progressFill = el("div", { className: "umw-progress-fill" });
    const progressBar = el("div", { className: "umw-progress" }, [progressFill]);
    const filters = el("div", { className: "umw-pill-row" });
    const list = el("div", { className: "umw-ck-list" });
    card.append(head, progressBar, filters, list);
    region.append(card);

    function statusTone(status) {
      if (status === "done") return "live";
      if (status === "in_progress") return "info";
      if (status === "failed") return "danger";
      return "warn";
    }

    function render() {
      const doneCount = steps.filter((s) => s.status === "done").length;
      const total = steps.length;
      const pct = total === 0 ? 0 : Math.round((doneCount / total) * 100);
      countTag.textContent = `${doneCount} / ${total} done`;
      progressFill.style.width = `${pct}%`;

      filters.textContent = "";
      for (const f of ["all", "in_progress", "pending", "done", "failed"]) {
        filters.append(
          el("button", {
            className: "btn secondary sm umw-theme-pill",
            text: f,
            attrs: {
              type: "button",
              "aria-pressed": filter === f ? "true" : "false",
            },
            on: {
              click: () => {
                filter = f;
                render();
              },
            },
          }),
        );
      }

      const visible =
        filter === "all" ? steps : steps.filter((s) => s.status === filter);

      list.textContent = "";
      if (visible.length === 0) {
        list.append(
          createEmptyState({
            title: "No steps matching filter",
            description: "Switch filters or add checklist items via config.",
          }),
        );
        return;
      }

      for (const step of visible) {
        const row = el(
          "div",
          {
            className: "umw-ck-item",
            dataset: {
              status: step.status || "pending",
              clickable: interactive ? "true" : "false",
            },
            on: interactive
              ? {
                  click: () => {
                    const idx = STATUS_CYCLE.indexOf(step.status || "pending");
                    step.status =
                      STATUS_CYCLE[(idx + 1) % STATUS_CYCLE.length];
                    emitShellEvent(SHELL_EVENTS.SELECT, {
                      source: id,
                      title: step.title,
                      item: step,
                    });
                    render();
                  },
                }
              : undefined,
          },
          [
            el("div", { className: "umw-ck-left" }, [
              el("span", {
                className: "umw-ck-title",
                text: step.title || "Untitled step",
              }),
            ]),
            el("span", {
              className: `tag ${statusTone(step.status)}`,
              text: step.status || "pending",
            }),
          ],
        );
        list.append(row);
      }
    }

    async function load() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (!res.ok) return;
        const data = await res.json();
        steps = Array.isArray(data) ? data : data.steps || [];
        render();
      } catch {
        // keep inline steps
      }
    }

    render();
    void load();

    return () => {
      disposed = true;
      card.remove();
    };
  },
};
