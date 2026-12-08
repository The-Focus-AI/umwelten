import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderMarkdown } from "./markdown.js";

class MockElement {
  readonly tagName: string;
  className = "";
  style: Record<string, string> = {};
  attrs: Record<string, string> = {};
  childNodes: Array<MockElement | string> = [];
  href = "";
  target = "";
  rel = "";
  private _text = "";

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  append(...items: Array<MockElement | string>) {
    for (const item of items) {
      if (item !== undefined && item !== null && item !== "") {
        this.childNodes.push(item);
      }
    }
  }

  setAttribute(name: string, val: string) {
    this.attrs[name] = String(val);
  }

  get children(): MockElement[] {
    return this.childNodes.filter((n): n is MockElement => n instanceof MockElement);
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get lastElementChild(): MockElement | null {
    const ch = this.children;
    return ch.length ? ch[ch.length - 1] : null;
  }

  get textContent(): string {
    if (this._text && this.childNodes.length === 0) return this._text;
    return this.childNodes
      .map((n) => (typeof n === "string" ? n : n.textContent))
      .join("");
  }

  set textContent(v: string) {
    this._text = String(v);
    this.childNodes = [];
  }

  querySelectorAll(tag: string): MockElement[] {
    const target = tag.toUpperCase();
    const out: MockElement[] = [];
    for (const c of this.children) {
      if (c.tagName === target) out.push(c);
      out.push(...c.querySelectorAll(tag));
    }
    return out;
  }

  querySelector(tag: string): MockElement | null {
    return this.querySelectorAll(tag)[0] ?? null;
  }
}

describe("renderMarkdown tables", () => {
  const origDocument = (globalThis as { document?: unknown }).document;

  beforeEach(() => {
    (globalThis as { document: unknown }).document = {
      createElement(tag: string) {
        return new MockElement(tag);
      },
    };
  });

  afterEach(() => {
    if (origDocument === undefined) {
      delete (globalThis as { document?: unknown }).document;
    } else {
      (globalThis as { document?: unknown }).document = origDocument;
    }
  });

  it("renders standard GFM pipe tables with column alignments and inline formatting", () => {
    const md = [
      "| Model | Status | Cost | Notes |",
      "| :--- | :---: | ---: | --- |",
      "| **Hydrogen 4** | `decided \\| active` | $0.02 | See [Spec](https://example.com/spec) & <script>alert(1)</script> |",
      "| Gemini 2.5 | pending \\| open | $0.00 |",
    ].join("\n");

    const root = renderMarkdown(md) as unknown as MockElement;
    const wrap = root.querySelector("div");
    expect(wrap?.className).toBe("umw-md-table-wrap");

    const ths = root.querySelectorAll("th");
    expect(ths.map((t) => t.textContent)).toEqual(["Model", "Status", "Cost", "Notes"]);
    expect(ths.map((t) => t.style.textAlign)).toEqual(["left", "center", "right", "left"]);

    const rows = root.querySelectorAll("tbody")[0]?.children ?? [];
    expect(rows).toHaveLength(2);

    const row1Cells = rows[0]!.children;
    expect(row1Cells[0]!.querySelector("strong")?.textContent).toBe("Hydrogen 4");
    expect(row1Cells[1]!.querySelector("code")?.textContent).toBe("decided | active");
    expect(row1Cells[2]!.style.textAlign).toBe("right");
    expect(row1Cells[3]!.querySelector("a")?.href).toBe("https://example.com/spec");
    expect(root.querySelectorAll("script")).toHaveLength(0);
    expect(row1Cells[3]!.textContent).toContain("<script>alert(1)</script>");

    // Missing trailing cell in row 2 is padded to header count and last row has no bottom border
    const row2Cells = rows[1]!.children;
    expect(row2Cells).toHaveLength(4);
    expect(row2Cells[3]!.textContent).toBe("");
    expect(row2Cells[0]!.style.borderBottom).toBe("");
    expect(row1Cells[0]!.style.borderBottom).toBe("1px solid var(--border)");
  });

  it("handles pipes inside inline code without splitting cells and breaks out of paragraphs cleanly", () => {
    const md = [
      "Summary right above:",
      "| Kind | Values |",
      "| --- | --- |",
      "| Type | `decided | accepted_risk | open` |",
    ].join("\n");

    const root = renderMarkdown(md) as unknown as MockElement;
    expect(root.children.map((c) => c.tagName)).toEqual(["P", "DIV"]);
    expect(root.children[0]!.textContent).toBe("Summary right above:");

    const td = root.querySelectorAll("td")[1]!;
    expect(td.querySelector("code")?.textContent).toBe("decided | accepted_risk | open");
  });

  it("keeps malformed or mismatched column count delimiter rows as plain paragraph text", () => {
    const md = [
      "| A | B | C |",
      "| --- | --- |",
      "| 1 | 2 | 3 |",
    ].join("\n");

    const root = renderMarkdown(md) as unknown as MockElement;
    expect(root.querySelectorAll("table")).toHaveLength(0);
    expect(root.children[0]!.tagName).toBe("P");
  });

  it("renders blockquotes and horizontal rules cleanly without executing HTML", () => {
    const md = [
      "> **Callout:** Safe Markdown rendering (`umw-md`).",
      ">",
      "> Still inside the quote.",
      "",
      "---",
      "",
      "Paragraph after rule <img src=x onerror=alert(1)>",
    ].join("\n");

    const root = renderMarkdown(md) as unknown as MockElement;
    expect(root.className).toBe("umw-md");
    expect(root.children.map((c) => c.tagName)).toEqual(["BLOCKQUOTE", "HR", "P"]);
    const bq = root.children[0]!;
    expect(bq.querySelector("strong")?.textContent).toBe("Callout:");
    expect(bq.querySelector("code")?.textContent).toBe("umw-md");
    expect(root.querySelectorAll("img")).toHaveLength(0);
  });
});
