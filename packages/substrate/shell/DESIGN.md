# Shell Visual Language, `design.md` Theming & CSS Reference

The Umwelten Shell defaults to **Habitats design system v0.2** (`habitats-light`: `#fafafa` background, `#0a0a0a` ink/action, Geist + Geist Mono), and compiles any `design.md` file or preset into live `:root` CSS custom properties shared across both the full workbench and `/shell/solo/<id>/` iframes.

**See also:** [Architecture Guide (`GUIDE.md`)](./GUIDE.md) · [Component Cookbook (`COOKBOOK.md`)](./COOKBOOK.md) · [Serving Contract (`SERVING-CONTRACT.md`)](./SERVING-CONTRACT.md)

---

## 1. Built-In Presets & Density Profiles

### Theme Presets (`THEME_PRESETS` / `data-theme`)

| Preset ID | Mode | Look & Typography |
|---|---|---|
| `habitats-light` | Light | Monochrome `#fafafa` background, `#0a0a0a` ink/action, soft rounded corners (`6px`), Geist + Geist Mono |
| `thefocus-dark-amber` | Dark | **TheFocus.AI** Ink `#0E1014`, Slate `#1A1E26`, Cream `#F3F1EA`, Amber `#F2B33D`, `0px` square corners, `2px` borders, `Space Grotesk` / `Inter` / `JetBrains Mono` |
| `thefocus-cream` | Light | **TheFocus.AI** light paper (`#F3F1EA` background, `#0E1014` ink, accessible `#7A4F00` labels, `#F2B33D` primary actions, `0px` corners) |
| `swiss-editorial` | Light | Warm stone neutral (`#f5f5f4`), vermilion accent (`#ea580c`), crisp editorial spacing |
| `mycel-forest` | Dark | Deep emerald night (`#07100c`) surface with mint accent (`#c7f4aa`) |

### Density Profiles (`DENSITY_PRESETS` / `data-density`)

`compact`, `comfortable` (default), and `spacious` — scaling `--card-pad`, `--pane-pad-y`, `--pane-pad-x`, `--gutter`, `--control-h`, `--control-h-sm`, `--text-xs`, `--text-sm`, and `--text-base`.

---

## 2. How `design.md` Compiles (`parseDesignMd()` / `compileThemeCss()`)

`parseDesignMd(markdown, fallbackPreset?)` in [`src/theme.ts`](../src/theme.ts) accepts **three input styles** (or any mix of them), applies them onto the detected light/dark base preset, and compiles clean `:root` CSS via `compileThemeCss()`:

1. **YAML frontmatter** (`colors: { background, muted, card, border, input, foreground, muted-foreground, primary, primary-foreground, accent, destructive }`, `typography: { sans, mono, display }`, `rounded: { sm, md, lg, xl }`, `spacing: { md, lg }`, `mode: "light" | "dark"`).
2. **Markdown token tables** (`| Name | Hex | Used for |`) mapping `Ink` / `Cream` / `Amber` / `Slate` or `Background` / `App Background`.
3. **Fenced `:root { ... }` CSS blocks** overriding any standard CSS custom property (`--bg`, `--surface`, `--ink`, `--action`, `--accent`, `--font-*`, `--r-*`, `--border-w`, `--card-pad`, etc.).
4. **Prose shape cues**: `"Square corners"` / `"no border radius"` (`0px`), `"Borders are 2px"` (`2px`), `"No drop shadows"` (`none`), `"always uppercase"` (`uppercase` + `0.08em` tracking).

### Example `design.md`

```markdown
---
name: Obsidian Terminal
mode: dark
---
# Obsidian Terminal

- Square corners everywhere.
- No drop shadows.
- Borders are 2px solid.

\`\`\`css
:root {
  --bg: #111318;
  --bg-subtle: #161922;
  --surface: #1d212b;
  --border: #2f3545;
  --ink: #f8fafc;
  --action: #38bdf8;
  --on-action: #0b1120;
  --accent: #38bdf8;
  --card-pad: 22px;
}
\`\`\`
```

### Applying Server-Side & Live Client-Side

- **Server-side**: Pass `designMd: "/path/to/design.md"` (file path or inline Markdown) or `theme: "thefocus-dark-amber"` to `createShellHandler()` or `serveAgent({ shell: { ... } })`. `/shell/theme.css` appends the compiled `:root` block and `/shell/theme.json` exposes `{ custom, theme, presets, densities }`.
- **Client-side (`theme-switcher.js`)**: Browser edits apply live and persist in `localStorage` across page reloads until the user clicks **Reset** to restore the host `design.md`.

