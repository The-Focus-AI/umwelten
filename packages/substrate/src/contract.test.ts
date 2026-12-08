import { describe, expect, it } from "vitest";
import {
  SHELL_LAYOUT_CONTRACT,
  SHELL_PANEL_CONTRACT,
  buildShellLlmsTxt,
  validateShellComponentSource,
} from "./contract.js";

describe("validateShellComponentSource", () => {
  it("accepts a valid panel following SHELL_PANEL_CONTRACT", () => {
    const validPanel = `
import { serviceKey } from "../substrate/index.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:notes",
  inject: [regionKey, baseKey],
  apply(ctx, view) {
    const region = view.get(regionKey);
    const wb = ctx.get(workbenchKey);
    const el = document.createElement("section");
    el.className = "shell-card";
    el.dataset.component = "custom:notes";
    el.dataset.title = "Notes";
    el.dataset.zone = "right";
    if (wb) wb.openRightTab("custom:notes");
    region.append(el);
    return () => el.remove();
  },
};
`;
    const res = validateShellComponentSource("notes.js", validPanel);
    expect(res).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it("rejects bare module specifiers in static import and export-from statements", () => {
    const bareImport = `
import { serviceKey } from "@umwelten/substrate";
import React from 'react';
export { helper } from "lodash-es";

export default {
  name: "custom:bad",
  inject: [],
  apply() {},
};
`;
    const res = validateShellComponentSource("bad.js", bareImport);
    expect(res.ok).toBe(false);
    expect(res.errors).toHaveLength(3);
    expect(res.errors[0]).toContain("@umwelten/substrate");
    expect(res.errors[1]).toContain("react");
    expect(res.errors[2]).toContain("lodash-es");
  });

  it("accepts relative, root-relative, http(s), and data URL specifiers", () => {
    const validImports = `
import { serviceKey } from "../substrate/index.js";
import { helper } from "./helper.js";
import { shared } from "/shell/components/shared.js";
import htm from "https://esm.sh/htm@3.1.1";
import localLib from "http://localhost:8080/lib.js";
import dataMod from "data:text/javascript,export default 1";

export default {
  name: "custom:urls",
  inject: [serviceKey("shell:region")],
  apply() {},
};
`;
    const res = validateShellComponentSource("urls.js", validImports);
    expect(res).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it("rejects workbenchKey or serviceKey('shell:workbench') inside inject with exact guidance", () => {
    const withWorkbenchKey = `
import { serviceKey } from "../substrate/index.js";
const regionKey = serviceKey("shell:region");
const workbenchKey = serviceKey("shell:workbench");

export default {
  name: "custom:blocked",
  inject: [regionKey, workbenchKey],
  apply() {},
};
`;
    const res1 = validateShellComponentSource("blocked.js", withWorkbenchKey);
    expect(res1.ok).toBe(false);
    expect(res1.errors.some((e) =>
      e.includes("remove workbenchKey from inject and read it optionally via ctx.get(workbenchKey)"),
    )).toBe(true);

    const withInlineKey = `
import { serviceKey } from "../substrate/index.js";
export default {
  name: "custom:blocked-inline",
  inject: [serviceKey("shell:region"), serviceKey('shell:workbench')],
  apply() {},
};
`;
    const res2 = validateShellComponentSource("blocked-inline.js", withInlineKey);
    expect(res2.ok).toBe(false);
    expect(res2.errors.some((e) =>
      e.includes("remove workbenchKey from inject and read it optionally via ctx.get(workbenchKey)"),
    )).toBe(true);
  });

  it("ignores quotes inside regex literals so valid export default checks pass", () => {
    const withRegex = `
import { serviceKey } from "../substrate/index.js";

function csvEscape(s) {
  return /[",\\n]/.test(s) ? \`"\${s.replace(/"/g, '""')}"\` : s;
}

export default {
  name: "data-table",
  inject: [serviceKey("shell:region")],
  apply() { return () => csvEscape("a"); },
};
`;
    expect(validateShellComponentSource("data-table.js", withRegex)).toEqual({
      ok: true,
      errors: [],
      warnings: [],
    });
  });

  it("rejects modules missing export default", () => {
    const noDefault = `
import { serviceKey } from "../substrate/index.js";
// export default { name: "commented-out" };
const doc = "export default { name: 'in-string' }";
export const spec = { name: "named-only", inject: [], apply() {} };
`;
    const res = validateShellComponentSource("no-default.js", noDefault);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("export default"))).toBe(true);
  });

  it("warns when layout or layout.js lacks MutationObserver or header.topbar solo-page guard", () => {
    const bareLayout = `
import { serviceKey } from "../substrate/index.js";
export default {
  name: "custom:layout",
  inject: [serviceKey("shell:region")],
  apply() { return () => {}; },
};
`;
    const res = validateShellComponentSource("layout.js", bareLayout);
    expect(res.ok).toBe(true);
    expect(res.errors).toEqual([]);
    expect(res.warnings).toHaveLength(2);
    expect(res.warnings.every((w) => w.includes("custom:layout") && w.includes("workbench-layout"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("MutationObserver"))).toBe(true);
    expect(res.warnings.some((w) => w.includes("header.topbar"))).toBe(true);

    const compliantLayout = `
import { serviceKey } from "../substrate/index.js";
export default {
  name: "custom:layout",
  inject: [serviceKey("shell:region")],
  apply(ctx, view) {
    if (!document.querySelector("header.topbar")) return () => {};
    const obs = new MutationObserver(() => {});
    obs.observe(view.get(serviceKey("shell:region")), { childList: true });
    return () => obs.disconnect();
  },
};
`;
    const okRes = validateShellComponentSource("layout", compliantLayout);
    expect(okRes).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it("does not false-trigger on comments or http:// URLs inside strings", () => {
    const tricky = `
import { serviceKey } from "../substrate/index.js";
// import bad from "react";
/*
  import alsoBad from "vue";
  inject: [workbenchKey]
*/
const docsUrl = "https://example.com/docs // not a comment";
const snippet = 'import fake from "not-real"; export * from "fake-pkg";';

export default {
  name: "custom:tricky",
  inject: [
    serviceKey("shell:region"),
    // workbenchKey
    /* serviceKey("shell:workbench") */
  ],
  apply(_ctx, view) {
    const pre = document.createElement("pre");
    pre.textContent = docsUrl + snippet;
    view.get(serviceKey("shell:region")).append(pre);
    return () => pre.remove();
  },
};
`;
    const res = validateShellComponentSource("tricky.js", tricky);
    expect(res).toEqual({ ok: true, errors: [], warnings: [] });
  });
});

describe("buildShellLlmsTxt", () => {
  const baseEntries = [
    { id: "chat", url: "./components/chat.js" },
    { id: "custom:metrics", url: "./custom/metrics.js" },
  ];

  it("detects workbench-layout, bottom-dock-layout, focus-layout, custom:layout, and bare-grid", () => {
    const wb = buildShellLlmsTxt({
      entries: [{ id: "workbench-layout", url: "./components/workbench-layout.js" }, ...baseEntries],
      themeName: "TheFocus Dark Amber",
      basePath: "/shell",
    });
    expect(wb).toContain("`workbench-layout`");
    expect(wb).toContain("TheFocus Dark Amber");
    expect(wb).toContain("`custom:metrics`");
    expect(wb).toContain(SHELL_PANEL_CONTRACT);
    expect(wb).toContain(SHELL_LAYOUT_CONTRACT);

    const dock = buildShellLlmsTxt({
      entries: [{ id: "bottom-dock-layout", url: "./components/bottom-dock-layout.js" }, ...baseEntries],
    });
    expect(dock).toContain("Active layout**: `bottom-dock-layout`");

    const focus = buildShellLlmsTxt({
      entries: [{ id: "focus-layout", url: "./components/focus-layout.js" }, ...baseEntries],
    });
    expect(focus).toContain("Active layout**: `focus-layout`");

    const custom = buildShellLlmsTxt({
      entries: [
        { id: "workbench-layout", url: "./components/workbench-layout.js", disabled: true },
        { id: "custom:layout", url: "./custom/layout.js" },
        ...baseEntries,
      ],
    });
    expect(custom).toContain("Active layout**: `custom:layout`");

    const bare = buildShellLlmsTxt({
      entries: [
        { id: "workbench-layout", url: "./components/workbench-layout.js", disabled: true },
        ...baseEntries,
      ],
    });
    expect(bare).toContain("Active layout**: `bare-grid`");
  });
});
