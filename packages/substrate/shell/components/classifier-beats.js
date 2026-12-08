/**
 * Umwelten Shell built-in component: `classifier-beats` (right inspector)
 *
 * Fast System 1 classifier lens for conversation turns:
 *   - Session pulse header with SVG health strip & auto-title
 *   - Beat timeline rows with calibrated status, quality, topic-shift & error badges
 *   - Probability breakdown bars (`is_over`, `topic_shift`, `has_open_loops`)
 *   - Visible error banner + "New thread" recovery action
 *   - Optional per-beat System 2 side Q&A
 *
 * Config: `{ title?, autoTitle?, stateTag?, beats?, lastError?, endpoint?,
 *            classifyEndpoint?, askEndpoint?, newThreadEndpoint?, zone? }`
 * Emits: `shell:beat-select`, `shell:thread-refresh`
 * Listens: `shell:beat-select`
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
  svgEl,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "classifier-beats",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "classifier-beats";
    const title = config?.title || "Classifier Beats";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let beats = Array.isArray(config?.beats) ? [...config.beats] : [];
    let autoTitle = config?.autoTitle || "";
    let lastError = config?.lastError || "";
    let selectedIndex = beats[beats.length - 1]?.index ?? null;
    let qaReply = "";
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

    const classifyBtn = el("button", {
      className: "btn secondary sm",
      text: "Re-score",
      attrs: { type: "button" },
    });
    const newThreadBtn = el("button", {
      className: "btn ghost sm",
      text: "New thread",
      attrs: { type: "button" },
    });

    const head = createPanelHead({
      title,
      actions: [classifyBtn, newThreadBtn],
    });
    const body = el("div", {
      style: "display:flex;flex-direction:column;gap:10px;",
    });
    card.append(head, body);
    region.append(card);

    function pulseColor(beat) {
      if (beat.error || beat.quality === "needs_work") return "var(--danger)";
      if (beat.topicShift || beat.status === "waiting_on_user") return "var(--warn)";
      if (beat.status === "waiting_on_agent") return "var(--info)";
      return "var(--live)";
    }

    function buildPulseSvg(items) {
      const count = Math.max(items.length, 1);
      const w = Math.max(120, count * 20 + 8);
      const svg = svgEl("svg", {
        viewBox: `0 0 ${w} 24`,
        width: w,
        height: 24,
        "aria-label": "Beat health strip",
      });
      items.forEach((b, idx) => {
        const cx = 12 + idx * 20;
        const selected = Number(selectedIndex) === Number(b.index);
        if (idx > 0) {
          svg.append(
            svgEl("line", {
              x1: cx - 14,
              y1: 12,
              x2: cx - 6,
              y2: 12,
              stroke: "var(--border-strong)",
              "stroke-width": 1.5,
            }),
          );
        }
        svg.append(
          svgEl("circle", {
            cx,
            cy: 12,
            r: selected ? 6 : 4.5,
            fill: pulseColor(b),
            stroke: selected ? "var(--ink)" : "var(--surface)",
            "stroke-width": selected ? 2 : 1,
          }),
        );
      });
      return svg;
    }

    function renderProbabilityBar(label, value, tone = "var(--action)") {
      const pct = Math.max(0, Math.min(100, Math.round(Number(value || 0) * 100)));
      return el("div", { className: "umw-cb-bar-row" }, [
        el("span", { text: label }),
        el("div", { className: "umw-progress" }, [
          el("div", {
            className: "umw-progress-fill",
            style: `width:${pct}%;background:${tone};`,
          }),
        ]),
        el("span", { className: "note", text: `${pct}%` }),
      ]);
    }

    function render() {
      body.textContent = "";

      if (lastError) {
        body.append(
          createErrorBanner({
            title: "Session error",
            message: lastError,
            actionLabel: "New thread",
            onAction: () => void triggerNewThread(),
          }),
        );
      }

      if (beats.length === 0) {
        body.append(
          createEmptyState({
            title: "No classified beats",
            description: "Send a message or load a session to score beats.",
          }),
        );
        return;
      }

      const active =
        beats.find((b) => Number(b.index) === Number(selectedIndex)) ??
        beats[beats.length - 1];
      selectedIndex = active?.index ?? null;

      const overallTone = active?.error
        ? "danger"
        : active?.status === "waiting_on_user"
          ? "warn"
          : active?.status === "finished"
            ? "live"
            : "info";

      body.append(
        el("div", { className: "umw-cb-pulse" }, [
          el("div", { style: "display:flex;flex-direction:column;gap:3px;min-width:0;" }, [
            el("div", {
              className: "mono",
              style: "font-size:var(--text-sm);font-weight:600;color:var(--ink);",
              text: autoTitle || active?.title || "Active session",
            }),
            el("span", {
              className: `tag ${overallTone}`,
              text: active?.error ? "error" : active?.status || "scored",
            }),
          ]),
          buildPulseSvg(beats),
        ]),
      );

      const list = el("div", { className: "umw-cb-list" });
      for (const b of beats) {
        const isSel = Number(b.index) === Number(selectedIndex);
        const tagTone = b.error
          ? "danger"
          : b.topicShift
            ? "warn"
            : b.quality === "satisfied" || b.status === "finished"
              ? "live"
              : "info";
        const tagText = b.error
          ? "error"
          : b.topicShift
            ? "shift"
            : b.quality || b.status || "ok";

        list.append(
          el(
            "button",
            {
              className: "umw-cb-row",
              attrs: {
                type: "button",
                "aria-selected": isSel ? "true" : "false",
              },
              on: {
                click: () => {
                  selectedIndex = b.index;
                  emitShellEvent(SHELL_EVENTS.BEAT_SELECT, {
                    source: id,
                    beatIndex: b.index,
                    beat: b,
                  });
                  render();
                },
              },
            },
            [
              el("span", {
                className: "umw-tr-title",
                text: `#${b.index} · ${b.prompt || "(turn)"}`,
              }),
              el("span", { className: `tag ${tagTone}`, text: tagText }),
            ],
          ),
        );
      }
      body.append(list);

      if (active) {
        const scores = active.scores || {
          isOver: active.status === "finished" ? 0.91 : 0.14,
          topicShift: active.topicShift ? 0.89 : 0.09,
          openLoops: active.error ? 0.95 : active.status === "finished" ? 0.08 : 0.72,
        };
        body.append(
          el("div", { className: "umw-cb-bars" }, [
            renderProbabilityBar("p(is_over)", scores.isOver, "var(--live)"),
            renderProbabilityBar("p(topic_shift)", scores.topicShift, "var(--warn)"),
            renderProbabilityBar(
              "p(open_loops)",
              scores.openLoops,
              active.error ? "var(--danger)" : "var(--info)",
            ),
          ]),
        );

        if (active.error) {
          body.append(
            createErrorBanner({
              title: `Beat #${active.index} error`,
              message: String(active.error),
              actionLabel: "New thread",
              onAction: () => void triggerNewThread(),
            }),
          );
        }

        const qInput = el("input", {
          className: "input",
          attrs: {
            type: "text",
            placeholder: `Ask a side question about beat #${active.index}...`,
          },
        });
        const qBtn = el("button", {
          className: "btn primary sm",
          text: "Ask",
          attrs: { type: "button" },
          on: {
            click: () => void askBeat(active, qInput.value),
          },
        });
        const qaWrap = el("div", { className: "umw-cb-qa" }, [
          el("div", { className: "umw-cb-qa-row" }, [qInput, qBtn]),
        ]);
        if (qaReply) {
          const mdBox = el("div", { className: "umw-md-body" });
          mdBox.append(renderMarkdown(qaReply));
          qaWrap.append(mdBox);
        }
        body.append(qaWrap);
      }
    }

    async function askBeat(beat, question) {
      const trimmed = question.trim();
      if (!trimmed) return;
      if (config?.askEndpoint) {
        try {
          const res = await fetch(apiUrl(config.askEndpoint), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ beatIndex: beat.index, question: trimmed }),
          });
          if (res.ok) {
            const data = await res.json();
            qaReply = data.answer || JSON.stringify(data);
            render();
            return;
          }
        } catch {
          // fallback below
        }
      }
      qaReply = `Beat **#${beat.index}** (${beat.status || "scored"}): ${trimmed}`;
      render();
    }

    async function triggerNewThread() {
      const endpoint = config?.newThreadEndpoint || "/api/chat/new";
      try {
        await fetch(apiUrl(endpoint), { method: "POST" });
      } catch {
        // emit local reset signal even offline
      }
      lastError = "";
      emitShellEvent(SHELL_EVENTS.THREAD_REFRESH, { source: id });
      render();
    }

    async function load() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (!res.ok) return;
        const data = await res.json();
        beats = Array.isArray(data) ? data : data.beats || [];
        autoTitle = data.title || autoTitle;
        lastError = data.error || "";
        render();
      } catch {
        // keep current state
      }
    }

    classifyBtn.addEventListener("click", () => {
      if (config?.classifyEndpoint) {
        void fetch(apiUrl(config.classifyEndpoint), { method: "POST" }).then(() =>
          load(),
        );
      } else {
        void load();
      }
    });
    newThreadBtn.addEventListener("click", () => void triggerNewThread());

    const stopBeat = onShellEvent(SHELL_EVENTS.BEAT_SELECT, (detail) => {
      if (detail && detail.source !== id && detail.beatIndex !== undefined) {
        selectedIndex = detail.beatIndex;
        render();
      }
    });

    render();
    if (config?.endpoint) void load();

    return () => {
      disposed = true;
      stopBeat();
      card.remove();
    };
  },
};
