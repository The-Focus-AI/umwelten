/**
 * Custom Substrate component: `typeahead-router` (center stage)
 *
 * Starts as a clean, blank centered text box. As you type, it queries
 * `POST /api/classify` with debounce + AbortController, and dynamically morphs
 * the preview surface into a route-specific interactive visual widget:
 * weather card + SVG hourly curve, SVG chart studio, cron schedule grid,
 * code blueprint diff, background worker monitor, research matrix, or instant pill.
 */

import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, children = []) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (typeof child === "string") el.append(document.createTextNode(child));
    else if (child) el.append(child);
  }
  return el;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const STYLE_CSS = `
.umw-tr-wrap {
  min-height: calc(100vh - 120px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 16px;
}
.umw-tr-box {
  width: 100%;
  max-width: 680px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.umw-tr-composer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--border-strong);
  border-radius: var(--r-lg);
  background: var(--surface);
  box-shadow: var(--shadow-sm);
}
.umw-tr-textarea {
  width: 100%;
  min-height: 68px;
  resize: vertical;
  border: none;
  outline: none;
  background: transparent;
  color: var(--ink);
  font-family: var(--font-sans);
  font-size: var(--text-base);
  line-height: 1.5;
}
.umw-tr-textarea::placeholder {
  color: var(--ink-4);
}
.umw-tr-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.umw-tr-meta {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
}
.umw-tr-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.umw-tr-route-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--bg-subtle);
}
.umw-tr-probs-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.umw-tr-widget-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.umw-tr-chip {
  padding: 5px 10px;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: var(--surface);
  color: var(--ink-2);
  font-size: var(--text-xs);
  cursor: pointer;
}
.umw-tr-chip[aria-pressed="true"] {
  background: var(--ink);
  color: var(--on-action);
  border-color: var(--ink);
}

/* 1. Weather Card */
.umw-w-weather {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px;
  border-radius: var(--r-lg);
  background: linear-gradient(135deg, #0284c7 0%, #1d4ed8 55%, #1e3a8a 100%);
  color: #ffffff;
  box-shadow: var(--shadow-md);
}
.umw-w-weather-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.umw-w-weather-temp {
  font-size: 42px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.03em;
}
.umw-w-weather-sub {
  font-size: var(--text-sm);
  opacity: 0.92;
}
.umw-w-weather-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.umw-w-glass {
  padding: 8px 10px;
  border-radius: var(--r-md);
  background: rgba(255, 255, 255, 0.14);
  backdrop-filter: blur(6px);
  font-size: var(--text-xs);
}
.umw-w-weather .umw-tr-chip {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(255, 255, 255, 0.28);
  color: #ffffff;
}
.umw-w-weather .umw-tr-chip[aria-pressed="true"] {
  background: #ffffff;
  color: #1e3a8a;
  border-color: #ffffff;
}

/* 2. Dark SVG Chart Studio */
.umw-w-chart {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: var(--r-lg);
  background: #0f172a;
  color: #e2e8f0;
  border: 1px solid #1e293b;
}
.umw-w-chart-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.umw-w-chart-kpi {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: #1e293b;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.umw-w-chart .umw-tr-chip {
  background: #1e293b;
  border-color: #334155;
  color: #cbd5e1;
}
.umw-w-chart .umw-tr-chip[aria-pressed="true"] {
  background: #10b981;
  border-color: #10b981;
  color: #022c22;
}

/* 3. Violet Cron Grid */
.umw-w-cron {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid #c4b5fd;
  border-left: 4px solid #7c3aed;
}
.umw-w-cron-days {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 6px;
}
.umw-w-cron-day {
  text-align: center;
  padding: 6px 0;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--ink-3);
  background: var(--bg-subtle);
}
.umw-w-cron-day.on {
  background: #7c3aed;
  border-color: #7c3aed;
  color: #ffffff;
  font-weight: 600;
}
.umw-w-cron-timeline {
  position: relative;
  height: 18px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
}
.umw-w-cron-dot {
  position: absolute;
  top: 50%;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #7c3aed;
  transform: translate(-50%, -50%);
}

/* 4. Engineering Blueprint */
.umw-w-code {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid #93c5fd;
  border-left: 4px solid #2563eb;
}
.umw-w-steps {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.umw-w-step {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
}
.umw-w-diff {
  padding: 8px 10px;
  border-radius: var(--r-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* 5. Background Worker Monitor */
.umw-w-worker {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid #fcd34d;
  border-left: 4px solid #f59e0b;
}

/* 6. Research Matrix */
.umw-w-research {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px;
  border-radius: var(--r-lg);
  background: var(--surface);
  border: 1px solid #f9a8d4;
  border-left: 4px solid #db2777;
}
.umw-w-matrix {
  display: grid;
  grid-template-columns: 110px 1fr 1fr;
  gap: 6px 10px;
  align-items: center;
  padding: 10px;
  border-radius: var(--r-sm);
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: var(--text-xs);
}
.umw-w-bar-track {
  height: 6px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  overflow: hidden;
}

/* 7. Instant Pill */
.umw-w-instant {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 999px;
  background: var(--bg-subtle);
  border: 1px solid var(--border);
  font-size: var(--text-xs);
  color: var(--ink-2);
}

.umw-tr-answer {
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--r-md);
  background: var(--surface);
  font-size: var(--text-sm);
  line-height: 1.55;
}
.umw-tr-answer p:first-child { margin-top: 0; }
.umw-tr-answer p:last-child { margin-bottom: 0; }
`;

