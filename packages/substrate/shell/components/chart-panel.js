/**
 * Umwelten Shell built-in component: `chart-panel` (center / right)
 *
 * Zero-dependency theme-aware SVG charts built on `svgEl()` supporting:
 *   - `"line"` (multi-series curves + legend + axis grid)
 *   - `"bar"` (vertical grouped/single bars with labels)
 *   - `"distribution"` (horizontal progress/probability bars)
 *
 * Config: `{ title?, subtitle?, type?: "line"|"bar"|"distribution",
 *            labels?, series?, endpoint?, zone? }`
 */
import { serviceKey } from "../substrate/index.js";
import {
  createEmptyState,
  createPanelHead,
  el,
  svgEl,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const SERIES_COLORS = [
  "var(--accent)",
  "var(--info)",
  "var(--live)",
  "var(--warn)",
  "var(--danger)",
];

export default {
  name: "chart-panel",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "chart-panel";
    const title = config?.title || "Metrics Chart";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    let chartType = config?.type || "line";
    let labels = Array.isArray(config?.labels) ? [...config.labels] : [];
    let series = Array.isArray(config?.series) ? [...config.series] : [];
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

    const modeWrap = el("div", { className: "umw-panel-actions" });
    const head = createPanelHead({
      title,
      subtitle: config?.subtitle,
      actions: [modeWrap],
    });
    const body = el("div", { className: "umw-ch-wrap" });
    card.append(head, body);
    region.append(card);

    function renderSvgLine() {
      const W = 560;
      const H = 200;
      const padL = 38;
      const padR = 14;
      const padT = 16;
      const padB = 28;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;

      const allVals = series.flatMap((s) => s.values || []);
      const min = Math.min(0, ...allVals);
      const max = Math.max(1, ...allVals);
      const span = max - min || 1;

      const svg = svgEl("svg", {
        viewBox: `0 0 ${W} ${H}`,
        className: "umw-ch-svg",
        role: "img",
        "aria-label": title,
      });

      for (let i = 0; i <= 4; i++) {
        const y = padT + (i / 4) * plotH;
        const val = max - (i / 4) * span;
        svg.append(
          svgEl("line", {
            x1: padL,
            y1: y,
            x2: W - padR,
            y2: y,
            stroke: "var(--border)",
            "stroke-dasharray": i === 4 ? undefined : "3 3",
          }),
        );
        svg.append(
          svgEl(
            "text",
            {
              x: padL - 6,
              y: y + 4,
              "text-anchor": "end",
              fill: "var(--ink-3)",
              "font-size": 10,
              "font-family": "var(--font-mono)",
            },
            [val.toFixed(max <= 2 ? 1 : 0)],
          ),
        );
      }

      series.forEach((s, idx) => {
        const color = s.color || SERIES_COLORS[idx % SERIES_COLORS.length];
        const vals = s.values || [];
        if (vals.length === 0) return;
        const pts = vals.map((v, i) => {
          const x =
            vals.length === 1
              ? padL + plotW / 2
              : padL + (i / (vals.length - 1)) * plotW;
          const y = padT + plotH - ((v - min) / span) * plotH;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        });
        svg.append(
          svgEl("polyline", {
            fill: "none",
            stroke: color,
            "stroke-width": 2.2,
            "stroke-linejoin": "round",
            "stroke-linecap": "round",
            points: pts.join(" "),
          }),
        );
        vals.forEach((v, i) => {
          const x =
            vals.length === 1
              ? padL + plotW / 2
              : padL + (i / (vals.length - 1)) * plotW;
          const y = padT + plotH - ((v - min) / span) * plotH;
          svg.append(
            svgEl("circle", {
              cx: x.toFixed(1),
              cy: y.toFixed(1),
              r: 3,
              fill: color,
            }),
          );
        });
      });

      const n = Math.max(labels.length, series[0]?.values?.length || 0);
      for (let i = 0; i < n; i++) {
        if (!labels[i]) continue;
        const x = n <= 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW;
        svg.append(
          svgEl(
            "text",
            {
              x: x.toFixed(1),
              y: H - 8,
              "text-anchor": "middle",
              fill: "var(--ink-3)",
              "font-size": 10,
              "font-family": "var(--font-mono)",
            },
            [labels[i]],
          ),
        );
      }

      return svg;
    }

    function renderSvgBar() {
      const W = 560;
      const H = 200;
      const padL = 38;
      const padR = 14;
      const padT = 16;
      const padB = 28;
      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const s = series[0] || { values: [] };
      const vals = s.values || [];
      const max = Math.max(1, ...vals);

      const svg = svgEl("svg", {
        viewBox: `0 0 ${W} ${H}`,
        className: "umw-ch-svg",
        role: "img",
        "aria-label": title,
      });

      const count = Math.max(vals.length, 1);
      const slot = plotW / count;
      const barW = Math.min(38, Math.max(10, slot * 0.58));

      vals.forEach((v, i) => {
        const h = (v / max) * plotH;
        const x = padL + i * slot + (slot - barW) / 2;
        const y = padT + plotH - h;
        svg.append(
          svgEl("rect", {
            x: x.toFixed(1),
            y: y.toFixed(1),
            width: barW.toFixed(1),
            height: h.toFixed(1),
            rx: 3,
            fill: s.color || SERIES_COLORS[0],
          }),
        );
        svg.append(
          svgEl(
            "text",
            {
              x: (x + barW / 2).toFixed(1),
              y: Math.max(12, y - 4).toFixed(1),
              "text-anchor": "middle",
              fill: "var(--ink-2)",
              "font-size": 10,
              "font-family": "var(--font-mono)",
            },
            [String(v)],
          ),
        );
        if (labels[i]) {
          svg.append(
            svgEl(
              "text",
              {
                x: (x + barW / 2).toFixed(1),
                y: H - 8,
                "text-anchor": "middle",
                fill: "var(--ink-3)",
                "font-size": 10,
                "font-family": "var(--font-mono)",
              },
              [labels[i]],
            ),
          );
        }
      });
      return svg;
    }

    function renderDistribution() {
      const wrap = el("div", { className: "umw-ch-dist" });
      const s = series[0] || { values: [] };
      const vals = s.values || [];
      const max = Math.max(1, ...vals);
      vals.forEach((v, i) => {
        const pct = Math.max(0, Math.min(100, Math.round((v / max) * 100)));
        const color = SERIES_COLORS[i % SERIES_COLORS.length];
        wrap.append(
          el("div", { className: "umw-ch-dist-row" }, [
            el("span", {
              className: "mono",
              style: "font-size:var(--text-xs);color:var(--ink);",
              text: labels[i] || `Item ${i + 1}`,
            }),
            el("div", { className: "umw-progress" }, [
              el("div", {
                className: "umw-progress-fill",
                style: `width:${pct}%;background:${color};`,
              }),
            ]),
            el("span", {
              className: "note mono",
              style: "text-align:right;",
              text: String(v),
            }),
          ]),
        );
      });
      return wrap;
    }

    function render() {
      modeWrap.textContent = "";
      for (const m of ["line", "bar", "distribution"]) {
        modeWrap.append(
          el("button", {
            className: "btn secondary sm umw-theme-pill",
            text: m,
            attrs: {
              type: "button",
              "aria-pressed": chartType === m ? "true" : "false",
            },
            on: {
              click: () => {
                chartType = m;
                render();
              },
            },
          }),
        );
      }

      body.textContent = "";
      if (series.length === 0) {
        body.append(
          createEmptyState({
            title: "No chart data",
            description: "Provide `series` and `labels` in config or `endpoint`.",
          }),
        );
        return;
      }

      if (chartType === "distribution") {
        body.append(renderDistribution());
      } else if (chartType === "bar") {
        body.append(renderSvgBar());
      } else {
        body.append(renderSvgLine());
      }

      if (chartType === "line" && series.length > 0) {
        const legend = el("div", { className: "umw-ch-legend" });
        series.forEach((s, idx) => {
          const color = s.color || SERIES_COLORS[idx % SERIES_COLORS.length];
          legend.append(
            el("span", { className: "umw-ch-legend-item" }, [
              el("span", {
                className: "umw-ch-swatch",
                style: `background:${color};`,
              }),
              el("span", { text: s.name || `Series ${idx + 1}` }),
            ]),
          );
        });
        body.append(legend);
      }
    }

    async function load() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.labels)) labels = data.labels;
        if (Array.isArray(data.series)) series = data.series;
        render();
      } catch {
        // retain inline data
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
