# TheFocus.AI / Umwelten: fonts and colors

Dark and Amber capability brand system — crisp 0px square corners, 2px structural borders, zero drop shadows, Space Grotesk headlines, Inter body, and uppercase JetBrains Mono telemetry labels. Supports paired Warm Cream mode (`thefocus-cream`) for daylight reading.

## Color Tokens

| Name | Hex | Used for |
|---|---|---|
| Ink | `#0E1014` | Primary canvas background (Dark & Amber) |
| Deep | `#141820` | Subtle header bar, table headers, recessed wells |
| Slate | `#1A1E26` | Elevated card, panel, and shell rail surface |
| Raised | `#202530` | Hover surface and active code/table rows |
| Border | `#2F343E` | Hairline structural grid dividers |
| Border Strong | `#434A57` | High-emphasis 2px frames and active controls |
| Cream | `#F3F1EA` | Primary text on Dark; Warm Cream page canvas |
| Body Ink | `#B9BDC6` | Secondary body copy on Dark |
| Muted Ink | `#8D929C` | Metadata, timestamps, secondary axis labels |
| Amber | `#F2B33D` | Primary action fill, focus ring, highlight accent |
| On-Amber | `#0E1014` | High-contrast ink on solid Amber fills |
| Amber Soft | `#292214` | Subtle Amber tint for active callouts & badges |
| Cream Surface | `#FAF8F3` | Raised paper card surface in Warm Cream mode |
| Cream Subtle | `#E9E5D8` | Recessed header / table surface in Warm Cream mode |
| Amber On Cream | `#9A6300` | WCAG AA Amber label/link accent on Warm Cream |

## Rules & Geometry

- **Square corners everywhere (`0px`).** No border radius on cards, buttons, inputs, tables, badges, or modal frames.
- **No drop shadows.** Elevation comes strictly from background lightness step (`#0E1014` → `#141820` → `#1A1E26` → `#202530`) and border weight (`1px` structural grid, `2px` interactive frames).
- **`JetBrains Mono`** is uppercase with wide tracking (`0.08em–0.14em`) for section numbers, eyebrows, status badges, telemetry readouts, and navigation items.
- **`Space Grotesk`** handles hero headlines, card headings, and metric numbers with tight tracking (`-0.025em`).
- **`Inter`** handles prose, explanations, and documentation copy.

```css
:root {
  --ink: #0E1014;
  --cream: #F3F1EA;
  --amber: #F2B33D;
  --slate: #1A1E26;
  --text: #F3F1EA;
  --text-body: #B9BDC6;
  --text-muted: #8D929C;
  --border: #2F343E;
  --text-on-light: #0E1014;
  --text-body-on-light: #4A4F58;
  --text-muted-on-light: #5C616B;
  --border-on-light: #C9C5B8;
  --amber-on-light: #9A6300;
  --font-display: 'Space Grotesk', 'Geist', Arial, sans-serif;
  --font-body: 'Inter', 'Geist', Arial, sans-serif;
  --font-mono: 'JetBrains Mono', 'Geist Mono', monospace;
}
```
