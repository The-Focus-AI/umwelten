# Umwelten Shell — Recipes & Cookbook

Copy-pasteable, zero-build patterns for building panels, topbar actions, grouped sub-views, interactive popovers, custom layouts, branded themes, and self-assembling agent UIs on `@umwelten/substrate`.

**See also:** [Architecture Guide (`GUIDE.md`)](./GUIDE.md) · [Theming & CSS (`DESIGN.md`)](./DESIGN.md) · [Serving Contract (`SERVING-CONTRACT.md`)](./SERVING-CONTRACT.md)

---

## Recipe 1: Minimal Universal Panel (Workbench, Solo & Grid Safe)

Works identically in `workbench-layout`, `bottom-dock-layout`, `focus-layout`, bare CSS grid, and `/shell/solo/<id>/`.

```js
// components/hello-panel.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "hello-panel",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:hello-panel";
    card.dataset.title = config?.title || "Hello";
    card.dataset.zone = config?.zone || "right"; // "left" | "center" | "right"

    card.innerHTML = `
      <div class="umw-panel-head">
        <h2>Hello Panel</h2>
        <span class="tag live">ready</span>
      </div>
      <p class="note">Mounted cleanly against ${base.pathname}</p>
    `;
    region.append(card);

    return () => card.remove();
  },
};
```

> **Rule of thumb:** Put `regionKey` and `baseKey` in `inject`. Never put `serviceKey("shell:workbench")` in `inject`—read it optionally via `ctx.get(workbenchKey)`.

---

## Recipe 2: Quiet Topbar Action + Anchored Popover Sub-View

Keep the center stage clean until the user clicks a lightweight action pill in `header.topbar`, updating its badge dynamically and dismissing cleanly on `Escape` or outside click.

```js
// components/queue-popover.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "queue-popover",
  inject: [regionKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    // Fallback card when running standalone on /shell/solo/<id>/ or bare grid
    const fallback = document.createElement("section");
    fallback.className = "shell-card";
    fallback.dataset.component = "custom:queue-popover";
    fallback.innerHTML = `<h2>Queue</h2><p class="note">3 pending jobs</p>`;
    region.append(fallback);

    let pendingCount = 3;
    let open = false;

    // Declare workbench integration reactively so it works regardless of load order
    ctx.declare({
      inject: [workbenchKey],
      activate(subView) {
        const wb = subView.get(workbenchKey);
        if (!wb?.registerAction) return;

        // Topbar action takes over cleanly; hide standalone fallback card while inside workbench
        fallback.dataset.workbenchIgnore = "true";
        fallback.style.display = "none";

        const renderAction = () => {
          wb.registerAction({
            id: "queue-status",
            label: "Queue",
            side: "right", // "left" | "right"
            tooltip: "Inspect background job queue",
            active: open,
            badge: pendingCount > 0 ? String(pendingCount) : undefined,
            onClick(ev) {
              if (open) {
                wb.closePopover();
                return;
              }
              open = true;
              renderAction();

              const body = document.createElement("div");
              body.style.cssText = "display:flex;flex-direction:column;gap:8px;";
              body.innerHTML = `
                <div class="note">${pendingCount} background tasks awaiting review.</div>
                <button type="button" class="btn primary sm">Clear Next Job</button>
              `;
              body.querySelector("button").onclick = () => {
                pendingCount = Math.max(0, pendingCount - 1);
                body.querySelector(".note").textContent =
                  pendingCount > 0
                    ? `${pendingCount} background tasks awaiting review.`
                    : "Queue is clear.";
                renderAction();
              };

              wb.openPopover({
                id: "queue-popover",
                anchor: ev.currentTarget,
                title: "Job Queue",
                width: 340,
                content: body,
                onClose() {
                  open = false;
                  renderAction();
                },
              });
            },
          });
        };

        const disposeAction = wb.registerAction({
          id: "queue-status",
          label: "Queue",
          side: "right",
          badge: String(pendingCount),
          onClick() {},
        });
        renderAction();

        return () => {
          wb.closePopover();
          disposeAction();
          delete fallback.dataset.workbenchIgnore;
          fallback.style.display = "";
        };
      },
    });

    return () => fallback.remove();
  },
};
```

