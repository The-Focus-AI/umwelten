/**
 * Umwelten Shell built-in component: `kpi-strip`
 *
 * Config: `{ title?, items?: Array<{ label, value, delta?, trend?: "up"|"down"|"flat", spark?: number[] }>, endpoint?, pollMs?, zone? }`
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

function buildSparkline(points) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 64 20");
  svg.setAttribute("class", "umw-kpi-spark");
  svg.setAttribute("aria-hidden", "true");
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points
    .map((v, i) => {
      const x = points.length === 1 ? 32 : (i / (points.length - 1)) * 60 + 2;
      const y = 18 - ((v - min) / span) * 14;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const poly = document.createElementNS(ns, "polyline");
  poly.setAttribute("fill", "none");
  poly.setAttribute("stroke", "var(--accent)");
  poly.setAttribute("stroke-width", "1.75");
  poly.setAttribute("points", coords);
  svg.append(poly);
  return svg;
}

export default {
  name: "kpi-strip",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "kpi-strip";
    const title = config?.title || "Key Metrics";
    const apiUrl = (p) => new URL(p.replace(/^\//, ""), new URL("../", base)).href;

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "center";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const countTag = document.createElement("span");
    countTag.className = "tag";
    countTag.textContent = "0 metrics";
    head.append(h2, countTag);

    const grid = document.createElement("div");
    grid.className = "umw-kpi-grid";
    card.append(head, grid);
    region.append(card);

    let disposed = false;
    let timer;

    function render(items) {
      const list = Array.isArray(items) ? items : [];
      countTag.textContent = `${list.length} metrics`;
      grid.replaceChildren(
        ...list.map((it) => {
          const box = document.createElement("div");
          box.className = "umw-kpi-card";

          const lbl = document.createElement("div");
          lbl.className = "umw-kpi-label";
          lbl.textContent = String(it.label ?? "Metric");

          const val = document.createElement("div");
          val.className = "umw-kpi-value";
          val.textContent = String(it.value ?? "—");

          const foot = document.createElement("div");
          foot.className = "umw-kpi-foot";
          if (it.delta !== undefined) {
            const dTag = document.createElement("span");
            const trend = it.trend || "flat";
            dTag.className =
              trend === "up" ? "tag live" : trend === "down" ? "tag danger" : "tag";
            dTag.textContent = String(it.delta);
            foot.append(dTag);
          }
          if (Array.isArray(it.spark) && it.spark.length >= 2) {
            foot.append(buildSparkline(it.spark.map(Number)));
          }
          box.append(lbl, val, foot);
          return box;
        }),
      );
    }

    async function poll() {
      if (disposed || !config?.endpoint) return;
      try {
        const res = await fetch(apiUrl(config.endpoint));
        if (res.ok) {
          const data = await res.json();
          render(Array.isArray(data) ? data : data.items || []);
        }
      } catch {
        /* ignore offline poll failure */
      } finally {
        if (!disposed && config?.pollMs) {
          timer = setTimeout(poll, Math.max(1000, config.pollMs));
        }
      }
    }

    render(config?.items || []);
    if (config?.endpoint) void poll();

    return () => {
      disposed = true;
      clearTimeout(timer);
      card.remove();
    };
  },
};
