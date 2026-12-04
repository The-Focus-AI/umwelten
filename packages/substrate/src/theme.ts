/**
 * Isomorphic Shell Theming & `design.md` Token Compiler (zero dependencies).
 *
 * Converts preset visual identities, density profiles, or `design.md` Markdown
 * specs (YAML frontmatter, CSS `:root` blocks, or token tables) into the exact
 * CSS custom properties consumed by `packages/substrate/shell/theme.css`.
 */

export type DensityId = "compact" | "comfortable" | "spacious";

export interface ShellThemeColors {
  bg: string;
  bgSubtle: string;
  surface: string;
  border: string;
  borderStrong: string;
  ink: string;
  ink2: string;
  ink3: string;
  ink4: string;
  ink5: string;
  action: string;
  actionHover: string;
  onAction: string;
  accent: string;
  live: string;
  liveBg: string;
  liveBorder: string;
  warn: string;
  warnBg: string;
  warnBorder: string;
  info: string;
  infoBg: string;
  infoBorder: string;
  danger: string;
  dangerBg: string;
  dangerBorder: string;
}

export interface ShellThemeFonts {
  sans: string;
  mono: string;
  display: string;
  googleFontsUrl?: string;
}

export interface ShellThemeShape {
  rSm: string;
  rMd: string;
  rLg: string;
  rXl: string;
  borderW: string;
  shadowSm: string;
  shadow: string;
  shadowMd: string;
  shadowLg: string;
}

export interface ShellThemeSpacing {
  cardPad: string;
  panePadY: string;
  panePadX: string;
  gutter: string;
  controlH: string;
  controlHSm: string;
  railLeft: string;
  frameMax: string;
}

export interface ShellThemeTypography {
  textXs: string;
  textSm: string;
  textBase: string;
  textLg: string;
  labelTransform: string;
  labelTracking: string;
}

export interface ShellTheme {
  id: string;
  name: string;
  description?: string;
  mode: "light" | "dark";
  colors: ShellThemeColors;
  fonts: ShellThemeFonts;
  shape: ShellThemeShape;
  spacing: ShellThemeSpacing;
  typography: ShellThemeTypography;
}

const LIGHT_STATE_COLORS = {
  live: "#00875a",
  liveBg: "#f0f9f4",
  liveBorder: "#c6e7d5",
  warn: "#b45309",
  warnBg: "#fef7e6",
  warnBorder: "#fde7b8",
  info: "#0070f3",
  infoBg: "#eff6ff",
  infoBorder: "#bfdbfe",
  danger: "#c1121f",
  dangerBg: "#fef2f2",
  dangerBorder: "#fecaca",
};

const DARK_STATE_COLORS = {
  live: "#4ade80",
  liveBg: "rgba(34, 197, 94, 0.14)",
  liveBorder: "rgba(74, 222, 128, 0.35)",
  warn: "#fbbf24",
  warnBg: "rgba(251, 191, 36, 0.14)",
  warnBorder: "rgba(251, 191, 36, 0.35)",
  info: "#60a5fa",
  infoBg: "rgba(96, 165, 250, 0.14)",
  infoBorder: "rgba(96, 165, 250, 0.35)",
  danger: "#f87171",
  dangerBg: "rgba(248, 113, 113, 0.16)",
  dangerBorder: "rgba(248, 113, 113, 0.38)",
};

const DEFAULT_SPACING: ShellThemeSpacing = {
  cardPad: "20px",
  panePadY: "14px",
  panePadX: "18px",
  gutter: "12px",
  controlH: "36px",
  controlHSm: "28px",
  railLeft: "240px",
  frameMax: "1320px",
};

const DEFAULT_TYPOGRAPHY: ShellThemeTypography = {
  textXs: "11.5px",
  textSm: "13px",
  textBase: "14px",
  textLg: "16px",
  labelTransform: "none",
  labelTracking: "normal",
};