---

## Recipe 3: Declarative Topbar Pill (`data-zone="topbar"`)

Prefer pure DOM over `registerAction`? Append a lightweight element directly to `shell:region` with `data-zone="topbar"` and `data-side="left"|"right"`. `workbench-layout` adopts it into the header bar automatically and restores it on unmount.

```js
// components/env-pill.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");

export default {
  name: "env-pill",
  inject: [regionKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const pill = document.createElement("span");
    pill.className = "tag info";
    pill.dataset.component = "custom:env-pill";
    pill.dataset.zone = "topbar";
    pill.dataset.side = "left"; // placed beside left sidebar toggle
    pill.textContent = "sandbox: bwrap";
    region.append(pill);

    return () => pill.remove();
  },
};
```

---

## Recipe 4: Grouped Right-Pane Sub-Views & `+` Launcher Commands

Organize secondary tools into groups (`data-group`) inside the right pane's `+` sub-launcher dropdown, and open them on demand as a docked tab, fullscreen stage, or anchored popover without losing live DOM state.

```js
// components/tools-launcher.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "tools-launcher",
  inject: [regionKey],
  apply(ctx, view) {
    const region = view.get(regionKey);

    const panel = document.createElement("section");
    panel.className = "shell-card";
    panel.dataset.component = "custom:audit-panel";
    panel.dataset.title = "Security Audit";
    panel.dataset.zone = "right";
    panel.dataset.group = "Tools"; // grouped under "Tools" in '+' menu
    panel.innerHTML = `
      <div class="umw-panel-head">
        <h2>Security Audit</h2>
        <div class="umw-panel-actions">
          <button type="button" class="btn secondary sm" data-mode="fullscreen">Expand Fullscreen</button>
          <button type="button" class="btn ghost sm" data-mode="popover">Pop Out</button>
        </div>
      </div>
      <p class="note">Checks egress proxy logs and secret isolation.</p>
    `;
    region.append(panel);

    panel.querySelector('[data-mode="fullscreen"]').onclick = () =>
      ctx.get(workbenchKey)?.openSubView?.("custom:audit-panel", { mode: "fullscreen" });
    panel.querySelector('[data-mode="popover"]').onclick = (ev) =>
      ctx.get(workbenchKey)?.openSubView?.("custom:audit-panel", {
        mode: "popover",
        anchor: ev.currentTarget,
        title: "Security Audit (Floating)",
        width: 440,
      });

    // Register launcher item reactively so it attaches even if workbench-layout mounts later
    ctx.declare({
      inject: [workbenchKey],
      activate(subView) {
        const wb = subView.get(workbenchKey);
        if (!wb?.registerLauncherItem) return;
        return wb.registerLauncherItem({
          id: "quick-audit-full",
          label: "Run Security Audit (Fullscreen)",
          group: "Tools",
          description: "Opens Security Audit maximized across the viewport",
          onSelect: () => wb.openSubView("custom:audit-panel", { mode: "fullscreen" }),
        });
      },
    });

    return () => panel.remove();
  },
};
```

---

## Recipe 5: Zero-Custom-JS Master–Detail Dashboard

Compose built-in framework panels directly via `serveAgent()` without writing any custom browser JS—`data-table` row clicks automatically update `detail-inspector` via `shell:select`, and `form-panel` submissions append to `activity-log` via `shell:form-submit`.

