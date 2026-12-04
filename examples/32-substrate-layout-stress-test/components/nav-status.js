/**
 * Lab 32 component: `nav-status` (Left Rail — Layout Telemetry & Controls)
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "nav-status",
  inject: [regionKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "nav-status";
    card.dataset.zone = "left";
    card.dataset.title = config?.title || "Telemetry";
    card.style.cssText = "display:flex;flex-direction:column;gap:8px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:6px;";
    const h2 = document.createElement("h2");
    h2.textContent = "Layout State";
    h2.style.margin = "0";
    const badge = document.createElement("span");
    badge.className = "tag live";
    badge.textContent = "live";
    head.append(h2, badge);

    const stats = document.createElement("pre");
    stats.className = "mono";
    stats.style.cssText =
      "margin:0;padding:8px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);font-size:11px;white-space:pre-wrap;";

    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
    const splitBtn = document.createElement("button");
    splitBtn.type = "button";
    splitBtn.className = "btn secondary sm";
    splitBtn.textContent = "Cycle Split";
    splitBtn.onclick = () => {
      ctx.get(workbenchKey)?.toggleSplit?.();
      refresh();
    };
    const collapseRightBtn = document.createElement("button");
    collapseRightBtn.type = "button";
    collapseRightBtn.className = "btn secondary sm";
    collapseRightBtn.textContent = "Toggle Right";
    collapseRightBtn.onclick = () => {
      ctx.get(workbenchKey)?.toggleRail?.("right");
      refresh();
    };
    btnRow.append(splitBtn, collapseRightBtn);

    card.append(head, stats, btnRow);
    region.append(card);

    function refresh() {
      const wb = ctx.get(workbenchKey);
      if (!wb || typeof wb.getState !== "function") {
        stats.textContent = "No workbench-layout active\n(bare / custom layout)";
        badge.className = "tag";
        badge.textContent = "grid";
        return;
      }
      const st = wb.getState();
      badge.className = "tag live";
      badge.textContent = `${st.panels.length} panels`;
      stats.textContent = [
        `center: ${st.activeCenterId ?? "—"}`,
        `right:  ${st.activeRightId ?? "—"}`,
        `split:  ${st.splitMode}${st.splitMode !== "none" ? ` (${st.secondaryRightId ?? "—"})` : ""}`,
        `widths: L=${st.leftWidth}px R=${st.rightWidth}px`,
      ].join("\n");
    }

    const timer = setInterval(refresh, 400);
    refresh();

    return () => {
      clearInterval(timer);
      card.remove();
    };
  },
};