export const THEME_PRESETS: Record<string, ShellTheme> = {
  "habitats-light": {
    id: "habitats-light",
    name: "Habitats Light (v0.2)",
    description: "Clean monochrome light shell with Geist sans/mono and subtle radii.",
    mode: "light",
    colors: {
      bg: "#fafafa",
      bgSubtle: "#f5f5f5",
      surface: "#ffffff",
      border: "#ececec",
      borderStrong: "#e0e0e0",
      ink: "#0a0a0a",
      ink2: "#404040",
      ink3: "#737373",
      ink4: "#a3a3a3",
      ink5: "#d4d4d4",
      action: "#0a0a0a",
      actionHover: "#000000",
      onAction: "#ffffff",
      accent: "#0a0a0a",
      ...LIGHT_STATE_COLORS,
    },
    fonts: {
      sans: '"Geist", -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
      mono: '"Geist Mono", ui-monospace, "SF Mono", Monaco, monospace',
      display: 'Georgia, "Times New Roman", serif',
    },
    shape: {
      rSm: "4px",
      rMd: "6px",
      rLg: "10px",
      rXl: "14px",
      borderW: "1px",
      shadowSm: "0 1px 2px 0 rgb(0 0 0 / 0.04)",
      shadow: "0 1px 3px 0 rgb(0 0 0 / 0.05), 0 1px 2px 0 rgb(0 0 0 / 0.03)",
      shadowMd: "0 4px 12px -2px rgb(0 0 0 / 0.08), 0 2px 4px -1px rgb(0 0 0 / 0.04)",
      shadowLg: "0 10px 30px -8px rgb(0 0 0 / 0.18)",
    },
    spacing: { ...DEFAULT_SPACING },
    typography: { ...DEFAULT_TYPOGRAPHY },
  },

  "thefocus-dark-amber": {
    id: "thefocus-dark-amber",
    name: "TheFocus.AI Dark & Amber",
    description: "Ink #0E1014, Slate #1A1E26, Cream #F3F1EA, Amber #F2B33D, square 0px corners, 2px rules.",
    mode: "dark",
    colors: {
      bg: "#0E1014",
      bgSubtle: "#141820",
      surface: "#1A1E26",
      border: "#2F343E",
      borderStrong: "#434A57",
      ink: "#F3F1EA",
      ink2: "#B9BDC6",
      ink3: "#8D929C",
      ink4: "#686E7A",
      ink5: "#3A404D",
      action: "#F2B33D",
      actionHover: "#F7C663",
      onAction: "#0E1014",
      accent: "#F2B33D",
      ...DARK_STATE_COLORS,
      warn: "#60a5fa",
      warnBg: "rgba(96, 165, 250, 0.15)",
      warnBorder: "rgba(96, 165, 250, 0.38)",
    },
    fonts: {
      sans: '"Inter", "Geist", Arial, system-ui, sans-serif',
      mono: '"JetBrains Mono", "Geist Mono", "Courier New", monospace',
      display: '"Space Grotesk", "Geist", Arial, sans-serif',
    },
    shape: {
      rSm: "0px",
      rMd: "0px",
      rLg: "0px",
      rXl: "0px",
      borderW: "2px",
      shadowSm: "none",
      shadow: "none",
      shadowMd: "none",
      shadowLg: "0 0 0 1px #2F343E",
    },
    spacing: { ...DEFAULT_SPACING },
    typography: {
      ...DEFAULT_TYPOGRAPHY,
      labelTransform: "uppercase",
      labelTracking: "0.08em",
    },
  },

  "thefocus-cream": {
    id: "thefocus-cream",
    name: "TheFocus.AI Cream",
    description: "Warm Cream #F3F1EA paper surface with #0E1014 ink, #7A4F00 accessible labels, and #F2B33D fills.",
    mode: "light",
    colors: {
      bg: "#F3F1EA",
      bgSubtle: "#E9E5D8",
      surface: "#FAF8F3",
      border: "#C9C5B8",
      borderStrong: "#9E998A",
      ink: "#0E1014",
      ink2: "#4A4F58",
      ink3: "#5C616B",
      ink4: "#7E838D",
      ink5: "#B5B1A3",
      action: "#F2B33D",
      actionHover: "#E2A22B",
      onAction: "#0E1014",
      accent: "#7A4F00",
      ...LIGHT_STATE_COLORS,
    },
    fonts: {
      sans: '"Inter", "Geist", Arial, system-ui, sans-serif',
      mono: '"JetBrains Mono", "Geist Mono", "Courier New", monospace',
      display: '"Space Grotesk", "Geist", Arial, sans-serif',
    },
    shape: {
      rSm: "0px",
      rMd: "0px",
      rLg: "0px",
      rXl: "0px",
      borderW: "2px",
      shadowSm: "none",
      shadow: "none",
      shadowMd: "none",
      shadowLg: "none",
    },
    spacing: { ...DEFAULT_SPACING },
    typography: {
      ...DEFAULT_TYPOGRAPHY,
      labelTransform: "uppercase",
      labelTracking: "0.08em",
    },
  },

  "swiss-editorial": {
    id: "swiss-editorial",
    name: "Swiss Editorial",
    description: "Warm stone neutral canvas, crisp vermilion accent, tight Swiss typographic hierarchy.",
    mode: "light",
    colors: {
      bg: "#f5f5f4",
      bgSubtle: "#eceae6",
      surface: "#ffffff",
      border: "#e2dfd8",
      borderStrong: "#cbc6bc",
      ink: "#1c1917",
      ink2: "#44403c",
      ink3: "#78716c",
      ink4: "#a8a29e",
      ink5: "#d6d3d1",
      action: "#1c1917",
      actionHover: "#0c0a09",
      onAction: "#fafaf9",
      accent: "#ea580c",
      ...LIGHT_STATE_COLORS,
    },
    fonts: {
      sans: '"IBM Plex Sans", "Helvetica Neue", "Geist", Arial, sans-serif',
      mono: '"Geist Mono", ui-monospace, monospace',
      display: '"IBM Plex Sans", "Helvetica Neue", Arial, sans-serif',
    },
    shape: {
      rSm: "2px",
      rMd: "2px",
      rLg: "4px",
      rXl: "6px",
      borderW: "1px",
      shadowSm: "none",
      shadow: "none",
      shadowMd: "0 2px 8px rgb(28 25 23 / 0.08)",
      shadowLg: "0 8px 24px rgb(28 25 23 / 0.12)",
    },
    spacing: { ...DEFAULT_SPACING },
    typography: { ...DEFAULT_TYPOGRAPHY },
  },

  "mycel-forest": {
    id: "mycel-forest",
    name: "Mycel Forest",
    description: "Exchange emerald night surface (#07100C) with luminous mint (#C7F4AA) highlights.",
    mode: "dark",
    colors: {
      bg: "#07100c",
      bgSubtle: "#0b1710",
      surface: "#0f2017",
      border: "#1d3527",
      borderStrong: "#2d513c",
      ink: "#edf4ed",
      ink2: "#b8cbbd",
      ink3: "#839187",
      ink4: "#5f7065",
      ink5: "#264030",
      action: "#c7f4aa",
      actionHover: "#d8f9c2",
      onAction: "#07100c",
      accent: "#c7f4aa",
      ...DARK_STATE_COLORS,
    },
    fonts: {
      sans: '"Geist", Arial, system-ui, sans-serif',
      mono: '"Geist Mono", ui-monospace, monospace',
      display: 'Georgia, "Times New Roman", serif',
    },
    shape: {
      rSm: "0px",
      rMd: "2px",
      rLg: "4px",
      rXl: "6px",
      borderW: "1px",
      shadowSm: "none",
      shadow: "none",
      shadowMd: "none",
      shadowLg: "0 12px 32px rgb(0 0 0 / 0.45)",
    },
    spacing: { ...DEFAULT_SPACING },
    typography: { ...DEFAULT_TYPOGRAPHY },
  },
};