```ts
import { serveAgent } from "umwelten";

const server = await serveAgent({
  workspaceDir: process.cwd(),
  shell: {
    components: [
      { id: "workbench-layout", config: { defaultRightCollapsed: false } },
      {
        id: "kpi-strip",
        config: {
          title: "Run Metrics",
          items: [
            { label: "Pass Rate", value: "98.4%", delta: "+1.2%", trend: "up", spark: [92, 94, 96, 98.4] },
            { label: "Median Latency", value: "410ms", delta: "-35ms", trend: "up" },
            { label: "Open Alerts", value: "2", delta: "0", trend: "flat" },
          ],
        },
      },
      {
        id: "data-table",
        config: {
          title: "Evaluated Feeds",
          endpoint: "../api/feeds",
          columns: [
            { key: "name", label: "Feed" },
            { key: "status", label: "Status" },
            { key: "latencyMs", label: "Latency" },
          ],
          exportCsv: true,
        },
      },
      {
        id: "detail-inspector",
        config: {
          title: "Feed Inspector",
          autoOpen: true, // automatically focuses right pane on row click
        },
      },
      {
        id: "form-panel",
        config: {
          title: "Trigger Check",
          submitLabel: "Run Now",
          endpoint: "../api/checks",
          fields: [
            { name: "target", label: "Target Feed", required: true, placeholder: "roku-prod" },
            { name: "mode", label: "Mode", type: "select", options: ["quick", "deep"] },
          ],
        },
      },
      { id: "activity-log", config: { title: "Audit Feed", endpoint: "../api/events" } },
      "theme-switcher",
    ],
  },
});
```

---

## Recipe 6: Full-Height Fill Panel + Safe Markdown (`data-fill="true"`)

Set `el.dataset.fill = "true"` so `workbench-layout` stretches your panel vertically inside the slot (`display: flex; flex-direction: column; overflow: hidden`) instead of scrolling the outer card. Render model/file text safely using `renderMarkdown` from `"../substrate/markdown.js"`.

```js
// components/spec-viewer.js
import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "spec-viewer",
  inject: [regionKey, baseKey],
  async apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:spec-viewer";
    card.dataset.title = "Spec Reader";
    card.dataset.zone = "center";
    card.dataset.fill = "true";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    head.innerHTML = `<h2>Architecture Notes</h2>`;

    const scroll = document.createElement("div");
    scroll.style.cssText = "flex:1;min-height:0;overflow-y:auto;padding-top:10px;";

    card.append(head, scroll);
    region.append(card);

    let disposed = false;
    try {
      const url = new URL("../api/workspace/file?path=README.md", base);
      const res = await fetch(url);
      if (!disposed && res.ok) {
        const { content } = await res.json();
        scroll.replaceChildren(renderMarkdown(content || "# Empty"));
      }
    } catch {
      if (!disposed) scroll.textContent = "Could not load README.md.";
    }

    return () => {
      disposed = true;
      card.remove();
    };
  },
};
```

---

## Recipe 7: Live WebSocket Panel That Survives Tab Switches

Because `workbench-layout` hides inactive tabs with CSS (`data-wb-slot="hidden"`), your WebSocket stays open even when the user switches to Workspace or Traces. Still, clean up the socket in your inverse so HMR reloads never leak connections.

```js
// components/event-stream.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "event-stream",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);

    const wsUrl = new URL("../api/events/ws", base);
    wsUrl.protocol = wsUrl.protocol === "https:" ? "wss:" : "ws:";

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:event-stream";
    card.dataset.title = "Live Stream";
    card.dataset.zone = "right";
    card.dataset.fill = "true";

    const status = document.createElement("span");
    status.className = "tag warn";
    status.textContent = "connecting";

    const log = document.createElement("pre");
    log.className = "mono";
    log.style.cssText =
      "flex:1;min-height:0;overflow:auto;margin:8px 0 0;padding:10px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--bg-subtle);font-size:12px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = "Live Stream";
    head.append(h2, status);
    card.append(head, log);
    region.append(card);

    const ws = new WebSocket(wsUrl.href);
    ws.onopen = () => {
      status.className = "tag live";
      status.textContent = "connected";
    };
    ws.onmessage = (ev) => {
      log.textContent += `${String(ev.data)}\n`;
      log.scrollTop = log.scrollHeight;
    };
    ws.onclose = () => {
      status.className = "tag danger";
      status.textContent = "closed";
    };

    return () => {
      try {
        ws.close();
      } catch {
        // ignore close errors
      }
      card.remove();
    };
  },
};
```

---

## Recipe 8: Calling Authenticated Server Tools (`shell:tools`)

Keep secrets and database clients on the server; expose narrow operation tools over `/mcp` and invoke them via `serviceKey("shell:tools")`.

