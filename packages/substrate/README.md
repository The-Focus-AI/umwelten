# @umwelten/substrate

The composition runtime interfaces — and eventually habitat internals — grow
on (ADR 0031 — interfaces and habitat internals compose on the substrate).
Implements the model of ["A Programming Paradigm for Spatiotemporal
Composability"](https://github.com/cordiverse/paper): components perform
**revertible effects** when they load, declare the **Services** they need,
and are removed by reverting their effects.

Zero dependencies, isomorphic (Node and browser). Domain language lives in
the repo-root `CONTEXT.md` under *Substrate & composition*.

## Shell & Layout Documentation

- **[`shell/GUIDE.md`](./shell/GUIDE.md)** — Conceptual architecture, quiet-by-default 5-slot progressive chrome, services & communication patterns, ADR 0034 layout modes, and full 25-component catalog.
- **[`shell/COOKBOOK.md`](./shell/COOKBOOK.md)** — 14 complete copy-pasteable recipes (minimal panels, topbar actions & anchored popovers, `+` sub-launcher commands, `../substrate/ui.js` & `shell:notify` toasts, WebSockets, `shell:tools`, custom `layout.js`, `design.md` branding, agent self-assembly).
- **[`shell/DESIGN.md`](./shell/DESIGN.md)** — 5 theme presets, 3 densities, `design.md` syntax reference, CSS custom properties, and built-in `.shell-card` / `.btn` / `.tag` / `.umw-empty-state` / `.umw-error-banner` utility classes.
- **[`shell/SERVING-CONTRACT.md`](./shell/SERVING-CONTRACT.md)** — Host HTTP endpoints (`/shell/`, `/shell/manifest.json`, `/shell/llms.txt`, `/shell/solo/<id>/`) and browser ESM serving rules.
- **Interactive Substrate Gallery** — Browse all 25 built-in panels, live theme/density presets, viewport widths, editable JSON Config Playground, and 5 workbench scenes locally via `pnpm run substrate:gallery` (or `umwelten substrate gallery`).

## Current state

| Mechanism | Status | Ticket |
| --- | --- | --- |
| Revertible effects on a context tree | ✅ | #395 |
| Services: provide/inject, reactive activation | ✅ | #396 |
| Component lifecycle, inertial transitions | ✅ | #397 |
| Isolation realms | ✅ | #398 |
| Loader: declarative entries, reconciliation, HMR | ✅ | #399 |

## Revertible effects

```ts
import { createContext } from "@umwelten/substrate";

const ctx = createContext();

// Every mutation supplies its inverse at the point of application.
ctx.effect(() => {
  routes.set("/chat", handler);
  return () => routes.delete("/chat");
});

const child = ctx.child();   // a child's disposal is an effect of the parent
child.effect(async () => {
  const conn = await pool.acquire();
  return () => pool.release(conn);
});

await ctx.dispose();          // replays every inverse, LIFO, children first
```

Guarantees (tested in `src/context.test.ts` against the paper's laws):
recovery restores the initial state; inverses run LIFO; each runs at most
once from any path; recovery waits for in-flight async effects; a throwing
inverse doesn't halt the rest; parent disposal cascades depth-first.

## Services

```ts
import { serviceKey } from "@umwelten/substrate";

const db = serviceKey<Database>("db");

provider.provide(db, connection);          // a revertible effect

const decl = ctx.declare({
  inject: [db],
  activate(view, ctx) {                    // runs when everything is present
    const conn = view.get(db);             // committed view — stable for the
    ctx.effect(() => startPolling(conn));  //   activation's whole lifetime,
    return () => stopCleanly(conn);        //   teardown included
  },
});
decl.active; decl.missing; decl.error;     // inspectable status
```

The ordering law (the part hand-rolled systems get wrong, and the reason
this module exists): when a provider's context is disposed, its dependents
drain **before any of its inverses run** — the drain is hoisted ahead of the
whole recovery (paper §5.1.3), not buried inside one inverse where LIFO
would leave the rest unordered. Provider chains drain transitively.

## Components

```ts
import { mount } from "@umwelten/substrate";

const feedService: ComponentSpec = {
  inject: [store],                      // waits for what it needs
  apply(ctx, view) {                    // runs as tracked effects
    ctx.provide(feed, makeFeed(view.get(store)));
    return () => closeCleanly();
  },
};

const fiber = mount(root, feedService); // the live instantiation
fiber.active; fiber.missing; fiber.error;
await fiber.unmount();                  // permanent; reverts everything
```

Transitions are **inertial** (paper §4.3.3): a load in flight completes —
against its committed view — and then chains into whatever the target has
become; a fiber is never half-mounted. Unmounting a component unmounts what
it mounted, and the drain ordering reaches through: dependents of anything
it provided finish first. See `examples/components.ts` for the
three-component chain demo.

## Isolation

```ts
const area = root.child();
area.isolate(db);                 // db now resolves to area's own realm
area.provide(db, privateConn);    // coexists with the tree-wide binding

left.isolate(db, "shared-pool");  // a string names a realm shared by
right.isolate(db, "shared-pool"); //   every context naming it
```

Resolution is two-layer (`key → realm → binding`, the paper's §5.1.2): the
nearest override on the path to the root wins, descendants inherit it, and
reactivity is confined by realm — a provider leaving one realm never
deactivates a declarer in another. Provisions and declarations capture
their realm when made, so isolate a subtree *before* mounting things on it.
This is what lets one page host many habitats' components without their
services colliding.

## Loader

```ts
const loader = new Loader(ctx);
await loader.apply([
  { id: "chat", url: "/components/chat.js", config: { greeting: "hi" } },
  { id: "status", component: statusSpec },
  { id: "debug", url: "/components/debug.js", disabled: true },
]);
await loader.reload("chat");    // hot-replace: re-import, swap the fiber
loader.entries();               // id, fiber, error, generation
```

Reconciliation is a keyed diff: entries that left retire, entries that
arrived realize, url/config/disabled changes rebuild that entry alone, and
unchanged entries keep their exact fiber. The transactional rule: a
replacement module is imported **before** the old fiber is disposed, so a
broken edit leaves the previous version running with the error recorded —
never a half-reloaded state (`examples/hmr.ts` shows the whole loop against
real files, broken edit included).

What the runtime does **not** verify: that a supplied inverse actually
reverts its effect. That is the component author's obligation (paper §5.1.1).

## Browser components and backend capabilities

Substrate service values are local to one trusted runtime. Do not provide a
database connection, credential, or unrestricted server RPC to a browser
context. A Habitat Shell component reaches private backend state through the
host's `shell:tools` service, which brokers an authenticated MCP `tools/call`:

```text
browser component → shell:tools → authenticated /mcp → server tool → database
```

The current authoring workflow keeps the two halves explicit:

1. Create a narrow server tool in `workDir/tools/` (or use `create_tool`). Its
   handler runs in Node, may read `process.env`, and returns only safe data.
2. Run `reload_tools`. The Habitat swaps the complete work-directory tool
   layer as a reversible substrate component; additions, replacements, and
   removals are visible to later MCP requests without a server restart.
3. Inject `shell:tools` in the browser component and call that named tool.

```js
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const toolsKey = serviceKey("shell:tools");

export default {
  name: "pending-orders",
  inject: [regionKey, toolsKey],
  async apply(_ctx, view) {
    const orders = await view.get(toolsKey).call("orders_list", {
      status: "pending",
    });
    const el = document.createElement("pre");
    el.textContent = JSON.stringify(orders, null, 2);
    view.get(regionKey).appendChild(el);
    return () => el.remove();
  },
};
```

The corresponding `orders_list` tool owns validation, authorization, and the
server-only database connection. Prefer operation-shaped tools such as
`orders_list` or `orders_approve` over arbitrary SQL or generic RPC. To ask the
Habitat agent for a normal conversational turn, use `shell:conversation`;
reserve a server tool that calls a model for a narrow non-conversational
operation. Full-stack component manifests and server `backend.ts` modules are
a later layer over this capability boundary, not current substrate APIs.

## Umwelten Shell (`@umwelten/substrate/serve`)

`createShellHandler`, `resolveShellRequest`, `listShellComponents`, `createGalleryHandler`, and `startSubstrateGallery` serve the zero-build plain-ESM Shell (`/shell/`), solo panel pages (`/shell/solo/<id>/`), interactive component gallery (`pnpm run substrate:gallery`), dynamic authoring contract (`/shell/llms.txt`), `design.md` theming (`/shell/theme.css`, `/shell/theme.json`, `parseDesignMd`, `compileThemeCss`, `THEME_PRESETS`, `DENSITY_PRESETS`), shared UI/SVG/event helpers (`../substrate/ui.js`: `el`, `svgEl`, `createPanelHead`, `createEmptyState`, `createErrorBanner`, `SHELL_EVENTS`, `emitShellEvent`, `onShellEvent`), and 25 built-in components under `shell/components/`:

- **Swappable ADR 0034 Layouts**: `workbench-layout` (quiet-by-default 5-slot IDE chrome with `center`, `left`, `right`, `topbar`, transient `popover`/sub-views, and zero DOM re-parenting), `bottom-dock-layout` (full-width stage + collapsible bottom drawer), and `focus-layout` (single-stage pill switcher). Creating `custom:layout` (`layout.js`) automatically disables `workbench-layout`.
- **Quiet-by-Default Workbench Chrome API (`ctx.get(serviceKey("shell:workbench"))`)**: Optional service (never placed in `inject` so panels still work in `/shell/solo/<id>/` and bare-grid hosts) exposing `activate(zone, id)`, `openRightTab(id)`, `movePanel(id, zone)`, `toggleSplit(mode?)`, `toggleRail(side, force?)`, `maximize(zone)`, `toggleMaximize(zone)`, `registerAction(spec)`, `registerLauncherItem(spec)`, `openSubView(id, opts?)`, `openPopover(spec)`, `closePopover()`, `registerPanel(spec)`, and `getState()`.
- **Agent Authoring Contract & Static Validator (`@umwelten/substrate`)**: `SHELL_PANEL_CONTRACT`, `SHELL_LAYOUT_CONTRACT`, `validateShellComponentSource(name, code)`, and `buildShellLlmsTxt(options)` (also served live at `/shell/llms.txt`) validate zero-build ESM imports, optional `shell:workbench` usage, `export default`, and `custom:layout` invariants before mounting.
- **Built-In Panels (22 panels + 3 layouts)**:
  - *Conversation & Agent*: `thread-rail`, `chat`, `transcript-view`, `classifier-beats`, `approval-gate`, `beats`, `traces`, `terminal`, `workspace`
  - *Data & Visualization*: `kpi-strip`, `chart-panel`, `data-table`, `detail-inspector`, `checklist-panel`, `diff-viewer`, `activity-log`, `form-panel`, `markdown-doc`
  - *Chrome & Utilities*: `command-palette`, `theme-switcher`, `connections`, `fleet-connections`

```bash
pnpm --filter @umwelten/substrate test:run
pnpm --filter @umwelten/substrate example
pnpm run substrate:gallery
```