export const DENSITY_PRESETS: Record<
  DensityId,
  Partial<ShellThemeSpacing> & { textBase: string; textSm: string; textXs: string }
> = {
  compact: {
    cardPad: "12px",
    panePadY: "10px",
    panePadX: "12px",
    gutter: "8px",
    controlH: "30px",
    controlHSm: "24px",
    textBase: "13px",
    textSm: "12px",
    textXs: "11px",
  },
  comfortable: {
    cardPad: "20px",
    panePadY: "14px",
    panePadX: "18px",
    gutter: "12px",
    controlH: "36px",
    controlHSm: "28px",
    textBase: "14px",
    textSm: "13px",
    textXs: "11.5px",
  },
  spacious: {
    cardPad: "28px",
    panePadY: "18px",
    panePadX: "24px",
    gutter: "16px",
    controlH: "40px",
    controlHSm: "32px",
    textBase: "15px",
    textSm: "13.5px",
    textXs: "12px",
  },
};

export function cloneTheme(theme: ShellTheme): ShellTheme {
  return {
    ...theme,
    colors: { ...theme.colors },
    fonts: { ...theme.fonts },
    shape: { ...theme.shape },
    spacing: { ...theme.spacing },
    typography: { ...theme.typography },
  };
}

function slugifyId(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "custom"
  );
}

