/**
 * Umwelten Shell built-in component: `command-palette` (topbar + Cmd/Ctrl+K + toasts)
 *
 * - Global Cmd+K / Ctrl+K command palette across custom commands, mounted
 *   workbench panels, and theme presets
 * - Floating `shell:notify` toast stack (`data-workbench-ignore="true"`)
 * - In workbench hosts, registers a quiet topbar `"Search ⌘K"` action and hides
 *   its fallback card; on `/shell/solo/command-palette/`, shows a standalone preview.
 *
 * Config: `{ title?, commands?: Array<{ id, label, group?, shortcut?, event?, targetPanel? }>, zone? }`
 * Emits: `shell:command`, `shell:notify`
 * Listens: `shell:notify`
 */
import { serviceKey } from "../substrate/index.js";
import {
  SHELL_EVENTS,
  createPanelHead,
  el,
  emitShellEvent,
  onShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "command-palette",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const id = config?.id || "command-palette";
    const title = config?.title || "Command Palette";
    const customCommands = Array.isArray(config?.commands)
      ? [...config.commands]
      : [];

    let disposed = false;
    let query = "";
    let activeIdx = 0;

    // 1. Standalone fallback card (hidden automatically inside workbench-layout)
    const openBtn = el("button", {
      className: "btn primary sm",
      text: "Open Palette (⌘K)",
      attrs: { type: "button" },
    });
    const toastDemoBtn = el("button", {
      className: "btn secondary sm",
      text: "Sample Toast",
      attrs: { type: "button" },
    });
    const fallbackCard = el(
      "section",
      {
        className: "shell-card",
        style: "display:flex;flex-direction:column;gap:10px;",
        dataset: {
          component: id,
          zone: config?.zone || "center",
          title,
        },
      },
      [
        createPanelHead({
          title,
          badge: { text: "⌘K / Ctrl+K", tone: "info" },
          actions: [openBtn, toastDemoBtn],
        }),
        el("p", {
          className: "note",
          text: "Provides global Cmd+K / Ctrl+K command launching and bottom-right `shell:notify` toasts across every panel.",
        }),
      ],
    );
    region.append(fallbackCard);

    // 2. Backdrop + dialog portal (opted out of layout adoption)
    const searchInput = el("input", {
      className: "input",
      attrs: {
        type: "search",
        placeholder: "Type a command or panel name...",
        "aria-label": "Command search",
      },
    });
    const resultsList = el("div", { className: "umw-cmdk-list" });
    const backdrop = el(
      "div",
      {
        className: "umw-cmdk-backdrop",
        dataset: { workbenchIgnore: "true" },
        attrs: { hidden: true, role: "dialog", "aria-modal": "true" },
      },
      [
        el("div", { className: "umw-cmdk-dialog" }, [
          searchInput,
          resultsList,
        ]),
      ],
    );
    document.body.append(backdrop);

    // 3. Notification toast stack (opted out of layout adoption)
    const toastStack = el("div", {
      className: "umw-toast-stack",
      dataset: { workbenchIgnore: "true" },
      attrs: { "aria-live": "polite" },
    });
    document.body.append(toastStack);

    function showToast(detail = {}) {
      if (disposed) return;
      const toast = el(
        "div",
        {
          className: "umw-toast",
          dataset: { tone: detail.tone || "info" },
        },
        [
          el("div", { className: "umw-toast-head" }, [
            el("span", { text: detail.title || "Notification" }),
            el("button", {
              className: "btn ghost sm",
              text: "×",
              attrs: { type: "button", "aria-label": "Dismiss" },
              on: { click: () => toast.remove() },
            }),
          ]),
          detail.message
            ? el("div", { className: "note", text: String(detail.message) })
            : null,
        ],
      );
      toastStack.append(toast);
      setTimeout(() => {
        if (!disposed) toast.remove();
      }, Number(detail.durationMs || 4200));
    }

    function allCommands() {
      const wb = ctx.get(workbenchKey);
      const panelCmds = (wb?.getState?.()?.panels || []).map((p) => ({
        id: `focus:${p.id}`,
        label: `Focus panel: ${p.title || p.id}`,
        group: p.zone || "panel",
        run: () => wb?.activate?.(p.zone || "center", p.id),
      }));
      return [...customCommands, ...panelCmds];
    }

    function filteredCommands() {
      const q = query.trim().toLowerCase();
      const items = allCommands();
      if (!q) return items;
      return items.filter((c) =>
        `${c.label || ""} ${c.group || ""} ${c.id || ""}`
          .toLowerCase()
          .includes(q),
      );
    }

    function runCommand(cmd) {
      closePalette();
      if (typeof cmd.run === "function") {
        cmd.run();
      } else if (cmd.targetPanel) {
        const wb = ctx.get(workbenchKey);
        wb?.activate?.(cmd.zone || "right", cmd.targetPanel);
      }
      emitShellEvent(SHELL_EVENTS.COMMAND, { source: id, command: cmd });
      showToast({
        title: cmd.label || cmd.id,
        message: cmd.group ? `Ran from ${cmd.group}` : "Command executed",
        tone: "info",
      });
    }

    function renderList() {
      const items = filteredCommands();
      if (activeIdx >= items.length) activeIdx = Math.max(0, items.length - 1);
      resultsList.textContent = "";

      if (items.length === 0) {
        resultsList.append(
          el("div", {
            className: "note",
            style: "padding:10px;",
            text: "No matching commands.",
          }),
        );
        return;
      }

      items.forEach((cmd, idx) => {
        resultsList.append(
          el(
            "button",
            {
              className: "umw-cmdk-item",
              dataset: { active: idx === activeIdx ? "true" : "false" },
              attrs: { type: "button" },
              on: { click: () => runCommand(cmd) },
            },
            [
              el("span", { text: cmd.label || cmd.id }),
              el("span", {
                className: "tag mono",
                text: cmd.shortcut || cmd.group || "cmd",
              }),
            ],
          ),
        );
      });
    }

    function openPalette() {
      backdrop.hidden = false;
      query = "";
      searchInput.value = "";
      activeIdx = 0;
      renderList();
      setTimeout(() => searchInput.focus(), 0);
    }

    function closePalette() {
      backdrop.hidden = true;
    }

    openBtn.addEventListener("click", openPalette);
    toastDemoBtn.addEventListener("click", () => {
      emitShellEvent(SHELL_EVENTS.NOTIFY, {
        title: "Checks complete",
        message: "Sample `shell:notify` toast rendered with active theme tokens.",
        tone: "live",
      });
    });

    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closePalette();
    });

    const onSearchInput = () => {
      query = searchInput.value;
      activeIdx = 0;
      renderList();
    };
    searchInput.addEventListener("input", onSearchInput);

    const onKeyDown = (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        if (backdrop.hidden) openPalette();
        else closePalette();
        return;
      }
      if (backdrop.hidden) return;
      const items = filteredCommands();
      if (ev.key === "Escape") {
        ev.preventDefault();
        closePalette();
      } else if (ev.key === "ArrowDown" && items.length > 0) {
        ev.preventDefault();
        activeIdx = (activeIdx + 1) % items.length;
        renderList();
      } else if (ev.key === "ArrowUp" && items.length > 0) {
        ev.preventDefault();
        activeIdx = (activeIdx - 1 + items.length) % items.length;
        renderList();
      } else if (ev.key === "Enter" && items[activeIdx]) {
        ev.preventDefault();
        runCommand(items[activeIdx]);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    const stopNotify = onShellEvent(SHELL_EVENTS.NOTIFY, (detail) =>
      showToast(detail),
    );

    let disposeAction = () => {};
    let attachedWb = null;
    function attachWorkbench() {
      const wb = ctx.get(workbenchKey);
      if (!wb?.registerAction || attachedWb === wb) return;
      disposeAction();
      attachedWb = wb;
      fallbackCard.dataset.workbenchIgnore = "true";
      fallbackCard.style.display = "none";
      disposeAction = wb.registerAction({
        id: `${id}-trigger`,
        label: "⌘K",
        side: "right",
        tooltip: "Open Command Palette (Cmd/Ctrl+K)",
        onClick: () => openPalette(),
      });
    }

    attachWorkbench();
    const onWbState = () => attachWorkbench();
    window.addEventListener("shell:workbench-state", onWbState);

    return () => {
      disposed = true;
      stopNotify();
      window.removeEventListener("shell:workbench-state", onWbState);
      window.removeEventListener("keydown", onKeyDown);
      searchInput.removeEventListener("input", onSearchInput);
      disposeAction();
      backdrop.remove();
      toastStack.remove();
      delete fallbackCard.dataset.workbenchIgnore;
      fallbackCard.style.display = "";
      fallbackCard.remove();
    };
  },
};