function weatherIconSvg(kind) {
  if (kind === "sun") {
    return svgEl("svg", { viewBox: "0 0 48 48", width: 48, height: 48 }, [
      svgEl("circle", { cx: 24, cy: 24, r: 10, fill: "#fde047" }),
      ...[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
        const rad = (deg * Math.PI) / 180;
        return svgEl("line", {
          x1: (24 + Math.cos(rad) * 14).toFixed(1),
          y1: (24 + Math.sin(rad) * 14).toFixed(1),
          x2: (24 + Math.cos(rad) * 19).toFixed(1),
          y2: (24 + Math.sin(rad) * 19).toFixed(1),
          stroke: "#fde047",
          "stroke-width": 2.5,
          "stroke-linecap": "round",
        });
      }),
    ]);
  }
  if (kind === "rain" || kind === "storm") {
    return svgEl("svg", { viewBox: "0 0 48 48", width: 48, height: 48 }, [
      svgEl("path", {
        d: "M14 28h20a7 7 0 0 0 1-13.9A10 10 0 0 0 15.5 12 8 8 0 0 0 14 28Z",
        fill: "#e2e8f0",
      }),
      svgEl("line", { x1: 18, y1: 32, x2: 15, y2: 40, stroke: "#7dd3fc", "stroke-width": 2.5, "stroke-linecap": "round" }),
      svgEl("line", { x1: 25, y1: 32, x2: 22, y2: 40, stroke: "#7dd3fc", "stroke-width": 2.5, "stroke-linecap": "round" }),
      svgEl("line", { x1: 32, y1: 32, x2: 29, y2: 40, stroke: "#7dd3fc", "stroke-width": 2.5, "stroke-linecap": "round" }),
    ]);
  }
  if (kind === "snow") {
    return svgEl("svg", { viewBox: "0 0 48 48", width: 48, height: 48 }, [
      svgEl("path", {
        d: "M14 28h20a7 7 0 0 0 1-13.9A10 10 0 0 0 15.5 12 8 8 0 0 0 14 28Z",
        fill: "#f8fafc",
      }),
      svgEl("circle", { cx: 18, cy: 36, r: 2, fill: "#ffffff" }),
      svgEl("circle", { cx: 25, cy: 38, r: 2, fill: "#ffffff" }),
      svgEl("circle", { cx: 31, cy: 35, r: 2, fill: "#ffffff" }),
    ]);
  }
  return svgEl("svg", { viewBox: "0 0 48 48", width: 48, height: 48 }, [
    svgEl("circle", { cx: 18, cy: 17, r: 7, fill: "#fde047" }),
    svgEl("path", {
      d: "M15 33h19a6.5 6.5 0 0 0 .8-12.9A9 9 0 0 0 17 18.5a7 7 0 0 0-2 14.5Z",
      fill: "#f1f5f9",
    }),
  ]);
}