---

## 3. Complete CSS Token Reference

Always style custom panels with tokens instead of hard-coded hex colors so themes and `design.md` overrides work seamlessly:

| Category | CSS Custom Properties |
|---|---|
| **Surfaces & Borders** | `--bg`, `--bg-subtle`, `--surface`, `--border`, `--border-strong` (aliases: `--panel`, `--line`) |
| **Typography Ink** | `--ink` (primary), `--ink-2` (body), `--ink-3` (muted), `--ink-4` (placeholder), `--ink-5` (divider), alias `--muted` |
| **Action & Brand** | `--action`, `--action-hover`, `--on-action`, `--accent` |
| **Semantic Status** | `--live` / `--live-bg` / `--live-border`, `--warn` / `--warn-bg` / `--warn-border`, `--info` / `--info-bg` / `--info-border`, `--danger` / `--danger-bg` / `--danger-border` (alias `--error`) |
| **Fonts** | `--font-sans`, `--font-mono`, `--font-display` |
| **Shape & Elevation** | `--r-sm`, `--r-md`, `--r-lg`, `--r-xl`, `--border-w`, `--shadow-sm`, `--shadow`, `--shadow-md`, `--shadow-lg` |
| **Spacing & Type Scale** | `--card-pad`, `--pane-pad-y`, `--pane-pad-x`, `--gutter`, `--control-h`, `--control-h-sm`, `--text-xs`, `--text-sm`, `--text-base`, `--text-lg`, `--label-transform`, `--label-tracking` |

---

## 4. Built-In CSS Utility Classes ([`theme.css`](./theme.css))

Components can build clean UIs without writing custom stylesheets by combining built-in classes:

| Class | Purpose |
|---|---|
| `.shell-card` | Root panel surface with `--surface`, border, radius, and `--card-pad` (margins stripped automatically when adopted into workbench panes) |
| `.umw-panel-head` & `.umw-panel-actions` | Flex header row aligning `<h2>` on the left and `.btn` / `.tag` controls on the right |
| `.btn` + `.primary` / `.secondary` / `.ghost` / `.danger` + `.sm` | Standard action buttons matching theme action color, radii, and hover states |
| `.input` | Styled `<input>`, `<select>`, or `<textarea>` with focus ring and placeholder contrast |
| `.tag` + `.live` / `.warn` / `.info` / `.danger` / `.dark` | Monospace status pills (`.live-dot` adds a subtle green indicator dot) |
| `.note` | Muted secondary copy (`var(--ink-3)`, `var(--text-sm)`) |
| `.mono` | Monospace text (`var(--font-mono)`) |
| `.umw-kv-grid` (`<dl><dt><dd>`) & `.umw-kv-json` (`<pre>`) | Key-value summary grid and monospace JSON box matching `detail-inspector` |
| `.umw-empty-state` & `.umw-empty-title` | Dashed subtle empty panel card (`createEmptyState()`) |
| `.umw-error-banner` & `.umw-error-body` | Semantic `--danger` error banner with recovery button (`createErrorBanner()`) |
| `.umw-progress` & `.umw-progress-fill` | Horizontal track + `--action` fill bar for progress & probabilities |
| `.umw-pill-row` | Wrapping row of `.btn.sm.umw-theme-pill` filter/mode buttons |
| `.umw-toast-stack` & `.umw-toast` | Floating bottom-right notification stack driven by `shell:notify` (`command-palette`) |

For DOM helpers (`el`, `svgEl`, `createPanelHead`, `createEmptyState`, `createErrorBanner`) and cross-panel events (`SHELL_EVENTS`), import from `"../substrate/ui.js"`.

### Quick Markup Example

```html
<section class="shell-card" data-component="custom:status" data-zone="right" data-title="Status">
  <div class="umw-panel-head">
    <h2>Service Health</h2>
    <div class="umw-panel-actions">
      <span class="tag live"><span class="live-dot"></span> healthy</span>
      <button type="button" class="btn secondary sm">Refresh</button>
    </div>
  </div>
  <p class="note">All endpoints responsive.</p>
  <dl class="umw-kv-grid">
    <dt>Uptime</dt><dd class="mono">99.98%</dd>
    <dt>Mode</dt><dd class="mono">sandbox:bwrap</dd>
  </dl>
</section>
```