```js
// components/deploy-trigger.js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const toolsKey = serviceKey("shell:tools");

export default {
  name: "deploy-trigger",
  inject: [regionKey, toolsKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const tools = view.get(toolsKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:deploy-trigger";
    card.dataset.title = "Deployments";
    card.dataset.zone = "right";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn primary sm";
    btn.textContent = "Check Staging Status";

    const out = document.createElement("pre");
    out.className = "umw-kv-json";
    out.textContent = "Click to query staging_status via shell:tools.";

    btn.onclick = async () => {
      btn.disabled = true;
      try {
        const res = await tools.call("staging_status", { service: "api" });
        out.textContent = JSON.stringify(res, null, 2);
      } catch (err) {
        out.textContent = String(err);
      } finally {
        btn.disabled = false;
      }
    };

    card.append(Object.assign(document.createElement("h2"), { textContent: "Deployments" }), btn, out);
    region.append(card);
    return () => card.remove();
  },
};
```

---

## Recipe 9: Sharing Reactive State Between Two Custom Panels

Use Substrate's reactive `ctx.provide` / `inject` directly so two panels coordinate cleanly—and automatically drain and re-bind if the provider panel hot-reloads.

```js
// components/filter-bar.js (Provider)
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const filterKey = serviceKey("custom:env-filter");

export default {
  name: "filter-bar",
  inject: [regionKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const listeners = new Set();
    let current = "all";

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:filter-bar";
    card.dataset.zone = "topbar";
    card.dataset.side = "left";

    const select = document.createElement("select");
    select.className = "input";
    select.style.cssText = "height:28px;padding:0 8px;width:auto;font-size:12px;";
    for (const v of ["all", "prod", "staging"]) {
      select.add(new Option(`env: ${v}`, v));
    }
    select.onchange = () => {
      current = select.value;
      for (const fn of listeners) fn(current);
    };
    card.append(select);
    region.append(card);

    ctx.provide(filterKey, {
      get: () => current,
      subscribe(fn) {
        listeners.add(fn);
        fn(current);
        return () => listeners.delete(fn);
      },
    });

    return () => {
      listeners.clear();
      card.remove();
    };
  },
};
```

```js
// components/filtered-view.js (Consumer)
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const filterKey = serviceKey("custom:env-filter");

export default {
  name: "filtered-view",
  inject: [regionKey, filterKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const filter = view.get(filterKey);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = "custom:filtered-view";
    card.dataset.zone = "center";
    const text = document.createElement("p");
    card.append(Object.assign(document.createElement("h2"), { textContent: "Environment View" }), text);
    region.append(card);

    const unsub = filter.subscribe((env) => {
      text.textContent = `Showing metrics for: ${env}`;
    });

    return () => {
      unsub();
      card.remove();
    };
  },
};
```

---

## Recipe 10: Configuring & Swapping Built-In Layouts

```ts
import { serveAgent } from "umwelten";

// A. Quiet progressive workbench (default: center-first, sidebars start collapsed)
await serveAgent({
  workspaceDir: process.cwd(),
  shell: { components: ["workbench-layout", "chat", "workspace", "terminal"] },
});

// B. Pre-opened 3-rail IDE workbench
await serveAgent({
  workspaceDir: process.cwd(),
  shell: {
    components: [
      {
        id: "workbench-layout",
        config: {
          defaultLeftCollapsed: false,
          defaultRightCollapsed: false,
          defaultRightWidth: 560,
          zones: { chat: "center", terminal: "right", workspace: "right" },
          order: { workspace: 10, terminal: 20 },
        },
      },
      "chat",
      "workspace",
      "terminal",
    ],
  },
});

// C. Bottom-dock layout (full-width stage + resizable bottom drawer)
await serveAgent({
  workspaceDir: process.cwd(),
  shell: { components: ["bottom-dock-layout", "chat", "workspace", "terminal"] },
});

// D. Distraction-free Focus layout
await serveAgent({
  workspaceDir: process.cwd(),
  shell: { components: ["focus-layout", "markdown-doc", "chat"] },
});
```

---

## Recipe 11: Writing a Custom ADR 0034 Layout (`customDir/layout.js`)