/** Determine whether a hex color (#rgb / #rrggbb) is visually dark (luminance < 0.35). */
export function isDarkColor(raw: string): boolean | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw.trim());
  if (!m) return undefined;
  let hex = m[1];
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
  const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
  const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 0.35;
}

function stripQuotes(v: string): string {
  return v.trim().replace(/^["']|["']$/g, "");
}

function parseFrontmatter(markdown: string): Record<string, unknown> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(markdown);
  if (!m) return {};
  const root: Record<string, unknown> = {};
  const stack: Array<{ indent: number; obj: Record<string, unknown> }> = [{ indent: -1, obj: root }];

  for (const rawLine of m[1].split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) continue;
    const indentMatch = /^(\s*)(.*)$/.exec(rawLine);
    if (!indentMatch) continue;
    const indent = indentMatch[1].length;
    const content = indentMatch[2];
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(content);
    if (!kv) continue;
    const key = kv[1];
    const val = kv[2].trim();

    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) {
      stack.pop();
    }
    const parent = stack[stack.length - 1].obj;
    if (!val) {
      const child: Record<string, unknown> = {};
      parent[key] = child;
      stack.push({ indent, obj: child });
    } else {
      parent[key] = stripQuotes(val);
    }
  }
  return root;
}

function parseCssVars(markdown: string): Record<string, string> {
  const vars: Record<string, string> = {};
  const blocks = [...markdown.matchAll(/```css[\s\S]*?```/gi)].map((m) => m[0]);
  const text = blocks.length > 0 ? blocks.join("\n") : markdown;
  const propRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;}\n]+);/g;
  for (const match of text.matchAll(propRe)) {
    vars[match[1].toLowerCase()] = match[2].trim();
  }
  return vars;
}

function parseMarkdownTableTokens(markdown: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim().replace(/^`|`$/g, ""));
    if (cells.length < 2) continue;
    const key = cells[0].toLowerCase();
    const val = cells[1];
    if (/^#[0-9a-f]{3,8}$/i.test(val) || /^\d+px$/i.test(val)) {
      tokens[key] = val;
    }
  }
  return tokens;
}

/**
 * Parse a `design.md` specification (YAML frontmatter, CSS `:root` vars, or
 * Markdown token tables) into a resolved `ShellTheme`.
 */
