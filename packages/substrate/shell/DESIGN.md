# Shell visual language & theming system

The Habitat Shell defaults to **Habitats design system v0.2** (`habitats-light`: `#fafafa` background, `#0a0a0a` ink/action, Geist + Geist Mono), and supports clean token overrides via presets or any **`design.md`** file (`parseDesignMd()` / `compileThemeCss()` in `src/theme.ts`).

## Presets & Density

- **Theme presets** (`data-theme` or `THEME_PRESETS`):
  - `habitats-light` — Clean monochrome light shell with Geist typography.
  - `thefocus-dark-amber` — TheFocus.AI Dark & Amber (`Ink #0E1014`, `Slate #1A1E26`, `Cream #F3F1EA`, `Amber #F2B33D`, `0px` square corners, `2px` borders, `Space Grotesk` / `Inter` / `JetBrains Mono`).
  - `thefocus-cream` — TheFocus.AI light paper variant (`#F3F1EA` background, `#0E1014` ink, accessible `#7A4F00` labels, `#F2B33D` primary actions).
  - `swiss-editorial` — Warm stone neutral with vermilion accent.
  - `mycel-forest` — Deep emerald night surface with mint accent.
- **Density profiles** (`data-density` or `DENSITY_PRESETS`): `compact`, `comfortable`, `spacious` (controlling `--card-pad`, `--pane-pad-y`, `--pane-pad-x`, `--gutter`, `--control-h`, `--control-h-sm`, and type scale).

## Slapping on a `design.md`

Pass `designMd: "/path/to/design.md"` (or inline Markdown) or `theme: "thefocus-dark-amber"` to `createShellHandler()`. `resolveShellRequest("/shell/theme.css", options)` appends compiled `:root` variables so both the full Workbench and `/shell/solo/<id>/` iframes share the identity, and `./theme.json` exposes the resolved tokens to `theme-switcher.js`.
