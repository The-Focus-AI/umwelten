/**
 * Lab 26 answer key: facts each PDF fixture states, with the spellings we accept.
 *
 * Matching drops case, whitespace, commas, currency signs and Markdown
 * punctuation (`* _ | : # \``) from both sides, so "| Valley | $1.41M | 4 |" and
 * "Valley 1.41M 4" both match the row fact "Valley 1.41M 4". A row fact only
 * matches when its cells come out in order, which a dropped or reordered table
 * cell breaks.
 */

export interface Fact {
  label: string;
  accept: string[];
}

export interface Fixture {
  id: string;
  /** What makes this PDF hard. */
  kind: string;
  facts: Fact[];
}

export const FIXTURES: Fixture[] = [
  {
    id: "invoice",
    kind: "text PDF with a line-item table",
    facts: [
      { label: "invoice number", accept: ["NW-2026-0417"] },
      { label: "issue date", accept: ["14 November 2026", "November 14 2026", "2026-11-14"] },
      { label: "wrench row", accept: ["Torque wrench TW-90 3 412.50 1,237.50"] },
      { label: "VAT line", accept: ["VAT 19% 269.33", "VAT (19%) 269.33"] },
      { label: "total due", accept: ["1,686.83"] },
      { label: "due date", accept: ["14 December 2026", "December 14 2026", "2026-12-14"] },
    ],
  },
  {
    id: "receipt",
    kind: "scanned receipt: an image with no text layer, slightly rotated and noisy",
    facts: [
      { label: "receipt number", accept: ["55-31207"] },
      { label: "date", accept: ["2026-10-03"] },
      { label: "screws row", accept: ["Deck screws 5lb 2 x 38.99 77.98", "Deck screws 5lb 2 38.99 77.98"] },
      { label: "sales tax", accept: ["Sales tax 5.5% 7.79"] },
      { label: "total", accept: ["TOTAL 149.51"] },
      { label: "card", accept: ["4471"] },
    ],
  },
  {
    id: "report",
    kind: "two-page report: a table on page 2 and a footnote",
    facts: [
      { label: "members", accept: ["2,846"] },
      { label: "retention", accept: ["93.4%"] },
      { label: "revenue", accept: ["4.12 million", "4.12M"] },
      { label: "Valley row", accept: ["Valley 1.41M 4"] },
      { label: "dividend", accept: ["0.38 per share"] },
      { label: "footnote", accept: ["41 accounts"] },
      { label: "payable date", accept: ["15 January 2027", "January 15 2027", "2027-01-15"] },
    ],
  },
];

export function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\s,*_|:#`€$]/g, "");
}

/** The facts of `fixture` that `text` states, and the ones it misses. */
export function scoreText(fixture: Fixture, text: string): { found: string[]; missed: string[] } {
  const hay = normalize(text);
  const found: string[] = [];
  const missed: string[] = [];
  for (const fact of fixture.facts) {
    (fact.accept.some((a) => hay.includes(normalize(a))) ? found : missed).push(fact.label);
  }
  return { found, missed };
}
