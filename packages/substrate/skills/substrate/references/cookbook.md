# Substrate Component Cookbook

Zero-build browser ESM patterns for Habitat Shell panels.

## 1. Quiet Topbar Action + Anchored Popover

Keep the center stage uncluttered by registering a button in `header.topbar` that opens a transient popover:

```js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:quick-actions",
  inject: [regionKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const fallback = document.createElement("section");
    fallback.className = "shell-card";
    fallback.dataset.component = "custom:quick-actions";
    fallback.dataset.title = "Quick Actions";
    fallback.textContent = "Standalone Quick Actions view";
    region.append(fallback);

    ctx.declare({
      inject: [workbenchKey],
      activate(subView) {
        const wb = subView.get(workbenchKey);
        if (!wb?.registerAction) return;
        fallback.dataset.workbenchIgnore = "true";
        fallback.style.display = "none";

        const dispose = wb.registerAction({
          id: "quick-actions-btn",
          label: "Actions",
          side: "right",
          tooltip: "Open quick actions",
          onClick(ev) {
            const content = document.createElement("div");
            content.style.cssText = "display:flex;flex-direction:column;gap:8px;";
            const note = document.createElement("div");
            note.className = "note";
            note.textContent = "Trigger a workflow or inspect state.";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "btn primary sm";
            btn.textContent = "Run Check";
            btn.onclick = () => {
              note.textContent = `Checked at ${new Date().toLocaleTimeString()}`;
            };
            content.append(note, btn);

            wb.openPopover({
              id: "quick-actions-popover",
              anchor: ev.currentTarget,
              title: "Quick Actions",
              width: 320,
              content,
            });
          },
        });

        return () => {
          dispose();
          fallback.style.display = "";
          delete fallback.dataset.workbenchIgnore;
        };
      },
    });

    return () => fallback.remove();
  },
};
```

## 2. Polling a Habitat API Endpoint (Relative to `shell:base`)

Always resolve API paths with `new URL("../api/...", base)` so your panel works under both root (`/shell/`) and path-prefixed (`/agents/<id>/shell/`) mounts:

```js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

export default {
  name: "custom:habitat-status",
  inject: [regionKey, baseKey],
  apply(_ctx, view) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const introspectUrl = new URL("../api/introspect", base).toString();

    const el = document.createElement("section");
    el.className = "shell-card";
    el.dataset.component = "custom:habitat-status";
    el.dataset.title = "Habitat Info";
    el.dataset.zone = "right";

    const list = document.createElement("dl");
    list.className = "umw-kv-grid";
    el.append(list);
    region.append(el);

    let disposed = false;
    const refresh = async () => {
      try {
        const res = await fetch(introspectUrl, { credentials: "same-origin" });
        if (!res.ok || disposed) return;
        const data = await res.json();
        list.replaceChildren();
        const rows = [
          ["ID", data.identity?.id ?? "-"],
          ["Public URL", data.identity?.publicUrl ?? data.identity?.url ?? "-"],
          ["Model", data.model?.configured ?? "-"],
          ["Components", String(data.capabilities?.components?.length ?? 0)],
        ];
        for (const [k, v] of rows) {
          const dt = document.createElement("dt");
          dt.textContent = k;
          const dd = document.createElement("dd");
          dd.className = "mono";
          dd.textContent = v;
          list.append(dt, dd);
        }
      } catch {
        // ignore transient network errors
      }
    };

    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => {
      disposed = true;
      clearInterval(timer);
      el.remove();
    };
  },
};
```

## 3. Sharing State Across Panels via `ctx.provide`

```js
// components/shared-store.js
import { serviceKey } from "../substrate/index.js";

export const counterKey = serviceKey("custom:counter");

export default {
  name: "custom:shared-store",
  inject: [],
  apply(ctx) {
    let count = 0;
    const listeners = new Set();
    const store = {
      get: () => count,
      inc() {
        count += 1;
        for (const fn of listeners) fn(count);
      },
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
    ctx.provide(counterKey, store);
    return () => listeners.clear();
  },
};
```

## 4. Safe DOM, SVG, Markdown & Notifications (`../substrate/ui.js`)

```js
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

// Build panel header, error banner, empty state, SVG, and Markdown safely:
const head = createPanelHead({
  title: "Runs",
  badge: { text: "live", tone: "live" },
});
const dot = svgEl("svg", { viewBox: "0 0 24 24", width: 24, height: 24 }, [
  svgEl("circle", { cx: 12, cy: 12, r: 5, fill: "var(--accent)" }),
]);
const mdBox = el("div", { className: "umw-md-body" });
mdBox.append(renderMarkdown("## Summary\n\n- Built with **Substrate**"));

// Trigger floating toast notifications (rendered by `command-palette`):
emitShellEvent(SHELL_EVENTS.NOTIFY, {
  title: "Saved",
  message: "Updated configuration",
  tone: "live",
});

// Render consistent empty or failed states:
const empty = createEmptyState({ title: "No items", description: "Waiting for data." });
const err = createErrorBanner({
  message: "Upstream timeout",
  actionLabel: "Retry",
  onAction: () => {},
});
```
