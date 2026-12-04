import { describe, expect, it } from "vitest";
import {
  THEME_PRESETS,
  DENSITY_PRESETS,
  parseDesignMd,
  compileThemeCss,
  serializeDesignMd,
  applyThemeToDocument,
} from "./theme.js";

const THEFOCUS_DECK_MD = `# TheFocus.AI: fonts and colors

Taken from the capabilities deck (dark and amber).

| Name | Hex | Used for |
|---|---|---|
| Ink | \`#0E1014\` | Default background. |
| Cream | \`#F3F1EA\` | Text on dark. |
| Amber | \`#F2B33D\` | The one accent. |
| Slate | \`#1A1E26\` | Second dark surface. |

- Square corners everywhere. No border radius.
- No drop shadows.
- Borders are 2px solid.
- **JetBrains Mono** is always uppercase in the deck, with wide tracking (0.08em to 0.12em).

\`\`\`css
:root {
  --ink: #0E1014;
  --cream: #F3F1EA;
  --amber: #F2B33D;
  --slate: #1A1E26;
  --text: #F3F1EA;
  --text-body: #B9BDC6;
  --text-muted: #8D929C;
  --border: #2F343E;
  --font-display: 'Space Grotesk', Arial, sans-serif;
  --font-body: 'Inter', Arial, sans-serif;
  --font-mono: 'JetBrains Mono', 'Courier New', monospace;
}
\`\`\`
`;

const YAML_DESIGN_MD = `---
version: alpha
name: Editorial Stone
colors:
  background: "#f5f5f4"
  foreground: "#1c1917"
  card: "#ffffff"
  primary: "#ea580c"
  primary-foreground: "#ffffff"
  muted: "#e7e5e4"
  muted-foreground: "#78716c"
  border: "#d6d3d1"
typography:
  body-md:
    fontFamily: "IBM Plex Sans, sans-serif"
  code-md:
    fontFamily: "JetBrains Mono, monospace"
rounded:
  sm: 2px
  md: 2px
  lg: 4px
spacing:
  md: 10px
  lg: 24px
---
`;

describe("substrate theme & design.md compiler", () => {
  it("parses TheFocus.AI Dark & Amber design.md tokens, shape rules, and fonts", () => {
    const theme = parseDesignMd(THEFOCUS_DECK_MD);
    expect(theme.mode).toBe("dark");
    expect(theme.colors.bg).toBe("#0E1014");
    expect(theme.colors.surface).toBe("#1A1E26");
    expect(theme.colors.ink).toBe("#F3F1EA");
    expect(theme.colors.ink2).toBe("#B9BDC6");
    expect(theme.colors.ink3).toBe("#8D929C");
    expect(theme.colors.action).toBe("#F2B33D");
    expect(theme.colors.onAction).toBe("#0E1014");
    expect(theme.colors.accent).toBe("#F2B33D");
    expect(theme.shape.rSm).toBe("0px");
    expect(theme.shape.rMd).toBe("0px");
    expect(theme.shape.borderW).toBe("2px");
    expect(theme.shape.shadow).toBe("none");
    expect(theme.typography.labelTransform).toBe("uppercase");
    expect(theme.fonts.sans).toContain("Inter");
    expect(theme.fonts.mono).toContain("JetBrains Mono");
    expect(theme.fonts.display).toContain("Space Grotesk");
  });

  it("parses YAML frontmatter design.md tokens", () => {
    const theme = parseDesignMd(YAML_DESIGN_MD);
    expect(theme.name).toBe("Editorial Stone");
    expect(theme.mode).toBe("light");
    expect(theme.colors.bg).toBe("#f5f5f4");
    expect(theme.colors.ink).toBe("#1c1917");
    expect(theme.colors.action).toBe("#ea580c");
    expect(theme.shape.rMd).toBe("2px");
    expect(theme.shape.rLg).toBe("4px");
    expect(theme.spacing.cardPad).toBe("24px");
    expect(theme.fonts.sans).toContain("IBM Plex Sans");
    expect(theme.fonts.mono).toContain("JetBrains Mono");
  });

  it("round-trips serializeDesignMd -> parseDesignMd cleanly and compiles CSS", () => {
    const custom = {
      ...THEME_PRESETS["thefocus-dark-amber"],
      id: "roundtrip-test",
      name: "Roundtrip Studio",
      spacing: { ...THEME_PRESETS["thefocus-dark-amber"].spacing, cardPad: "26px" },
    };
    const md = serializeDesignMd(custom);
    const reparsed = parseDesignMd(md);
    expect(reparsed.id).toBe("roundtrip-test");
    expect(reparsed.name).toBe("Roundtrip Studio");
    expect(reparsed.colors.bg).toBe("#0E1014");
    expect(reparsed.colors.action).toBe("#F2B33D");
    expect(reparsed.shape.rMd).toBe("0px");
    expect(reparsed.shape.borderW).toBe("2px");
    expect(reparsed.spacing.cardPad).toBe("26px");

    const css = compileThemeCss(reparsed);
    expect(css).toContain("--bg: #0E1014;");
    expect(css).toContain("--action: #F2B33D;");
    expect(css).toContain("--border-w: 2px;");
    expect(css).toContain("--card-pad: 26px;");
  });

  it("exposes 5 theme presets and 3 density presets and applies to a DOM document", () => {
    expect(Object.keys(THEME_PRESETS)).toEqual([
      "habitats-light",
      "thefocus-dark-amber",
      "thefocus-cream",
      "swiss-editorial",
      "mycel-forest",
    ]);
    expect(Object.keys(DENSITY_PRESETS)).toEqual(["compact", "comfortable", "spacious"]);

    const appended: Array<{ id: string; textContent: string }> = [];
    const fakeDoc = {
      documentElement: { dataset: {} as Record<string, string> },
      head: {
        append(el: { id: string; textContent: string }) {
          appended.push(el);
        },
      },
      getElementById: () => null,
      createElement: () => ({ id: "", textContent: "" }),
    } as unknown as Document;

    const applied = applyThemeToDocument("swiss-editorial", "compact", fakeDoc);
    expect(applied.spacing.cardPad).toBe("12px");
    expect(fakeDoc.documentElement.dataset.theme).toBe("swiss-editorial");
    expect(fakeDoc.documentElement.dataset.density).toBe("compact");
    expect(appended).toHaveLength(1);
    expect(appended[0].id).toBe("umw-custom-theme");
    expect(appended[0].textContent).toContain("--action: #1c1917;");
  });
});