Saving a file named `layout.js` inside `shell.customDir` registers `custom:layout`, which **automatically disables `workbench-layout`** via `serveAgent()`. Below is a complete minimal **2-Column Stage Layout** obeying all 4 invariants:

```js
// components/layout.js (id: "custom:layout")
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");
const IGNORED_TAGS = new Set(["STYLE", "SCRIPT", "LINK", "TEMPLATE", "DIALOG"]);

const CSS = `
body.umw-split2-active { display:flex; flex-direction:column; height:100vh; padding:var(--gutter); gap:var(--gutter); overflow:hidden; }
body.umw-split2-active > main#region { flex:1; min-height:0; padding:0; display:flex; }
.umw-split2 { display:grid; grid-template-columns:1fr 1fr; gap:var(--gutter); flex:1; min-height:0; width:100%; }
.umw-split2-col { display:flex; flex-direction:column; min-height:0; min-width:0; gap:var(--gutter); overflow-y:auto; }
.umw-split2-col > [data-split2-slot="hidden"] { display:none !important; }
`;

export default {
  name: "custom:layout",
  inject: [regionKey],
  apply(ctx, view, config = {}) {
    const region = view.get(regionKey);

    // Invariant 1: Solo pages (/shell/solo/<id>/) render no header.topbar — leave them bare.
    if (!document.querySelector("header.topbar") && !config?.forceMount) {
      return () => {};
    }

    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.append(style);
    document.body.classList.add("umw-split2-active");

    const grid = document.createElement("div");
    grid.className = "umw-split2";
    grid.dataset.customLayout = "split2";

    const leftCol = document.createElement("div");
    leftCol.className = "umw-split2-col";
    const rightCol = document.createElement("div");
    rightCol.className = "umw-split2-col";
    grid.append(leftCol, rightCol);
    region.append(grid);

    const panels = new Map();
    const render = () => {
      for (const p of panels.values()) {
        const col = p.zone === "center" ? leftCol : rightCol;
        if (p.element.parentElement !== col) col.append(p.element);
        p.element.dataset.split2Slot = "active";
      }
    };

    // Invariant 4a: Provide optional shell:workbench API
    ctx.provide(workbenchKey, {
      activate(zone, id) {
        const p = panels.get(id);
        if (!p) return;
        p.zone = zone === "center" ? "center" : "right";
        render();
      },
      openRightTab(id) { this.activate("right", id); },
      getState() { return { panels: [...panels.values()].map((p) => ({ id: p.id, zone: p.zone })) }; },
    });

    // Invariant 2 & 3: Adopt children via MutationObserver without re-parenting on renders
    const adopt = (el) => {
      if (!el || el === grid || el.nodeType !== 1) return;
      if (el.dataset?.customLayout || el.dataset?.workbenchIgnore === "true" || IGNORED_TAGS.has(el.tagName)) return;
      const id = el.dataset?.component || el.id || `panel-${panels.size + 1}`;
      const zone = el.dataset?.zone === "center" || id === "chat" ? "center" : "right";
      panels.set(id, { id, zone, element: el });
      render();
    };

    for (const child of [...region.children]) adopt(child);
    const addObs = new MutationObserver((recs) => {
      for (const r of recs) for (const n of r.addedNodes) adopt(n);
    });
    addObs.observe(region, { childList: true });

    const rmObs = new MutationObserver((recs) => {
      for (const r of recs) {
        for (const n of r.removedNodes) {
          for (const [id, p] of panels) {
            if (p.element === n && !grid.contains(n)) panels.delete(id);
          }
        }
      }
    });
    rmObs.observe(leftCol, { childList: true });
    rmObs.observe(rightCol, { childList: true });

    // Invariant 4b: LIFO cleanup restoring all panels back into shell:region
    return () => {
      addObs.disconnect();
      rmObs.disconnect();
      document.body.classList.remove("umw-split2-active");
      for (const p of panels.values()) {
        delete p.element.dataset.split2Slot;
        region.append(p.element);
      }
      grid.remove();
      style.remove();
    };
  },
};
```

---

## Recipe 12: Branding Any Shell with `design.md`

