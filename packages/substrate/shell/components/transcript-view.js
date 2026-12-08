/**
 * Umwelten Shell built-in component: `transcript-view` (center pane)
 *
 * Lightweight read-only beat/message viewer with safe Markdown rendering,
 * inline topic-shift dividers, collapsible tool pills, and errored-turn banners.
 *
 * Config: `{ title?, sessionTitle?, beats?, endpoint?, selectedBeat?, zone? }`
 * Emits: `shell:beat-select`
 * Listens: `shell:beat-select`, `shell:session-select`
 */
import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createErrorBanner,
  createPanelHead,
  el,
  emitShellEvent,
  onShellEvent,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "transcript-view",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "transcript-view";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let sessionTitle = config?.sessionTitle || config?.title || "Transcript";
    let beats = Array.isArray(config?.beats) ? [...config.beats] : [];
    let selectedBeat = config?.selectedBeat ?? beats[0]?.index ?? null;
    let disposed = false;

    const card = el("section", {
      className: "shell-card",
      style: "display:flex;flex-direction:column;gap:12px;",
      dataset: {
        component: id,
        zone: config?.zone || "center",
        title: config?.title || "Transcript",
      },
    });

    const countTag = el("span", { className: "tag info", text: `${beats.length} beats` });
    const headWrap = el("div");
    const listWrap = el("div", { className: "umw-tv-list" });
    card.append(headWrap, listWrap);
    region.append(card);

    function render() {
      headWrap.textContent = "";
      countTag.textContent = `${beats.length} beats`;
      headWrap.append(
        createPanelHead({
          title: sessionTitle,
          actions: [countTag],
        }),
      );

      listWrap.textContent = "";
      if (beats.length === 0) {
        listWrap.append(
          createEmptyState({
            title: "No beats recorded yet",
            description: "Select a thread or session to inspect its beat transcript.",
          }),
        );
        return;
      }

      for (const beat of beats) {
        if (beat.topicShift) {
          listWrap.append(
            el("div", {
              className: "umw-tv-divider",
              text:
                typeof beat.topicShift === "string"
                  ? `Topic shift · ${beat.topicShift}`
                  : "Topic shift detected",
            }),
          );
        }

        const isSelected =
          selectedBeat !== null && Number(selectedBeat) === Number(beat.index);

        const beatEl = el("article", {
          className: "umw-tv-beat",
          dataset: { selected: isSelected ? "true" : "false" },
          attrs: { tabindex: "0" },
          on: {
            click: () => {
              selectedBeat = beat.index;
              emitShellEvent(SHELL_EVENTS.BEAT_SELECT, {
                source: id,
                beatIndex: beat.index,
                beat,
              });
              render();
            },
          },
        });

        const statusTone =
          beat.error || beat.status === "error"
            ? "danger"
            : beat.status === "waiting_on_user"
              ? "warn"
              : beat.status === "finished"
                ? "live"
                : "info";

        beatEl.append(
          el("div", { className: "umw-tv-meta" }, [
            el("span", {
              className: "umw-tv-user",
              text: `#${beat.index} · ${beat.prompt || "(empty prompt)"}`,
            }),
            beat.status || beat.error
              ? el("span", {
                  className: `tag ${statusTone}`,
                  text: beat.error ? "error" : String(beat.status),
                })
              : null,
          ]),
        );

        const tools = Array.isArray(beat.toolCalls) ? beat.toolCalls : [];
        if (tools.length > 0) {
          const toolRow = el("div", { className: "umw-tv-tools" });
          for (const t of tools) {
            toolRow.append(
              el("span", {
                className: "tag dark mono",
                text: typeof t === "string" ? t : t.name || "tool",
              }),
            );
          }
          beatEl.append(toolRow);
        }

        if (beat.error) {
          beatEl.append(
            createErrorBanner({
              title: "Assistant turn failed",
              message: String(beat.error),
            }),
          );
        }

        if (beat.answer) {
          const mdHost = el("div", { className: "umw-md-body" });
          mdHost.append(renderMarkdown(String(beat.answer)));
          beatEl.append(mdHost);
        } else if (!beat.error) {
          beatEl.append(
            el("div", { className: "note", text: "Waiting for assistant reply..." }),
          );
        }

        listWrap.append(beatEl);
      }
    }

    async function loadFrom(url) {
      if (disposed || !url) return;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const data = await res.json();
        sessionTitle = data.title || sessionTitle;
        beats = Array.isArray(data) ? data : data.beats || [];
        if (beats.length > 0 && selectedBeat === null) {
          selectedBeat = beats[0].index;
        }
        render();
      } catch {
        // retain current view on transient fetch failure
      }
    }

    const stopBeat = onShellEvent(SHELL_EVENTS.BEAT_SELECT, (detail) => {
      if (detail && detail.source !== id && detail.beatIndex !== undefined) {
        selectedBeat = detail.beatIndex;
        render();
      }
    });

    const stopSession = onShellEvent(SHELL_EVENTS.SESSION_SELECT, (detail) => {
      if (!detail) return;
      if (detail.title) sessionTitle = detail.title;
      if (Array.isArray(detail.item?.beats)) {
        beats = detail.item.beats;
        selectedBeat = beats[0]?.index ?? null;
        render();
      } else if (config?.endpoint && detail.id !== undefined) {
        const url = new URL(apiUrl(config.endpoint));
        url.searchParams.set("sessionId", String(detail.id));
        void loadFrom(url.toString());
      }
    });

    render();
    if (config?.endpoint) void loadFrom(apiUrl(config.endpoint));

    return () => {
      disposed = true;
      stopBeat();
      stopSession();
      card.remove();
    };
  },
};
