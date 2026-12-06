/**
 * Lab 32 component: `stress-controls` (Center Stage — Interactive Stress Harness)
 *
 * Exercises workbench tab switching, split cycling, closeable tab creation,
 * sibling HMR reloads, and live ADR 0034 layout swaps right inside the browser.
 */
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "stress-controls",
  inject: [regionKey, baseKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "stress-controls";
    card.dataset.zone = "center";
    card.dataset.group = "Stress";
    card.dataset.title = config?.title || "Stress Runner";
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;";
    const h2 = document.createElement("h2");
    h2.style.margin = "0";
    h2.textContent = "Interactive Layout Stress Harness";
    const statusTag = document.createElement("span");
    statusTag.className = "tag";
    statusTag.textContent = "ready";
    head.append(h2, statusTag);

    const desc = document.createElement("p");
    desc.className = "note";
    desc.textContent =
      "Run rapid automated checks or swap layouts live to stress-test panel preservation, zero-reload iframes, tab button identity, and ADR 0034 clean disposal.";

    const actions = document.createElement("div");
    actions.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;";

    const mkBtn = (label, cls, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `btn ${cls} sm`;
      b.textContent = label;
      b.onclick = onClick;
      return b;
    };

    const output = document.createElement("pre");
    output.className = "mono";
    output.style.cssText =
      "margin:0;padding:10px 12px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--bg-subtle);font-size:12px;line-height:1.5;max-height:240px;overflow:auto;white-space:pre-wrap;";
    output.textContent = "Click 'Run 30x Tab & Split Stress' to verify invariants live.";

    let spawnCounter = 0;
    const spawnedCleanups = [];

    const runRapidStress = async () => {
      const wb = ctx.get(workbenchKey);
      if (!wb) {
        output.textContent = "No workbench-layout active on this scenario.";
        return;
      }
      statusTag.className = "tag warn";
      statusTag.textContent = "running…";

      const st0 = wb.getState();
      const centerPanels = st0.panels.filter((p) => p.zone === "center");
      const rightPanels = st0.panels.filter((p) => p.zone === "right");
      const centerButtonsBefore = new Map(
        centerPanels.map((p) => [
          p.id,
          document.querySelector(`.umw-wb-center-tabs .umw-wb-tab[data-panel-id="${p.id}"]`),
        ]),
      );
      const rightButtonsBefore = new Map(
        rightPanels.map((p) => [
          p.id,
          document.querySelector(`.umw-wb-right .umw-wb-tab[data-panel-id="${p.id}"]`),
        ]),
      );
      const parentsBefore = new Map(
        st0.panels.map((p) => {
          const el = document.querySelector(`[data-wb-panel-id="${p.id}"]`);
          return [p.id, el?.parentElement];
        }),
      );
      const probeEl = document.querySelector('[data-component="iframe-probe"]');
      const tokenBefore = probeEl?.dataset?.firstToken || probeEl?.dataset?.currentToken || null;

      for (let i = 0; i < 30; i++) {
        if (centerPanels.length > 0) {
          const cTarget = centerPanels[i % centerPanels.length];
          const btn = document.querySelector(
            `.umw-wb-center-tabs .umw-wb-tab[data-panel-id="${cTarget.id}"]`,
          );
          btn?.click();
        }
        if (rightPanels.length > 0) {
          const rTarget = rightPanels[i % rightPanels.length];
          const btn = document.querySelector(
            `.umw-wb-right .umw-wb-tab[data-panel-id="${rTarget.id}"]`,
          );
          btn?.click();
        }
        if (i % 5 === 0) wb.toggleSplit("vertical");
        if (i % 5 === 2) wb.toggleSplit("horizontal");
        if (i % 5 === 4) wb.toggleSplit("none");
      }

      // Restore stress-controls to front so user can see output immediately
      wb.activate("center", "stress-controls");
      await new Promise((r) => setTimeout(r, 50));

      let sameParents = true;
      for (const [id, parent] of parentsBefore.entries()) {
        const el = document.querySelector(`[data-wb-panel-id="${id}"]`);
        if (!el || el.parentElement !== parent) sameParents = false;
      }

      let sameButtons = true;
      for (const [id, btn] of centerButtonsBefore.entries()) {
        const now = document.querySelector(
          `.umw-wb-center-tabs .umw-wb-tab[data-panel-id="${id}"]`,
        );
        if (btn && now !== btn) sameButtons = false;
      }
      for (const [id, btn] of rightButtonsBefore.entries()) {
        const now = document.querySelector(
          `.umw-wb-right .umw-wb-tab[data-panel-id="${id}"]`,
        );
        if (btn && now !== btn) sameButtons = false;
      }

      const tokenAfter = probeEl?.dataset?.currentToken || null;
      const bootCount = probeEl?.dataset?.bootCount || "n/a";
      const overflowOk = document.documentElement.scrollWidth <= window.innerWidth;

      const lines = [
        `30x rapid tab & split pass:`,
        `- zero DOM re-parenting:   ${sameParents ? "PASS" : "FAIL"}`,
        `- tab button identity:     ${sameButtons ? "PASS" : "FAIL"}`,
        `- iframe boot preservation: ${
          !probeEl
            ? "SKIP (no iframe-probe)"
            : tokenBefore === tokenAfter && bootCount === "1"
              ? `PASS (boots=${bootCount}, token=${tokenAfter})`
              : `FAIL (boots=${bootCount}, before=${tokenBefore}, after=${tokenAfter})`
        }`,
        `- viewport overflow guard:  ${overflowOk ? "PASS" : `FAIL (scrollWidth=${document.documentElement.scrollWidth} > innerWidth=${window.innerWidth})`}`,
      ];
      output.textContent = lines.join("\n");
      const allPass =
        sameParents &&
        sameButtons &&
        overflowOk &&
        (!probeEl || (tokenBefore === tokenAfter && bootCount === "1"));
      statusTag.className = allPass ? "tag live" : "tag danger";
      statusTag.textContent = allPass ? "PASS" : "FAIL";
    };

    const spawnTab = () => {
      const wb = ctx.get(workbenchKey);
      if (!wb) return;
      spawnCounter += 1;
      const id = `dynamic-note-${spawnCounter}`;
      const el = document.createElement("section");
      el.className = "shell-card";
      el.dataset.component = id;
      const h = document.createElement("h2");
      h.textContent = `Dynamic Note #${spawnCounter}`;
      const p = document.createElement("p");
      p.className = "note";
      p.textContent = `Closeable panel spawned at ${new Date().toLocaleTimeString()}. Click × on the tab to close.`;
      el.append(h, p);
      const remove = wb.registerPanel({
        id,
        title: `Note #${spawnCounter}`,
        zone: "right",
        closeable: true,
        element: el,
      });
      spawnedCleanups.push(() => {
        remove();
        el.remove();
      });
      wb.openRightTab(id);
      output.textContent = `Spawned closeable right panel "${id}".`;
    };

    const closeAllDynamic = () => {
      while (spawnedCleanups.length > 0) {
        const fn = spawnedCleanups.pop();
        fn?.();
      }
      output.textContent = "Cleaned up all dynamically spawned tabs.";
    };

    const bumpHmr = async () => {
      const res = await fetch(new URL("../api/hmr-bump", base).href, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      output.textContent = `Bumped hmr-clock manifest version to ${data.version ?? "?"}. Shell polls every 2s and swaps only hmr-clock.`;
    };

    actions.append(
      mkBtn("Run 30x Tab & Split Stress", "primary", () => void runRapidStress()),
      mkBtn("Spawn Closeable Tab", "secondary", spawnTab),
      mkBtn("Close Spawned Tabs", "ghost", closeAllDynamic),
      mkBtn("Bump Sibling HMR", "secondary", () => void bumpHmr()),
    );

    if (config?.showLayoutSwitcher) {
      for (const [mode, label] of [
        ["workbench", "Mode: 3-Rail Workbench"],
        ["bottom-dock", "Mode: Bottom Dock"],
        ["focus", "Mode: Focus"],
        ["bare", "Mode: Bare Grid"],
      ]) {
        actions.append(
          mkBtn(label, "secondary", async () => {
            await fetch(new URL("../api/layout-mode", base).href, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ mode }),
            });
            output.textContent = `Switched server layout mode -> ${mode}. Manifest reconciliation swaps layouts within 2s with zero page reload.`;
          }),
        );
      }
    }

    card.append(head, desc, actions, output);
    region.append(card);

    // Optional quiet topbar action opening an anchored progressive-chrome summary popover.
    // Declared reactively via ctx.declare so it attaches regardless of load order and detaches cleanly on layout swaps.
    ctx.declare({
      inject: [workbenchKey],
      activate(subView) {
        const wb = subView.get(workbenchKey);
        const removeAction = wb.registerAction({
          id: "stress-info",
          label: "Chrome Info",
          side: "right",
          tooltip: "Inspect quiet 5-slot workbench state",
          onClick(ev) {
            const st = wb.getState();
            const box = document.createElement("div");
            box.style.cssText = "display:flex;flex-direction:column;gap:8px;";
            const meta = document.createElement("pre");
            meta.className = "mono";
            meta.style.cssText =
              "margin:0;padding:8px;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--bg-subtle);font-size:11.5px;white-space:pre-wrap;";
            meta.textContent = [
              `left:  ${st.leftCollapsed ? "collapsed" : `${st.leftWidth}px`}`,
              `right: ${st.rightCollapsed ? "collapsed" : `${st.rightWidth}px`} (${st.splitMode})`,
              `max:   ${st.maximizedZone ?? "none"}`,
              `panels: ${st.panels.length} mounted`,
            ].join("\n");
            const row = document.createElement("div");
            row.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
            row.append(
              mkBtn("Toggle Rails", "secondary", () => {
                const cur = wb.getState();
                const collapse = !cur.leftCollapsed || !cur.rightCollapsed;
                wb.toggleRail("left", collapse);
                wb.toggleRail("right", collapse);
                wb.closePopover();
              }),
              mkBtn("Maximize Right", "secondary", () => {
                wb.closePopover();
                wb.maximize("right");
              }),
            );
            box.append(meta, row);
            wb.openPopover({
              id: "stress-info-popover",
              anchor: ev?.currentTarget,
              title: "5-Slot Workbench Chrome",
              width: 340,
              content: box,
            });
          },
        });

        return () => {
          wb.closePopover();
          removeAction();
        };
      },
    });

    return () => {
      closeAllDynamic();
      card.remove();
    };
  },
};