function hourlyTempCurveSvg(hourly) {
  const pts = hourly?.length ? hourly : [
    { hour: "11a", tempF: 52 },
    { hour: "12p", tempF: 54 },
    { hour: "1p", tempF: 56 },
    { hour: "2p", tempF: 57 },
    { hour: "3p", tempF: 56 },
    { hour: "4p", tempF: 54 },
    { hour: "5p", tempF: 52 },
    { hour: "6p", tempF: 50 },
  ];
  const W = 560;
  const H = 108;
  const padX = 28;
  const temps = pts.map((p) => p.tempF);
  const minT = Math.min(...temps) - 2;
  const maxT = Math.max(...temps) + 2;
  const span = Math.max(1, maxT - minT);

  const coords = pts.map((p, i) => {
    const x = padX + (i / Math.max(1, pts.length - 1)) * (W - padX * 2);
    const y = 66 - ((p.tempF - minT) / span) * 42;
    return { x, y, ...p };
  });

  const linePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(" ");
  const areaPath = `M ${coords[0].x.toFixed(1)} 76 L ${coords.map((c) => `${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(" L ")} L ${coords[coords.length - 1].x.toFixed(1)} 76 Z`;

  return svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: "108" }, [
    svgEl("path", { d: areaPath, fill: "rgba(255,255,255,0.18)" }),
    svgEl("polyline", {
      points: linePoints,
      fill: "none",
      stroke: "#fde047",
      "stroke-width": 2.5,
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    }),
    ...coords.flatMap((c) => [
      svgEl("circle", { cx: c.x.toFixed(1), cy: c.y.toFixed(1), r: 3.5, fill: "#ffffff" }),
      svgEl("text", {
        x: c.x.toFixed(1),
        y: (c.y - 8).toFixed(1),
        "text-anchor": "middle",
        fill: "#ffffff",
        "font-size": 10,
        "font-family": "ui-monospace, monospace",
      }, [`${c.tempF}°`]),
      svgEl("text", {
        x: c.x.toFixed(1),
        y: 96,
        "text-anchor": "middle",
        fill: "rgba(255,255,255,0.78)",
        "font-size": 10,
        "font-family": "ui-monospace, monospace",
      }, [c.hour]),
    ]),
  ]);
}

const CHART_DATASETS = {
  "24h": {
    labels: ["00h", "04h", "08h", "12h", "16h", "20h", "24h"],
    primary: [118, 96, 142, 189, 174, 152, 134],
    secondary: [72, 64, 91, 128, 118, 99, 88],
    peak: "189ms",
    avg: "143ms",
    delta: "-11.4%",
  },
  "7d": {
    labels: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    primary: [148, 162, 139, 196, 171, 121, 128],
    secondary: [98, 110, 94, 134, 119, 82, 86],
    peak: "196ms",
    avg: "152ms",
    delta: "-13.5%",
  },
  "30d": {
    labels: ["W1", "W2", "W3", "W4"],
    primary: [215, 184, 158, 136],
    secondary: [144, 121, 108, 92],
    peak: "215ms",
    avg: "173ms",
    delta: "-36.7%",
  },
};

function renderChartSvg(kind, win) {
  const ds = CHART_DATASETS[win] ?? CHART_DATASETS["7d"];
  const W = 560;
  const H = 152;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxV = Math.max(...ds.primary, ...ds.secondary) * 1.12;

  const nodes = [];
  for (let g = 0; g <= 3; g++) {
    const gy = padT + (g / 3) * innerH;
    const val = Math.round(maxV * (1 - g / 3));
    nodes.push(
      svgEl("line", { x1: padL, y1: gy.toFixed(1), x2: W - padR, y2: gy.toFixed(1), stroke: "#1e293b", "stroke-width": 1 }),
      svgEl("text", { x: padL - 6, y: (gy + 3).toFixed(1), "text-anchor": "end", fill: "#64748b", "font-size": 9, "font-family": "ui-monospace, monospace" }, [String(val)]),
    );
  }

  const xAt = (i) => padL + (i / Math.max(1, ds.labels.length - 1)) * innerW;
  const yAt = (v) => padT + innerH - (v / maxV) * innerH;

  if (kind === "Bar") {
    const slotW = innerW / ds.labels.length;
    const barW = Math.min(20, slotW * 0.32);
    ds.labels.forEach((lbl, i) => {
      const cx = padL + (i + 0.5) * slotW;
      const y1 = yAt(ds.primary[i]);
      const y2 = yAt(ds.secondary[i]);
      nodes.push(
        svgEl("rect", { x: (cx - barW - 2).toFixed(1), y: y1.toFixed(1), width: barW.toFixed(1), height: (padT + innerH - y1).toFixed(1), rx: 3, fill: "#34d399" }),
        svgEl("rect", { x: (cx + 2).toFixed(1), y: y2.toFixed(1), width: barW.toFixed(1), height: (padT + innerH - y2).toFixed(1), rx: 3, fill: "#38bdf8" }),
        svgEl("text", { x: cx.toFixed(1), y: H - 6, "text-anchor": "middle", fill: "#94a3b8", "font-size": 10, "font-family": "ui-monospace, monospace" }, [lbl]),
      );
    });
  } else {
    const p1 = ds.primary.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
    const p2 = ds.secondary.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(" ");
    if (kind === "Area") {
      const baseY = (padT + innerH).toFixed(1);
      const areaD = `M ${xAt(0).toFixed(1)} ${baseY} L ${ds.primary.map((v, i) => `${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`).join(" L ")} L ${xAt(ds.primary.length - 1).toFixed(1)} ${baseY} Z`;
      nodes.push(svgEl("path", { d: areaD, fill: "rgba(52, 211, 153, 0.2)" }));
    }
    nodes.push(
      svgEl("polyline", { points: p2, fill: "none", stroke: "#38bdf8", "stroke-width": 2, "stroke-dasharray": "4 3" }),
      svgEl("polyline", { points: p1, fill: "none", stroke: "#34d399", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round" }),
    );
    ds.labels.forEach((lbl, i) => {
      nodes.push(
        svgEl("circle", { cx: xAt(i).toFixed(1), cy: yAt(ds.primary[i]).toFixed(1), r: 3.5, fill: "#34d399" }),
        svgEl("circle", { cx: xAt(i).toFixed(1), cy: yAt(ds.secondary[i]).toFixed(1), r: 3, fill: "#38bdf8" }),
        svgEl("text", { x: xAt(i).toFixed(1), y: H - 6, "text-anchor": "middle", fill: "#94a3b8", "font-size": 10, "font-family": "ui-monospace, monospace" }, [lbl]),
      );
    });
  }

  return svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", height: "152" }, nodes);
}

const CRON_PRESETS = {
  "Weekdays at 9am": { expr: "0 9 * * 1-5", days: [true, true, true, true, true, false, false], hours: [9], next: ["Mon 09:00", "Tue 09:00", "Wed 09:00"] },
  "Every 6 hours": { expr: "0 */6 * * *", days: [true, true, true, true, true, true, true], hours: [0, 6, 12, 18], next: ["Today 12:00", "Today 18:00", "Tomorrow 00:00"] },
  "Daily at 8am": { expr: "0 8 * * *", days: [true, true, true, true, true, true, true], hours: [8], next: ["Tomorrow 08:00", "In 2d 08:00", "In 3d 08:00"] },
  "On every PR": { expr: "event:pull_request", days: [true, true, true, true, true, true, true], hours: [4, 10, 15, 20], next: ["Trigger: pull_request.opened", "Trigger: pull_request.synchronize", "Queue: immediate"] },
};

export default {
  name: "typeahead-router",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const apiUrl = (path) => new URL(path.replace(/^\//, ""), new URL("../", base)).href;

    const hostNameEl = document.getElementById("host-name");
    if (hostNameEl) hostNameEl.textContent = "Type-Ahead Intent Router";
    document.title = "Type-Ahead Intent Router";

    const style = document.createElement("style");
    style.textContent = STYLE_CSS;
    document.head.append(style);

    const root = document.createElement("section");
    root.className = "umw-tr-wrap";
    root.dataset.component = "custom:typeahead-router";
    root.dataset.zone = "center";
    root.dataset.order = "10";
    root.dataset.title = "Type-Ahead Router";

    const box = el("div", "umw-tr-box");
    const form = el("form", "umw-tr-composer");

    const textarea = document.createElement("textarea");
    textarea.className = "umw-tr-textarea";
    textarea.placeholder = "Try: \"What's the weather in New York?\", \"Plot API latency\", \"Check PRs weekdays at 9am\"…";
    textarea.setAttribute("aria-label", "Prompt input");

    const bar = el("div", "umw-tr-bar");
    const statusText = el("span", "umw-tr-meta", "");

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;gap:6px;";
    const resetBtn = el("button", "btn ghost sm", "Clear");
    resetBtn.type = "button";
    resetBtn.hidden = true;
    const sendBtn = el("button", "btn primary sm", "Run");
    sendBtn.type = "submit";
    actions.append(resetBtn, sendBtn);
    bar.append(statusText, actions);
    form.append(textarea, bar);

    const routePanel = el("div", "umw-tr-panel");
    routePanel.hidden = true;

    const routeStrip = el("div", "umw-tr-route-strip");
    const routeLeft = document.createElement("div");
    routeLeft.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;";
    const routeDot = el("span", "live-dot");
    const routeLabel = el("strong");
    const submodelTag = el("span", "tag info mono");
    const clfMeta = el("span", "tag mono");
    routeLeft.append(routeDot, routeLabel, submodelTag);
    const probsInline = el("div", "umw-tr-probs-inline");
    routeStrip.append(routeLeft, probsInline, clfMeta);

    const noticeLine = el("div", "note");
    noticeLine.hidden = true;

    const widgetStage = el("div", "umw-tr-widget-stage");
    routePanel.append(routeStrip, noticeLine, widgetStage);

    const answerBox = el("div", "umw-tr-answer");
    answerBox.hidden = true;

    box.append(form, routePanel, answerBox);
    root.append(box);
    region.append(root);

    let disposed = false;
    let debounceTimer = null;
    let classifyAbort = null;
    let runAbort = null;
    let weatherAbort = null;
    let latestRoute = null;
    let selectedChip = "";

    function renderWeatherWidget(route) {
      const card = el("div", "umw-w-weather");
      const top = el("div", "umw-w-weather-top");
      const left = document.createElement("div");
      const cityEl = el("div", "umw-w-weather-sub", "Fetching forecast…");
      const tempEl = el("div", "umw-w-weather-temp", "--°F");
      const condEl = el("div", "umw-w-weather-sub", "");
      left.append(cityEl, tempEl, condEl);

      const iconWrap = document.createElement("div");
      iconWrap.append(weatherIconSvg("partly"));
      top.append(left, iconWrap);

      const stats = el("div", "umw-w-weather-stats");
      const feelsPill = el("div", "umw-w-glass", "Feels like: --");
      const windPill = el("div", "umw-w-glass", "Wind: --");
      const humPill = el("div", "umw-w-glass", "Humidity: --");
      stats.append(feelsPill, windPill, humPill);

      const chartWrap = document.createElement("div");
      chartWrap.append(hourlyTempCurveSvg([]));

      const cityRow = document.createElement("div");
      cityRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
      const presetCities = route.chips ?? ["Current prompt", "New York", "San Francisco", "Tokyo", "5-Day"];
      if (!presetCities.includes(selectedChip)) selectedChip = presetCities[0] ?? "Current prompt";

      async function loadWx(query) {
        weatherAbort?.abort();
        weatherAbort = new AbortController();
        try {
          const res = await fetch(apiUrl(`/api/widget/weather?q=${encodeURIComponent(query)}`), {
            signal: weatherAbort.signal,
          });
          if (!res.ok) return;
          const wx = await res.json();
          if (disposed) return;
          cityEl.textContent = `${wx.location} · ${wx.source}`;
          tempEl.textContent = `${wx.tempF}°F`;
          condEl.textContent = wx.condition;
          feelsPill.textContent = `Feels like: ${wx.feelsLikeF}°F`;
          windPill.textContent = `Wind: ${wx.windMph} mph`;
          humPill.textContent = `Humidity: ${wx.humidity}%`;
          iconWrap.replaceChildren(weatherIconSvg(wx.icon));
          chartWrap.replaceChildren(hourlyTempCurveSvg(wx.hourly));
        } catch (err) {
          if (err?.name !== "AbortError" && !disposed) {
            condEl.textContent = "Weather preview unavailable";
          }
        }
      }

      for (const c of presetCities) {
        const btn = el("button", "umw-tr-chip", c);
        btn.type = "button";
        btn.setAttribute("aria-pressed", String(selectedChip === c));
        btn.onclick = () => {
          selectedChip = c;
          for (const ch of cityRow.children) {
            ch.setAttribute("aria-pressed", String(ch.textContent === selectedChip));
          }
          const q = c === "Current prompt" || c === "5-Day"
            ? (textarea.value.trim() || "New York")
            : c;
          void loadWx(q);
        };
        cityRow.append(btn);
      }

      card.append(top, stats, chartWrap, cityRow);
      widgetStage.replaceChildren(card);
      const initialQ = selectedChip !== "Current prompt" && selectedChip !== "5-Day"
        ? selectedChip
        : (textarea.value.trim() || "New York");
      void loadWx(initialQ);
    }

    function renderChartWidget() {
      let chartType = "Line";
      let win = "7d";
      selectedChip = `${chartType} · ${win}`;

      const card = el("div", "umw-w-chart");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
      const title = el("strong", "", "Interactive Telemetry Plot");
      title.style.color = "#f8fafc";
      const legend = el("span", "umw-tr-meta", "● Primary series   ● Baseline");
      legend.style.color = "#94a3b8";
      head.append(title, legend);

      const controls = document.createElement("div");
      controls.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
      const typeGroup = document.createElement("div");
      typeGroup.style.cssText = "display:flex;gap:6px;";
      const winGroup = document.createElement("div");
      winGroup.style.cssText = "display:flex;gap:6px;";

      const svgWrap = document.createElement("div");
      const kpis = el("div", "umw-w-chart-kpis");

      function redraw() {
        selectedChip = `${chartType} · ${win}`;
        const ds = CHART_DATASETS[win] ?? CHART_DATASETS["7d"];
        svgWrap.replaceChildren(renderChartSvg(chartType, win));

        const makeKpi = (label, value, color) => {
          const boxEl = el("div", "umw-w-chart-kpi");
          const l = el("span", "umw-tr-meta", label);
          l.style.color = "#94a3b8";
          const v = el("strong", "", value);
          v.style.color = color;
          boxEl.append(l, v);
          return boxEl;
        };
        kpis.replaceChildren(
          makeKpi("Peak", ds.peak, "#f8fafc"),
          makeKpi("Average", ds.avg, "#38bdf8"),
          makeKpi("Trend Δ", ds.delta, "#34d399"),
        );
        for (const b of typeGroup.children) b.setAttribute("aria-pressed", String(b.textContent === chartType));
        for (const b of winGroup.children) b.setAttribute("aria-pressed", String(b.textContent === win));
      }

      for (const t of ["Line", "Bar", "Area"]) {
        const b = el("button", "umw-tr-chip", t);
        b.type = "button";
        b.onclick = () => { chartType = t; redraw(); };
        typeGroup.append(b);
      }
      for (const w of ["24h", "7d", "30d"]) {
        const b = el("button", "umw-tr-chip", w);
        b.type = "button";
        b.onclick = () => { win = w; redraw(); };
        winGroup.append(b);
      }
      controls.append(typeGroup, winGroup);
      card.append(head, controls, svgWrap, kpis);
      widgetStage.replaceChildren(card);
      redraw();
    }

    function renderCronWidget(route) {
      const presets = route.chips?.length ? route.chips : Object.keys(CRON_PRESETS);
      if (!presets.includes(selectedChip)) selectedChip = presets[0];

      const card = el("div", "umw-w-cron");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
      const title = el("strong", "", "Schedule Visual Builder");
      const cronBadge = el("span", "tag info mono");
      head.append(title, cronBadge);

      const daysRow = el("div", "umw-w-cron-days");
      const timeline = el("div", "umw-w-cron-timeline");
      const nextEl = el("div", "umw-tr-meta");
      const chipsRow = document.createElement("div");
      chipsRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";

      function redraw() {
        const cfg = CRON_PRESETS[selectedChip] ?? CRON_PRESETS["Weekdays at 9am"];
        cronBadge.textContent = cfg.expr;
        const dayNames = ["M", "T", "W", "T", "F", "S", "S"];
        daysRow.replaceChildren(
          ...dayNames.map((d, idx) => el("div", `umw-w-cron-day${cfg.days[idx] ? " on" : ""}`, d)),
        );
        timeline.replaceChildren(
          ...cfg.hours.map((h) => {
            const dot = el("div", "umw-w-cron-dot");
            dot.style.left = `${Math.round(((h + 0.5) / 24) * 100)}%`;
            dot.title = `${String(h).padStart(2, "0")}:00`;
            return dot;
          }),
        );
        nextEl.textContent = `Next runs: ${cfg.next.join("  ·  ")}`;
        for (const b of chipsRow.children) b.setAttribute("aria-pressed", String(b.textContent === selectedChip));
      }

      for (const p of presets) {
        const b = el("button", "umw-tr-chip", p);
        b.type = "button";
        b.onclick = () => { selectedChip = p; redraw(); };
        chipsRow.append(b);
      }

      card.append(head, daysRow, timeline, nextEl, chipsRow);
      widgetStage.replaceChildren(card);
      redraw();
    }

    function renderCodeBlueprintWidget(route) {
      const chips = route.chips ?? ["Plan first", "Edit directly", "Write tests first"];
      if (!chips.includes(selectedChip)) selectedChip = chips[0];

      const card = el("div", "umw-w-code");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
      head.append(el("strong", "", "Engineering Pipeline"), el("span", "tag info mono", "AST + Typecheck"));

      const steps = el("div", "umw-w-steps");
      steps.append(
        el("div", "umw-w-step", "1. Inspect symbols"),
        el("div", "umw-w-step", "2. Apply minimal diff"),
        el("div", "umw-w-step", "3. Verify tsc + tests"),
      );

      const diff = el("div", "umw-w-diff");
      const delLine = el("div", "", "- if (redirectUri !== fixedUri) reject();");
      delLine.style.color = "#b91c1c";
      const addLine = el("div", "", "+ if (!matchesLoopbackOrigin(redirectUri)) reject();");
      addLine.style.color = "#15803d";
      diff.append(delLine, addLine);

      const chipsRow = document.createElement("div");
      chipsRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
      for (const c of chips) {
        const b = el("button", "umw-tr-chip", c);
        b.type = "button";
        b.setAttribute("aria-pressed", String(selectedChip === c));
        b.onclick = () => {
          selectedChip = c;
          for (const ch of chipsRow.children) ch.setAttribute("aria-pressed", String(ch.textContent === selectedChip));
        };
        chipsRow.append(b);
      }

      card.append(head, steps, diff, chipsRow);
      widgetStage.replaceChildren(card);
    }

    function renderWorkerWidget(route) {
      const chips = route.chips ?? ["Run in background + alert", "Run inline now"];
      if (!chips.includes(selectedChip)) selectedChip = chips[0];

      const card = el("div", "umw-w-worker");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
      const left = document.createElement("div");
      left.style.cssText = "display:flex;align-items:center;gap:8px;";
      left.append(el("span", "live-dot"), el("strong", "", "Async Worker Dispatch"));
      head.append(left, el("span", "tag warn mono", "non-blocking"));

      const pulseSvg = svgEl("svg", { viewBox: "0 0 420 42", width: "100%", height: "42" }, [
        svgEl("polyline", {
          points: "0,22 60,22 76,8 92,34 108,14 124,22 210,22 226,10 242,32 258,16 274,22 420,22",
          fill: "none",
          stroke: "#f59e0b",
          "stroke-width": 2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      ]);

      const stages = el("div", "umw-w-steps");
      stages.append(
        el("div", "umw-w-step", "● Fork isolated thread"),
        el("div", "umw-w-step", "○ Stream tool events"),
        el("div", "umw-w-step", "○ Fire alert when done"),
      );

      const chipsRow = document.createElement("div");
      chipsRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
      for (const c of chips) {
        const b = el("button", "umw-tr-chip", c);
        b.type = "button";
        b.setAttribute("aria-pressed", String(selectedChip === c));
        b.onclick = () => {
          selectedChip = c;
          for (const ch of chipsRow.children) ch.setAttribute("aria-pressed", String(ch.textContent === selectedChip));
        };
        chipsRow.append(b);
      }

      card.append(head, pulseSvg, stages, chipsRow);
      widgetStage.replaceChildren(card);
    }

    function renderResearchWidget(route) {
      const chips = route.chips ?? ["Quick 3-bullet brief", "Full primary-source comparison"];
      if (!chips.includes(selectedChip)) selectedChip = chips[0];

      const card = el("div", "umw-w-research");
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
      head.append(el("strong", "", "Research Comparison Matrix"), el("span", "tag mono", "Primary Docs · Benchmarks · Specs"));

      const matrix = el("div", "umw-w-matrix");
      const bar = (pct, color) => {
        const track = el("div", "umw-w-bar-track");
        const fill = document.createElement("div");
        fill.style.cssText = `height:100%;width:${pct}%;background:${color};`;
        track.append(fill);
        return track;
      };
      matrix.append(
        el("strong", "", "Dimension"), el("strong", "", "Option A"), el("strong", "", "Option B"),
        el("span", "umw-tr-meta", "Latency"), bar(86, "#ec4899"), bar(52, "#6366f1"),
        el("span", "umw-tr-meta", "Calibration"), bar(92, "#ec4899"), bar(78, "#6366f1"),
        el("span", "umw-tr-meta", "Cost efficiency"), bar(80, "#ec4899"), bar(65, "#6366f1"),
      );

      const chipsRow = document.createElement("div");
      chipsRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;";
      for (const c of chips) {
        const b = el("button", "umw-tr-chip", c);
        b.type = "button";
        b.setAttribute("aria-pressed", String(selectedChip === c));
        b.onclick = () => {
          selectedChip = c;
          for (const ch of chipsRow.children) ch.setAttribute("aria-pressed", String(ch.textContent === selectedChip));
        };
        chipsRow.append(b);
      }

      card.append(head, matrix, chipsRow);
      widgetStage.replaceChildren(card);
    }

    function renderInstantWidget() {
      selectedChip = "";
      const pill = el("div", "umw-w-instant");
      pill.append(
        el("span", "", "Instant Answer · Fast path ready — press Enter to run"),
        el("span", "tag live mono", "instant"),
      );
      widgetStage.replaceChildren(pill);
    }

    function renderWidgetStage(route) {
      const kind = route?.widget ?? route?.id;
      if (kind === "weather-card" || kind === "weather") return renderWeatherWidget(route);
      if (kind === "svg-chart" || kind === "data_chart") return renderChartWidget();
      if (kind === "cron-grid" || kind === "automation_schedule") return renderCronWidget(route);
      if (kind === "code-blueprint" || kind === "deep_engineering") return renderCodeBlueprintWidget(route);
      if (kind === "worker-monitor" || kind === "background_subtask") return renderWorkerWidget(route);
      if (kind === "research-matrix" || kind === "research") return renderResearchWidget(route);
      return renderInstantWidget();
    }

    function renderClassification(data) {
      latestRoute = data;
      routePanel.hidden = false;
      routeLabel.textContent = data.route?.label || data.intent;
      submodelTag.textContent = data.route?.submodel || "";
      clfMeta.textContent = `${data.backend} · ${data.durationMs}ms`;

      if (data.notice) {
        noticeLine.hidden = false;
        noticeLine.textContent = data.notice;
      } else {
        noticeLine.hidden = true;
      }

      const topEntries = Object.entries(data.probabilities ?? {})
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3);
      probsInline.replaceChildren(
        ...topEntries.map(([id, p], idx) =>
          el("span", `tag mono${idx === 0 ? " live" : ""}`, `${id} ${Math.round(p * 100)}%`),
        ),
      );

      renderWidgetStage(data.route ?? { id: data.intent, chips: [] });
      window.dispatchEvent(new CustomEvent("lab38:classified", { detail: data }));
    }

    async function runClassify(text) {
      classifyAbort?.abort();
      classifyAbort = new AbortController();
      statusText.textContent = "Classifying…";
      try {
        const res = await fetch(apiUrl("/api/classify"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ text }),
          signal: classifyAbort.signal,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (!disposed) {
          statusText.textContent = `${Math.round((data.confidence ?? 0) * 100)}% confidence`;
          renderClassification(data);
        }
      } catch (err) {
        if (err?.name === "AbortError" || disposed) return;
        statusText.textContent = err.message;
      }
    }

    textarea.addEventListener("input", () => {
      const val = textarea.value.trim();
      resetBtn.hidden = !val && answerBox.hidden && routePanel.hidden;
      clearTimeout(debounceTimer);
      if (val.length < 4) {
        classifyAbort?.abort();
        statusText.textContent = val ? "Keep typing…" : "";
        if (!val) {
          routePanel.hidden = true;
          latestRoute = null;
          selectedChip = "";
          window.dispatchEvent(new CustomEvent("lab38:classified", { detail: null }));
        }
        return;
      }
      debounceTimer = setTimeout(() => void runClassify(val), 220);
    });

    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        form.requestSubmit();
      }
    });

    resetBtn.onclick = () => {
      classifyAbort?.abort();
      runAbort?.abort();
      weatherAbort?.abort();
      textarea.value = "";
      statusText.textContent = "";
      routePanel.hidden = true;
      answerBox.hidden = true;
      resetBtn.hidden = true;
      latestRoute = null;
      selectedChip = "";
      window.dispatchEvent(new CustomEvent("lab38:classified", { detail: null }));
      textarea.focus();
    };

    const onTryPrompt = (ev) => {
      const sample = ev?.detail?.text;
      if (!sample || disposed) return;
      textarea.value = sample;
      answerBox.hidden = true;
      resetBtn.hidden = false;
      void runClassify(sample);
      textarea.focus();
    };

    const onPreviewRoute = (ev) => {
      const route = ev?.detail?.route;
      const allRoutes = ev?.detail?.routes ?? [];
      if (!route || disposed) return;
      const probs = {};
      const otherWeight = allRoutes.length > 1 ? 0.18 / (allRoutes.length - 1) : 0;
      for (const r of allRoutes) {
        probs[r.id] = r.id === route.id ? 0.82 : Number(otherWeight.toFixed(4));
      }
      statusText.textContent = `Previewing ${route.widget || route.label}`;
      resetBtn.hidden = false;
      renderClassification({
        intent: route.id,
        confidence: 0.82,
        probabilities: probs,
        needsClarification: Boolean(route.question),
        clarificationScore: route.question ? 0.86 : 0.12,
        route,
        backend: "inventory preview",
        durationMs: 0,
      });
    };

    window.addEventListener("lab38:try-prompt", onTryPrompt);
    window.addEventListener("lab38:preview-route", onPreviewRoute);

    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = textarea.value.trim();
      if (!text || disposed) return;
      runAbort?.abort();
      runAbort = new AbortController();
      sendBtn.disabled = true;
      resetBtn.hidden = false;
      answerBox.hidden = false;
      answerBox.textContent = "Connecting to routed submodel…";

      try {
        const res = await fetch(apiUrl("/api/run"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            text,
            intent: latestRoute?.intent ?? "quick_answer",
            submodel: latestRoute?.route?.submodel,
            clarification: selectedChip,
          }),
          signal: runAbort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buffer.indexOf("\n\n")) !== -1) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let evt = "message";
            const lines = [];
            for (const l of block.split("\n")) {
              if (l.startsWith("event:")) evt = l.slice(6).trim();
              else if (l.startsWith("data:")) lines.push(l.slice(5).trim());
            }
            if (!lines.length) continue;
            const payload = JSON.parse(lines.join("\n"));
            if (evt === "status") {
              answerBox.textContent = payload.label || "Running…";
            } else if (evt === "delta") {
              answerBox.replaceChildren(renderMarkdown(payload.fullText || ""));
            } else if (evt === "done") {
              answerBox.replaceChildren(renderMarkdown(payload.reply || ""));
              statusText.textContent = `Answered by ${payload.model} (${payload.durationMs}ms)`;
            } else if (evt === "error") {
              throw new Error(payload.message || "Run failed");
            }
          }
        }
      } catch (err) {
        if (err?.name !== "AbortError") {
          answerBox.textContent = `Error: ${err.message}`;
        }
      } finally {
        sendBtn.disabled = false;
      }
    };

    return () => {
      disposed = true;
      clearTimeout(debounceTimer);
      classifyAbort?.abort();
      runAbort?.abort();
      weatherAbort?.abort();
      window.removeEventListener("lab38:try-prompt", onTryPrompt);
      window.removeEventListener("lab38:preview-route", onPreviewRoute);
      root.remove();
      style.remove();
    };
  },
};
