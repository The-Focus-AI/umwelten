/**
 * Umwelten Shell built-in component: `diff-viewer` (center stage)
 *
 * Unified / Split code diff viewer across changed files with `+N / -M` badges
 * and copy-patch support.
 *
 * Config: `{ title?, files?: Array<{ path, status?, additions?, deletions?, hunks }>,
 *            mode?: "unified"|"split", endpoint?, zone? }`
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

export default {
  name: "diff-viewer",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "diff-viewer";
    const title = config?.title || "Diff Viewer";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let files = Array.isArray(config?.files) ? [...config.files] : [];
    let selectedPath = files[0]?.path || null;
    let mode = config?.mode === "split" ? "split" : "unified";
    let disposed = false;

    const card = el("section", {
      className: "shell-card",
      style: "display:flex;flex-direction:column;gap:10px;",
      dataset: {
        component: id,
        zone: config?.zone || "center",
        title,
      },
    });

    const modeBtn = el("button", {
      className: "btn secondary sm",
      text: mode === "unified" ? "Split view" : "Unified view",
      attrs: { type: "button" },
    });
    const copyBtn = el("button", {
      className: "btn ghost sm",
      text: "Copy patch",
      attrs: { type: "button" },
    });

    const head = createPanelHead({ title, actions: [modeBtn, copyBtn] });
    const filesRow = el("div", { className: "umw-df-files" });
    const hunksWrap = el("div", {
      style: "display:flex;flex-direction:column;gap:10px;",
    });
    card.append(head, filesRow, hunksWrap);
    region.append(card);

    function formatPatchText(file) {
      if (!file) return "";
      const out = [`--- a/${file.path}`, `+++ b/${file.path}`];
      for (const h of file.hunks || []) {
        out.push(h.header || "@@");
        for (const ln of h.lines || []) {
          const sig = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
          out.push(`${sig}${ln.text ?? ""}`);
        }
      }
      return out.join("\n");
    }

    function render() {
      modeBtn.textContent = mode === "unified" ? "Split view" : "Unified view";
      filesRow.textContent = "";
      hunksWrap.textContent = "";

      if (files.length === 0) {
        hunksWrap.append(
          createEmptyState({
            title: "No diff hunks",
            description: "Modified files and patch hunks will render here.",
          }),
        );
        return;
      }

      const activeFile =
        files.find((f) => f.path === selectedPath) ?? files[0];
      selectedPath = activeFile?.path ?? null;

      for (const f of files) {
        const isSel = f.path === selectedPath;
        filesRow.append(
          el(
            "button",
            {
              className: "btn secondary sm umw-df-file",
              attrs: {
                type: "button",
                "aria-pressed": isSel ? "true" : "false",
              },
              on: {
                click: () => {
                  selectedPath = f.path;
                  emitShellEvent(SHELL_EVENTS.SELECT, {
                    source: id,
                    title: f.path,
                    item: f,
                  });
                  render();
                },
              },
            },
            [
              el("span", { className: "mono", text: f.path }),
              el("span", {
                className: "note mono",
                text: `+${f.additions ?? 0}/-${f.deletions ?? 0}`,
              }),
            ],
          ),
        );
      }

      for (const hunk of activeFile?.hunks || []) {
        const linesWrap = el("div", { className: "umw-df-lines" });
        const lines = Array.isArray(hunk.lines) ? hunk.lines : [];

        if (mode === "unified") {
          for (const ln of lines) {
            const sig = ln.type === "add" ? "+" : ln.type === "del" ? "-" : " ";
            linesWrap.append(
              el(
                "div",
                {
                  className: "umw-df-line",
                  dataset: { type: ln.type || "ctx" },
                },
                [
                  el("span", {
                    className: "umw-df-ln",
                    text: ln.oldNo !== undefined ? String(ln.oldNo) : "",
                  }),
                  el("span", {
                    className: "umw-df-ln",
                    text: ln.newNo !== undefined ? String(ln.newNo) : "",
                  }),
                  el("span", { className: "umw-df-ln", text: sig }),
                  el("span", { text: ln.text ?? "" }),
                ],
              ),
            );
          }
        } else {
          for (const ln of lines) {
            const leftCell = el(
              "div",
              {
                className: "umw-df-split-row",
                dataset: { type: ln.type === "del" ? "del" : "ctx" },
              },
              [
                el("span", {
                  className: "umw-df-ln",
                  text:
                    ln.type === "add"
                      ? ""
                      : ln.oldNo !== undefined
                        ? String(ln.oldNo)
                        : "",
                }),
                el("span", { text: ln.type === "add" ? "" : (ln.text ?? "") }),
              ],
            );
            const rightCell = el(
              "div",
              {
                className: "umw-df-split-row",
                dataset: { type: ln.type === "add" ? "add" : "ctx" },
              },
              [
                el("span", {
                  className: "umw-df-ln",
                  text:
                    ln.type === "del"
                      ? ""
                      : ln.newNo !== undefined
                        ? String(ln.newNo)
                        : "",
                }),
                el("span", { text: ln.type === "del" ? "" : (ln.text ?? "") }),
              ],
            );
            linesWrap.append(
              el("div", { className: "umw-df-split" }, [leftCell, rightCell]),
            );
          }
        }

        hunksWrap.append(
          el("div", { className: "umw-df-hunk" }, [
            el("div", {
              className: "umw-df-hunk-head",
              text: hunk.header || "@@",
            }),
            linesWrap,
          ]),
        );
      }
    }

    modeBtn.addEventListener("click", () => {
      mode = mode === "unified" ? "split" : "unified";
      render();
    });

    copyBtn.addEventListener("click", async () => {
      const activeFile = files.find((f) => f.path === selectedPath) ?? files[0];
      if (!activeFile) return;
      try {
        await navigator.clipboard?.writeText(formatPatchText(activeFile));
        copyBtn.textContent = "Copied";
        setTimeout(() => {
          if (!disposed) copyBtn.textContent = "Copy patch";
        }, 1200);
      } catch {
        // ignore clipboard unavailability
      }
    });

    async function load() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (!res.ok) return;
        const data = await res.json();
        files = Array.isArray(data) ? data : data.files || [];
        render();
      } catch {
        // retain inline files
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