Pass a preset name or `design.md` path/string to `serveAgent()` (or `createShellHandler()`), so both the full workbench and `/shell/solo/<id>/` iframes share the same identity on first paint—while keeping `theme-switcher` available for live overrides.

```ts
import { serveAgent } from "umwelten";

await serveAgent({
  workspaceDir: process.cwd(),
  shell: {
    // Either a file path ("./design.md") or inline Markdown:
    designMd: `
# Studio Terminal

- Square corners everywhere.
- No drop shadows.
- Borders are 2px solid.

\`\`\`css
:root {
  --bg: #0E1014;
  --surface: #1A1E26;
  --border: #2F343E;
  --ink: #F3F1EA;
  --action: #F2B33D;
  --accent: #F2B33D;
}
\`\`\`
`,
    components: ["workbench-layout", "chat", "workspace", "theme-switcher"],
  },
});
```

---

## Recipe 13: Agent Self-Assembly Workflow (`create_component` + `/shell/llms.txt`)

Hosts that let an agent assemble its own UI at runtime can fetch the live `/shell/llms.txt` endpoint and validate component code with `validateShellComponentSource()` before writing to `customDir`:

```ts
import {
  buildShellLlmsTxt,
  validateShellComponentSource,
} from "umwelten/substrate";

// 1. Validate source before writing <customDir>/metrics.js
const check = validateShellComponentSource("metrics.js", sourceCode);
if (!check.ok) {
  throw new Error(`Invalid shell component:\n${check.errors.join("\n")}`);
}

// 2. Or inspect the live authoring contract any running shell exposes at:
//    GET /shell/llms.txt
const llmsMarkdown = buildShellLlmsTxt({
  entries: [
    { id: "workbench-layout", url: "./components/workbench-layout.js" },
    { id: "chat", url: "./components/chat.js" },
  ],
  themeName: "habitats-light",
  basePath: "/shell/",
});
```

Writing `customDir/metrics.js` makes `./custom/metrics.js` (`id: "custom:metrics"`) appear in `/shell/manifest.json`, and the browser shell hot-mounts it within 2 seconds.

---

## Recipe 14: Building Consistent Panels with `../substrate/ui.js` & `shell:notify` Toasts

Use shared helpers from `../substrate/ui.js` instead of raw `innerHTML` or ad-hoc styling so every custom panel matches the built-in component catalog across all 5 themes, and preview it interactively inside `pnpm run substrate:gallery`:

```js
import { serviceKey } from "../substrate/index.js";
import { renderMarkdown } from "../substrate/markdown.js";
import {
  SHELL_EVENTS,
  createEmptyState,
  createErrorBanner,
  createPanelHead,
  el,
  emitShellEvent,
  svgEl,
} from "../substrate/ui.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "custom:consistent-panel",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);

    const card = el(
      "section",
      {
        className: "shell-card",
        style: "display:flex;flex-direction:column;gap:10px;",
        dataset: { component: "custom:consistent-panel", zone: config?.zone || "right", title: "Status" },
      },
      [
        createPanelHead({
          title: config?.title || "Service Status",
          badge: { text: "live", tone: "live" },
          actions: [
            el("button", {
              className: "btn secondary sm",
              text: "Notify",
              attrs: { type: "button" },
              on: {
                click: () =>
                  emitShellEvent(SHELL_EVENTS.NOTIFY, {
                    title: "Status checked",
                    message: "Triggered via SHELL_EVENTS.NOTIFY.",
                    tone: "live",
                  }),
              },
            }),
          ],
        }),
        svgEl("svg", { viewBox: "0 0 24 24", width: 24, height: 24 }, [
          svgEl("circle", { cx: 12, cy: 12, r: 6, fill: "var(--accent)" }),
        ]),
        createEmptyState({
          title: "Ready",
          description: "Consistent empty-state card styled with CSS variables.",
        }),
      ],
    );

    const mdHost = el("div", { className: "umw-md-body" });
    mdHost.append(renderMarkdown("> Use `mdHost.append(renderMarkdown(text))` safely."));
    card.append(mdHost);

    if (config?.error) {
      card.append(createErrorBanner({ message: String(config.error) }));
    }

    region.append(card);
    return () => card.remove();
  },
};
```