export function parseDesignMd(markdown: string, fallbackPreset = "habitats-light"): ShellTheme {
  const text = String(markdown || "");
  const fm = parseFrontmatter(text);
  const cssVars = parseCssVars(text);
  const tableTokens = parseMarkdownTableTokens(text);

  // Detect title from YAML `name` or first Markdown H1 heading
  const h1Match = /^#\s+(.+)$/m.exec(text);
  const detectedName =
    (typeof fm.name === "string" && fm.name) ||
    (h1Match ? h1Match[1].replace(/\s*:\s*fonts and colors$/i, "").trim() : "Custom Design");
  const detectedId =
    (typeof fm.id === "string" && fm.id) ||
    (typeof fm.mode === "string" ? `${slugifyId(detectedName)}-${fm.mode}` : slugifyId(detectedName));

  // Determine preliminary light/dark mode before selecting base preset defaults
  const fmColors = (fm.colors && typeof fm.colors === "object" ? fm.colors : {}) as Record<string, unknown>;
  const isTheFocusDeck =
    (Boolean(cssVars["--ink"]) && Boolean(cssVars["--cream"]) && Boolean(cssVars["--amber"])) ||
    (Boolean(tableTokens.ink) && Boolean(tableTokens.cream) && Boolean(tableTokens.amber));

  const candidateBg =
    cssVars["--bg"] ||
    (isTheFocusDeck ? cssVars["--ink"] || tableTokens.ink : undefined) ||
    (typeof fmColors.background === "string" ? fmColors.background : undefined) ||
    (typeof fmColors.bg === "string" ? fmColors.bg : undefined) ||
    tableTokens.background ||
    tableTokens["app background"];

  const darkFromBg = candidateBg ? isDarkColor(candidateBg) : undefined;
  const wantDark =
    fm.mode === "dark" ||
    darkFromBg === true ||
    (/dark and amber/i.test(text) && fm.mode !== "light");

  const basePresetKey = wantDark
    ? isTheFocusDeck
      ? "thefocus-dark-amber"
      : "mycel-forest"
    : isTheFocusDeck
      ? "thefocus-cream"
      : THEME_PRESETS[fallbackPreset]
        ? fallbackPreset
        : "habitats-light";

  const theme = cloneTheme(THEME_PRESETS[basePresetKey] ?? THEME_PRESETS["habitats-light"]);
  theme.id = detectedId;
  theme.name = detectedName;
  if (typeof fm.description === "string") theme.description = fm.description;
  theme.mode = wantDark ? "dark" : "light";

  // Refresh semantic state palette if mode flipped relative to fallback
  if (wantDark && basePresetKey === fallbackPreset) {
    Object.assign(theme.colors, DARK_STATE_COLORS);
  }

  // 1. Apply TheFocus-style CSS vars if present (`--ink` background, `--cream` text, `--amber` action, `--slate` surface)
  if (isTheFocusDeck) {
    const deckBg = cssVars["--ink"] || tableTokens.ink;
    const deckSurface = cssVars["--slate"] || tableTokens.slate;
    const deckCream = cssVars["--cream"] || tableTokens.cream;
    const deckAmber = cssVars["--amber"] || tableTokens.amber;
    if (wantDark) {
      if (deckBg) theme.colors.bg = deckBg;
      if (deckSurface) theme.colors.surface = deckSurface;
      if (cssVars["--text"] || deckCream) theme.colors.ink = cssVars["--text"] || deckCream!;
      if (cssVars["--text-body"]) theme.colors.ink2 = cssVars["--text-body"];
      if (cssVars["--text-muted"]) theme.colors.ink3 = cssVars["--text-muted"];
      if (cssVars["--border"]) theme.colors.border = cssVars["--border"];
      if (deckAmber) {
        theme.colors.action = deckAmber;
        theme.colors.accent = deckAmber;
      }
      if (deckBg) theme.colors.onAction = deckBg;
    } else {
      if (deckCream) theme.colors.bg = deckCream;
      if (cssVars["--text-on-light"] || deckBg) {
        theme.colors.ink = cssVars["--text-on-light"] || deckBg!;
        theme.colors.onAction = cssVars["--text-on-light"] || deckBg!;
      }
      if (cssVars["--text-body-on-light"]) theme.colors.ink2 = cssVars["--text-body-on-light"];
      if (cssVars["--text-muted-on-light"]) theme.colors.ink3 = cssVars["--text-muted-on-light"];
      if (cssVars["--border-on-light"]) theme.colors.border = cssVars["--border-on-light"];
      if (deckAmber) theme.colors.action = deckAmber;
      if (cssVars["--amber-on-light"]) theme.colors.accent = cssVars["--amber-on-light"];
    }
  } else {
    // Standard CSS var mappings (`--bg`, `--surface`, `--ink`, `--action`, etc.)
    const mapColor = (cssName: string, key: keyof ShellThemeColors) => {
      if (cssVars[cssName]) theme.colors[key] = cssVars[cssName];
    };
    mapColor("--bg", "bg");
    mapColor("--bg-subtle", "bgSubtle");
    mapColor("--surface", "surface");
    mapColor("--panel", "surface");
    mapColor("--border", "border");
    mapColor("--line", "border");
    mapColor("--border-strong", "borderStrong");
    mapColor("--ink", "ink");
    mapColor("--ink-2", "ink2");
    mapColor("--ink-3", "ink3");
    mapColor("--muted", "ink3");
    mapColor("--ink-4", "ink4");
    mapColor("--ink-5", "ink5");
    mapColor("--action", "action");
    mapColor("--action-hover", "actionHover");
    mapColor("--on-action", "onAction");
    mapColor("--accent", "accent");
    mapColor("--live", "live");
    mapColor("--warn", "warn");
    mapColor("--info", "info");
    mapColor("--danger", "danger");
    mapColor("--error", "danger");
  }

  // 2. Apply YAML frontmatter colors (`colors:`)
  const pickFmColor = (val: unknown, target: keyof ShellThemeColors) => {
    if (typeof val === "string" && val && !val.startsWith("{")) {
      theme.colors[target] = val;
    }
  };
  pickFmColor(fmColors.background ?? fmColors.bg, "bg");
  pickFmColor(fmColors.muted ?? fmColors["bg-subtle"], "bgSubtle");
  pickFmColor(fmColors.card ?? fmColors.surface, "surface");
  pickFmColor(fmColors.border, "border");
  pickFmColor(fmColors.input ?? fmColors["border-strong"], "borderStrong");
  pickFmColor(fmColors.foreground ?? fmColors.ink, "ink");
  pickFmColor(fmColors["muted-foreground"] ?? fmColors["ink-3"], "ink3");
  pickFmColor(fmColors.primary ?? fmColors.action, "action");
  pickFmColor(fmColors["primary-foreground"] ?? fmColors["on-action"], "onAction");
  pickFmColor(fmColors.brand ?? fmColors.accent ?? fmColors.primary, "accent");
  pickFmColor(fmColors.destructive ?? fmColors.danger, "danger");

  // 3. Fonts (CSS vars, YAML typography, Google Fonts <link>)
  if (cssVars["--font-sans"]) theme.fonts.sans = cssVars["--font-sans"];
  if (cssVars["--font-body"]) theme.fonts.sans = cssVars["--font-body"];
  if (cssVars["--font-mono"]) theme.fonts.mono = cssVars["--font-mono"];
  if (cssVars["--font-display"]) theme.fonts.display = cssVars["--font-display"];

  const fmTypo = (fm.typography && typeof fm.typography === "object" ? fm.typography : {}) as Record<string, unknown>;
  const bodyObj = (fmTypo["body-md"] ?? fmTypo["body-sm"]) as Record<string, unknown> | undefined;
  const codeObj = fmTypo["code-md"] as Record<string, unknown> | undefined;
  const headObj = (fmTypo["headline-xl"] ?? fmTypo["headline-lg"]) as Record<string, unknown> | undefined;
  if (typeof fmTypo.sans === "string") theme.fonts.sans = fmTypo.sans;
  else if (typeof bodyObj?.fontFamily === "string") theme.fonts.sans = bodyObj.fontFamily;
  if (typeof fmTypo.mono === "string") theme.fonts.mono = fmTypo.mono;
  else if (typeof codeObj?.fontFamily === "string") theme.fonts.mono = codeObj.fontFamily;
  if (typeof fmTypo.display === "string") theme.fonts.display = fmTypo.display;
  else if (typeof headObj?.fontFamily === "string") theme.fonts.display = headObj.fontFamily;

  const gfontsMatch = /https:\/\/fonts\.googleapis\.com\/css2\?[^"'\s>]+/i.exec(text);
  if (gfontsMatch) theme.fonts.googleFontsUrl = gfontsMatch[0];

  // 4. Shape, radii, borders, shadows, spacing
  const fmRounded = (fm.rounded && typeof fm.rounded === "object" ? fm.rounded : {}) as Record<string, unknown>;
  if (typeof fmRounded.sm === "string") theme.shape.rSm = fmRounded.sm;
  if (typeof fmRounded.md === "string") theme.shape.rMd = fmRounded.md;
  if (typeof fmRounded.lg === "string") theme.shape.rLg = fmRounded.lg;
  if (typeof fmRounded.xl === "string") theme.shape.rXl = fmRounded.xl;

  if (cssVars["--r-sm"]) theme.shape.rSm = cssVars["--r-sm"];
  if (cssVars["--r-md"]) theme.shape.rMd = cssVars["--r-md"];
  if (cssVars["--r-lg"]) theme.shape.rLg = cssVars["--r-lg"];
  if (cssVars["--r-xl"]) theme.shape.rXl = cssVars["--r-xl"];
  if (cssVars["--border-w"]) theme.shape.borderW = cssVars["--border-w"];
  if (cssVars["--card-pad"]) theme.spacing.cardPad = cssVars["--card-pad"];
  if (cssVars["--pane-pad-y"]) theme.spacing.panePadY = cssVars["--pane-pad-y"];
  if (cssVars["--pane-pad-x"]) theme.spacing.panePadX = cssVars["--pane-pad-x"];
  if (cssVars["--gutter"]) theme.spacing.gutter = cssVars["--gutter"];
  if (cssVars["--control-h"]) theme.spacing.controlH = cssVars["--control-h"];
  if (cssVars["--control-h-sm"]) theme.spacing.controlHSm = cssVars["--control-h-sm"];
  if (cssVars["--text-base"]) theme.typography.textBase = cssVars["--text-base"];
  if (cssVars["--text-sm"]) theme.typography.textSm = cssVars["--text-sm"];
  if (cssVars["--text-xs"]) theme.typography.textXs = cssVars["--text-xs"];

  const fmSpacing = (fm.spacing && typeof fm.spacing === "object" ? fm.spacing : {}) as Record<string, unknown>;
  if (typeof fmSpacing.md === "string") theme.spacing.gutter = fmSpacing.md;
  if (typeof fmSpacing.lg === "string") theme.spacing.cardPad = fmSpacing.lg;

  // Prose design rules (e.g. from TheFocus.AI brand tokens doc)
  if (/square corners|no border radius/i.test(text) && !cssVars["--r-md"]) {
    theme.shape.rSm = "0px";
    theme.shape.rMd = "0px";
    theme.shape.rLg = "0px";
    theme.shape.rXl = "0px";
  }
  if (/borders are 2px/i.test(text) && !cssVars["--border-w"]) {
    theme.shape.borderW = "2px";
  }
  if (/no drop shadows/i.test(text) && !cssVars["--shadow"]) {
    theme.shape.shadowSm = "none";
    theme.shape.shadow = "none";
    theme.shape.shadowMd = "none";
  }
  if (/always uppercase/i.test(text)) {
    theme.typography.labelTransform = "uppercase";
    theme.typography.labelTracking = "0.08em";
  }

  return theme;
}

/**
 * Compile a `ShellTheme` into standard `:root` CSS variable overrides.
 */
export function compileThemeCss(theme: ShellTheme, selector = ":root"): string {
  const c = theme.colors;
  const f = theme.fonts;
  const s = theme.shape;
  const sp = theme.spacing;
  const t = theme.typography;
  return `${selector} {
  color-scheme: ${theme.mode};
  --bg: ${c.bg};
  --bg-subtle: ${c.bgSubtle};
  --surface: ${c.surface};
  --border: ${c.border};
  --border-strong: ${c.borderStrong};
  --ink: ${c.ink};
  --ink-2: ${c.ink2};
  --ink-3: ${c.ink3};
  --ink-4: ${c.ink4};
  --ink-5: ${c.ink5};
  --action: ${c.action};
  --action-hover: ${c.actionHover};
  --on-action: ${c.onAction};
  --accent: ${c.accent};
  --live: ${c.live};
  --live-bg: ${c.liveBg};
  --live-border: ${c.liveBorder};
  --warn: ${c.warn};
  --warn-bg: ${c.warnBg};
  --warn-border: ${c.warnBorder};
  --info: ${c.info};
  --info-bg: ${c.infoBg};
  --info-border: ${c.infoBorder};
  --danger: ${c.danger};
  --danger-bg: ${c.dangerBg};
  --danger-border: ${c.dangerBorder};
  --font-sans: ${f.sans};
  --font-mono: ${f.mono};
  --font-display: ${f.display};
  --r-sm: ${s.rSm};
  --r-md: ${s.rMd};
  --r-lg: ${s.rLg};
  --r-xl: ${s.rXl};
  --border-w: ${s.borderW};
  --shadow-sm: ${s.shadowSm};
  --shadow: ${s.shadow};
  --shadow-md: ${s.shadowMd};
  --shadow-lg: ${s.shadowLg};
  --card-pad: ${sp.cardPad};
  --pane-pad-y: ${sp.panePadY};
  --pane-pad-x: ${sp.panePadX};
  --gutter: ${sp.gutter};
  --control-h: ${sp.controlH};
  --control-h-sm: ${sp.controlHSm};
  --rail-left: ${sp.railLeft};
  --frame-max: ${sp.frameMax};
  --text-xs: ${t.textXs};
  --text-sm: ${t.textSm};
  --text-base: ${t.textBase};
  --text-lg: ${t.textLg};
  --label-transform: ${t.labelTransform};
  --label-tracking: ${t.labelTracking};
}`;
}

/**
 * Serialize a `ShellTheme` into a portable `design.md` specification that
 * round-trips through `parseDesignMd()`.
 */
export function serializeDesignMd(theme: ShellTheme): string {
  return `---
id: ${theme.id}
name: ${theme.name}
mode: ${theme.mode}
description: ${theme.description ?? "Custom Shell theme"}
---

# ${theme.name}

| Token | Value |
|---|---|
| Background | \`${theme.colors.bg}\` |
| Surface | \`${theme.colors.surface}\` |
| Ink | \`${theme.colors.ink}\` |
| Action | \`${theme.colors.action}\` |
| Accent | \`${theme.colors.accent}\` |
| Radius | \`${theme.shape.rMd}\` |
| Border | \`${theme.shape.borderW}\` |
| Padding | \`${theme.spacing.cardPad}\` |

\`\`\`css
${compileThemeCss(theme, ":root")}
\`\`\`
`;
}

export function resolveTheme(themeOrId: ShellTheme | string): ShellTheme {
  if (typeof themeOrId === "string") {
    const preset = THEME_PRESETS[themeOrId];
    return cloneTheme(preset ?? THEME_PRESETS["habitats-light"]);
  }
  return cloneTheme(themeOrId);
}

/**
 * Apply a theme (preset id or `ShellTheme` object) and optional density to
 * the active DOM document via `<style id="umw-custom-theme">`.
 */
export function applyThemeToDocument(
  themeOrId: ShellTheme | string,
  density?: DensityId,
  doc: Document | undefined = globalThis.document,
): ShellTheme {
  const theme = resolveTheme(themeOrId);
  if (density && DENSITY_PRESETS[density]) {
    const d = DENSITY_PRESETS[density];
    theme.spacing = {
      ...theme.spacing,
      cardPad: d.cardPad ?? theme.spacing.cardPad,
      panePadY: d.panePadY ?? theme.spacing.panePadY,
      panePadX: d.panePadX ?? theme.spacing.panePadX,
      gutter: d.gutter ?? theme.spacing.gutter,
      controlH: d.controlH ?? theme.spacing.controlH,
      controlHSm: d.controlHSm ?? theme.spacing.controlHSm,
    };
    theme.typography = {
      ...theme.typography,
      textBase: d.textBase,
      textSm: d.textSm,
      textXs: d.textXs,
    };
  }

  if (doc?.documentElement) {
    doc.documentElement.dataset.theme = theme.id;
    doc.documentElement.dataset.themeMode = theme.mode;
    if (density) doc.documentElement.dataset.density = density;
    const head = doc.head ?? doc.documentElement;
    if (head && typeof doc.createElement === "function") {
      let styleEl = doc.getElementById?.("umw-custom-theme") as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = doc.createElement("style") as HTMLStyleElement;
        styleEl.id = "umw-custom-theme";
        head.append(styleEl);
      }
      styleEl.textContent = compileThemeCss(theme, ":root");
    }
  }
  return theme;
}
