/**
 * Umwelten Shell built-in component: `theme-switcher`
 *
 * Live theming control panel for switching color presets, fonts, density,
 * padding, radii, borders, and pasting/exporting `design.md` visual identities.
 */
import { serviceKey } from "../substrate/index.js";
import {
  THEME_PRESETS,
  DENSITY_PRESETS,
  parseDesignMd,
  serializeDesignMd,
  applyThemeToDocument,
  cloneTheme,
} from "../substrate/theme.js";

const regionKey = serviceKey("shell:region");
const baseKey = serviceKey("shell:base");

const FONT_STACKS = [
  {
    id: "geist",
    label: "Geist",
    sans: '"Geist", -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
    mono: '"Geist Mono", ui-monospace, monospace',
    display: 'Georgia, "Times New Roman", serif',
  },
  {
    id: "space-inter",
    label: "Space Grotesk + Inter",
    sans: '"Inter", "Geist", Arial, system-ui, sans-serif',
    mono: '"JetBrains Mono", "Geist Mono", monospace',
    display: '"Space Grotesk", "Geist", Arial, sans-serif',
  },
  {
    id: "swiss",
    label: "IBM Plex / Helvetica",
    sans: '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif',
    mono: '"Geist Mono", ui-monospace, monospace',
    display: '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif',
  },
  {
    id: "mono",
    label: "Monospace Tech",
    sans: '"JetBrains Mono", "Geist Mono", ui-monospace, monospace',
    mono: '"JetBrains Mono", "Geist Mono", ui-monospace, monospace',
    display: '"JetBrains Mono", "Geist Mono", ui-monospace, monospace',
  },
];

export default {
  name: "theme-switcher",
  inject: [regionKey, baseKey],
  apply(_ctx, view, config = {}) {
    const region = view.get(regionKey);
    const base = view.get(baseKey);
    const id = config?.id || "theme-switcher";
    const title = config?.title || "Theme & Design.md";

    let storageScope = "/shell/";
    try {
      storageScope = new URL(base).pathname || "/shell/";
    } catch {
      /* fallback */
    }
    const STORAGE_KEY = `umw.theme.v1:${storageScope}`;

    let currentTheme = cloneTheme(THEME_PRESETS[config?.defaultTheme || "habitats-light"]);
    let currentDensity = config?.defaultDensity || "comfortable";
    let hostDefaultTheme = cloneTheme(currentTheme);

    const card = document.createElement("section");
    card.className = "shell-card";
    card.dataset.component = id;
    card.dataset.zone = config?.zone || "right";
    card.dataset.title = title;
    card.style.cssText = "display:flex;flex-direction:column;gap:12px;";

    const head = document.createElement("div");
    head.className = "umw-panel-head";
    const h2 = document.createElement("h2");
    h2.textContent = title;
    const modeTag = document.createElement("span");
    modeTag.className = "tag";
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "btn ghost sm";
    resetBtn.textContent = "Reset";
    const headRight = document.createElement("div");
    headRight.className = "umw-panel-actions";
    headRight.append(modeTag, resetBtn);
    head.append(h2, headRight);

    // 1. Theme Presets
    const presetSec = document.createElement("div");
    presetSec.className = "umw-theme-section";
    const presetLbl = document.createElement("div");
    presetLbl.className = "umw-theme-label";
    presetLbl.textContent = "Presets";
    const presetRow = document.createElement("div");
    presetRow.className = "umw-theme-row";
    const presetBtns = new Map();
    for (const [pid, preset] of Object.entries(THEME_PRESETS)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn secondary sm umw-theme-pill";
      b.dataset.presetId = pid;
      b.textContent = preset.name.replace(" (v0.2)", "");
      b.onclick = () => {
        currentTheme = cloneTheme(preset);
        applyAndSave();
      };
      presetBtns.set(pid, b);
      presetRow.append(b);
    }
    presetSec.append(presetLbl, presetRow);

    // 2. Density Presets
    const densitySec = document.createElement("div");
    densitySec.className = "umw-theme-section";
    const densityLbl = document.createElement("div");
    densityLbl.className = "umw-theme-label";
    densityLbl.textContent = "Padding & Density";
    const densityRow = document.createElement("div");
    densityRow.className = "umw-theme-row";
    const densityBtns = new Map();
    for (const did of Object.keys(DENSITY_PRESETS)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn secondary sm umw-theme-pill";
      b.dataset.densityId = did;
      b.textContent = did[0].toUpperCase() + did.slice(1);
      b.onclick = () => {
        currentDensity = did;
        applyAndSave();
      };
      densityBtns.set(did, b);
      densityRow.append(b);
    }
    densitySec.append(densityLbl, densityRow);

    // 3. Fonts, Padding, Radius & Border Controls
    const tuneSec = document.createElement("div");
    tuneSec.className = "umw-theme-section";
    const tuneLbl = document.createElement("div");
    tuneLbl.className = "umw-theme-label";
    tuneLbl.textContent = "Typography & Shape";

    const tuneGrid = document.createElement("div");
    tuneGrid.style.cssText = "display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;";

    const fontSel = document.createElement("select");
    fontSel.className = "input";
    fontSel.setAttribute("aria-label", "Font family preset");
    for (const fs of FONT_STACKS) {
      const o = document.createElement("option");
      o.value = fs.id;
      o.textContent = fs.label;
      fontSel.append(o);
    }
    fontSel.onchange = () => {
      const hit = FONT_STACKS.find((f) => f.id === fontSel.value);
      if (!hit) return;
      currentTheme.fonts = { ...currentTheme.fonts, sans: hit.sans, mono: hit.mono, display: hit.display };
      applyAndSave();
    };

    const radiusSel = document.createElement("select");
    radiusSel.className = "input";
    radiusSel.setAttribute("aria-label", "Corner radius");
    for (const [val, label] of [
      ["0px", "Square (0px)"],
      ["4px", "Crisp (4px)"],
      ["8px", "Rounded (8px)"],
      ["14px", "Soft (14px)"],
    ]) {
      const o = document.createElement("option");
      o.value = val;
      o.textContent = label;
      radiusSel.append(o);
    }
    radiusSel.onchange = () => {
      const r = radiusSel.value;
      const n = Number.parseInt(r, 10) || 0;
      currentTheme.shape.rSm = `${Math.max(0, Math.round(n * 0.65))}px`;
      currentTheme.shape.rMd = r;
      currentTheme.shape.rLg = `${Math.round(n * 1.4)}px`;
      currentTheme.shape.rXl = `${Math.round(n * 1.8)}px`;
      applyAndSave();
    };

    const padRange = document.createElement("input");
    padRange.type = "range";
    padRange.min = "8";
    padRange.max = "32";
    padRange.step = "2";
    padRange.setAttribute("aria-label", "Card padding px");
    padRange.oninput = () => {
      currentTheme.spacing.cardPad = `${padRange.value}px`;
      currentTheme.spacing.panePadX = `${padRange.value}px`;
      applyAndSave();
    };

    const borderSel = document.createElement("select");
    borderSel.className = "input";
    borderSel.setAttribute("aria-label", "Border width");
    for (const bw of ["1px", "2px"]) {
      const o = document.createElement("option");
      o.value = bw;
      o.textContent = `${bw} border`;
      borderSel.append(o);
    }
    borderSel.onchange = () => {
      currentTheme.shape.borderW = borderSel.value;
      applyAndSave();
    };

    tuneGrid.append(fontSel, radiusSel, borderSel, padRange);
    tuneSec.append(tuneLbl, tuneGrid);

    // 4. Key Color Pickers
    const colorSec = document.createElement("div");
    colorSec.className = "umw-theme-section";
    const colorLbl = document.createElement("div");
    colorLbl.className = "umw-theme-label";
    colorLbl.textContent = "Palette";
    const colorGrid = document.createElement("div");
    colorGrid.className = "umw-theme-colors";
    const colorInputs = new Map();
    for (const [key, label] of [
      ["bg", "Background"],
      ["surface", "Surface"],
      ["ink", "Ink"],
      ["action", "Action"],
    ]) {
      const swatch = document.createElement("label");
      swatch.className = "umw-theme-swatch";
      const span = document.createElement("span");
      span.textContent = label;
      const inp = document.createElement("input");
      inp.type = "color";
      inp.setAttribute("aria-label", `${label} color`);
      inp.oninput = () => {
        currentTheme.colors[key] = inp.value;
        if (key === "action") currentTheme.colors.accent = inp.value;
        applyAndSave();
      };
      colorInputs.set(key, inp);
      swatch.append(span, inp);
      colorGrid.append(swatch);
    }
    colorSec.append(colorLbl, colorGrid);

    // 5. design.md Import / Export
    const mdSec = document.createElement("div");
    mdSec.className = "umw-theme-section";
    const mdLbl = document.createElement("div");
    mdLbl.className = "umw-theme-label";
    mdLbl.textContent = "design.md Identity";
    const mdArea = document.createElement("textarea");
    mdArea.className = "input mono";
    mdArea.rows = 6;
    mdArea.placeholder = "Paste any design.md (frontmatter, :root CSS vars, or token table)…";
    mdArea.style.cssText = "width:100%;font-size:11.5px;resize:vertical;";

    const mdActions = document.createElement("div");
    mdActions.className = "umw-panel-actions";
    const applyMdBtn = document.createElement("button");
    applyMdBtn.type = "button";
    applyMdBtn.className = "btn primary sm";
    applyMdBtn.textContent = "Apply design.md";
    const exportMdBtn = document.createElement("button");
    exportMdBtn.type = "button";
    exportMdBtn.className = "btn secondary sm";
    exportMdBtn.textContent = "Export design.md";
    const mdStatus = document.createElement("span");
    mdStatus.className = "note";
    mdActions.append(applyMdBtn, exportMdBtn, mdStatus);
    mdSec.append(mdLbl, mdArea, mdActions);

    card.append(head, presetSec, densitySec, tuneSec, colorSec, mdSec);
    region.append(card);

    function syncControls(applied) {
      modeTag.textContent = `${applied.id} · ${currentDensity}`;
      for (const [pid, b] of presetBtns.entries()) {
        b.setAttribute("aria-pressed", pid === applied.id ? "true" : "false");
      }
      for (const [did, b] of densityBtns.entries()) {
        b.setAttribute("aria-pressed", did === currentDensity ? "true" : "false");
      }
      padRange.value = String(Number.parseInt(applied.spacing.cardPad, 10) || 20);
      borderSel.value = applied.shape.borderW === "2px" ? "2px" : "1px";
      radiusSel.value = ["0px", "4px", "8px", "14px"].includes(applied.shape.rMd)
        ? applied.shape.rMd
        : "4px";
      for (const [k, inp] of colorInputs.entries()) {
        const val = applied.colors[k];
        if (/^#[0-9a-f]{6}$/i.test(val)) inp.value = val;
      }
    }

    function applyAndSave() {
      const applied = applyThemeToDocument(currentTheme, currentDensity);
      syncControls(applied);
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ theme: currentTheme, density: currentDensity }),
        );
      } catch {
        /* ignore */
      }
    }

    applyMdBtn.onclick = () => {
      if (!mdArea.value.trim()) {
        mdStatus.textContent = "Paste a design.md first.";
        return;
      }
      currentTheme = parseDesignMd(mdArea.value);
      applyAndSave();
      mdStatus.textContent = `Applied "${currentTheme.name}" (${currentTheme.mode})`;
    };

    exportMdBtn.onclick = () => {
      const applied = applyThemeToDocument(currentTheme, currentDensity);
      const out = serializeDesignMd(applied);
      mdArea.value = out;
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(out).catch(() => {});
      }
      mdStatus.textContent = "Exported current tokens to Markdown.";
    };

    resetBtn.onclick = () => {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch {
        /* ignore */
      }
      currentTheme = cloneTheme(hostDefaultTheme);
      currentDensity = config?.defaultDensity || "comfortable";
      document.getElementById("umw-custom-theme")?.remove();
      delete document.documentElement.dataset.theme;
      delete document.documentElement.dataset.themeMode;
      delete document.documentElement.dataset.density;
      syncControls(currentTheme);
      mdStatus.textContent = "Reset to host default.";
    };

    // Hydrate from host ./theme.json and/or saved local override
    async function init() {
      try {
        const res = await fetch(new URL("theme.json", base));
        if (res.ok) {
          const data = await res.json();
          if (data?.theme) {
            hostDefaultTheme = cloneTheme(data.theme);
            if (!localStorage.getItem(STORAGE_KEY) && data.custom) {
              currentTheme = cloneTheme(data.theme);
            }
          }
        }
      } catch {
        /* offline / no theme.json */
      }
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (parsed?.theme) currentTheme = cloneTheme(parsed.theme);
          if (parsed?.density) currentDensity = parsed.density;
          applyThemeToDocument(currentTheme, currentDensity);
        } else if (config?.defaultTheme) {
          applyThemeToDocument(currentTheme, currentDensity);
        }
      } catch {
        /* ignore */
      }
      syncControls(currentTheme);
    }

    void init();

    return () => {
      card.remove();
    };
  },
};
