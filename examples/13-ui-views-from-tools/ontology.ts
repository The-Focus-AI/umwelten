/**
 * The Acme FinOps ontology (the same "Overdue A/R" rule `examples/_client-env`
 * mounts as GLOSSARY.md), a small example QuickBooks dataset, and the queries
 * the agent can run against it.
 *
 * A query returns typed facts (subject, predicate, object) with where each came
 * from: `qbo` for data read from QuickBooks, `rule:overdue-ar` for facts the
 * ontology's rule derived. The display hints on each class are what the host
 * uses to pick a view; the model never chooses or writes the HTML.
 */

export type ViewKind = "table" | "grouped" | "graph" | "facts";

export interface ClassHints {
  label: string;
  /** Property that names an instance. */
  key: string;
  /** Property holding an amount of money, shown right-aligned as currency. */
  money?: string;
  /** Property holding a date. */
  date?: string;
  /** Relations to follow: predicate → target class. */
  relations?: Record<string, string>;
}

export const ONTOLOGY = {
  name: "Acme FinOps",
  asOf: "2026-11-29",
  classes: {
    Customer: { label: "Customer", key: "name" },
    Invoice: {
      label: "Invoice",
      key: "docNumber",
      money: "balance",
      date: "dueDate",
      relations: { billedTo: "Customer", postedTo: "GLAccount" },
    },
    GLAccount: { label: "GL account", key: "code" },
  } satisfies Record<string, ClassHints>,
  rules: {
    "overdue-ar": "Overdue A/R: invoices more than 30 days past due, excluding GL 6410 pass-throughs.",
  },
};

// ── Example data (as QuickBooks would return it) ────────────────────────────

const CUSTOMERS: Record<string, string> = { C1: "Northwind Traders", C2: "Blue Heron Cafe", C3: "Kestrel Logistics" };
const GL_ACCOUNTS: Record<string, string> = { "4000": "Sales", "6410": "Pass-through freight" };
const INVOICES = [
  { docNumber: "INV-1038", customer: "C2", total: 600, paid: 200, dueDate: "2026-09-30", gl: "4000" },
  { docNumber: "INV-1042", customer: "C1", total: 4800, paid: 0, dueDate: "2026-10-12", gl: "4000" },
  { docNumber: "INV-1047", customer: "C2", total: 1250, paid: 0, dueDate: "2026-10-25", gl: "4000" },
  { docNumber: "INV-1051", customer: "C3", total: 9300, paid: 0, dueDate: "2026-10-20", gl: "6410" },
  { docNumber: "INV-1055", customer: "C1", total: 2100, paid: 0, dueDate: "2026-11-10", gl: "4000" },
];

export interface InvoiceRow {
  docNumber: string;
  customer: string;
  balance: number;
  dueDate: string;
  daysPastDue: number;
  glAccount: string;
  overdue: boolean;
  /** Why the rule excluded it; absent when overdue. */
  excludedBecause?: string;
}

export interface Fact {
  subject: string;
  predicate: string;
  object: string;
  source: "qbo" | "rule:overdue-ar";
}

export interface QueryResult {
  query: string;
  /** One-line answer for the model's context. */
  summary: string;
  /** Instances of the result's main class, for host-rendered views. */
  invoices: InvoiceRow[];
  facts: Fact[];
  /** What the result is about, which decides the default view. */
  shape: { mainClass: "Invoice"; groupBy?: "billedTo"; focus?: string };
}

const money = (n: number): string => `$${n.toLocaleString("en-US")}`;

function daysBetween(fromIso: string, toIso: string): number {
  return Math.round((Date.parse(`${toIso}T00:00:00Z`) - Date.parse(`${fromIso}T00:00:00Z`)) / 86_400_000);
}

/** Apply the Overdue A/R rule to every open invoice. */
export function classifyInvoices(): InvoiceRow[] {
  return INVOICES.map((inv) => {
    const daysPastDue = daysBetween(inv.dueDate, ONTOLOGY.asOf);
    const glAccount = `GL ${inv.gl} ${GL_ACCOUNTS[inv.gl]}`;
    const excludedBecause =
      inv.gl === "6410" ? "posted to GL 6410 pass-through" : daysPastDue <= 30 ? `${daysPastDue} days past due, not over 30` : undefined;
    return {
      docNumber: inv.docNumber,
      customer: CUSTOMERS[inv.customer],
      balance: inv.total - inv.paid,
      dueDate: inv.dueDate,
      daysPastDue,
      glAccount,
      overdue: excludedBecause === undefined,
      ...(excludedBecause ? { excludedBecause } : {}),
    };
  });
}

function factsFor(rows: InvoiceRow[]): Fact[] {
  return rows.flatMap((r) => [
    { subject: r.docNumber, predicate: "billedTo", object: r.customer, source: "qbo" as const },
    { subject: r.docNumber, predicate: "balance", object: money(r.balance), source: "qbo" as const },
    { subject: r.docNumber, predicate: "dueDate", object: r.dueDate, source: "qbo" as const },
    { subject: r.docNumber, predicate: "postedTo", object: r.glAccount, source: "qbo" as const },
    {
      subject: r.docNumber,
      predicate: "isOverdueAR",
      object: r.overdue ? "true" : `false (${r.excludedBecause})`,
      source: "rule:overdue-ar" as const,
    },
  ]);
}

export type QueryName = "overdue-ar" | "by-customer" | "why";
export const QUERY_NAMES: QueryName[] = ["overdue-ar", "by-customer", "why"];

export function runQuery(query: QueryName, invoice?: string): QueryResult {
  const rows = classifyInvoices();
  const overdue = rows.filter((r) => r.overdue);
  const total = overdue.reduce((n, r) => n + r.balance, 0);
  if (query === "overdue-ar") {
    return {
      query,
      summary: `${overdue.length} invoices are Overdue A/R, ${money(total)} open: ${overdue.map((r) => r.docNumber).join(", ")}. ${rows.length - overdue.length} open invoices were excluded by the rule.`,
      invoices: rows,
      facts: factsFor(rows),
      shape: { mainClass: "Invoice" },
    };
  }
  if (query === "by-customer") {
    const owed = new Map<string, number>();
    for (const r of overdue) owed.set(r.customer, (owed.get(r.customer) ?? 0) + r.balance);
    const parts = [...owed].sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${money(n)}`);
    return {
      query,
      summary: `Overdue A/R by customer: ${parts.join(", ")}. ${new Set(rows.map((r) => r.customer)).size - owed.size} customer has open invoices but none overdue.`,
      invoices: rows,
      facts: factsFor(rows),
      shape: { mainClass: "Invoice", groupBy: "billedTo" },
    };
  }
  const target = rows.find((r) => r.docNumber.toLowerCase() === (invoice ?? "").trim().toLowerCase());
  if (!target) throw new Error(`No invoice ${invoice ?? "(none given)"}; known: ${rows.map((r) => r.docNumber).join(", ")}`);
  return {
    query,
    summary: target.overdue
      ? `${target.docNumber} is Overdue A/R: ${money(target.balance)} open, ${target.daysPastDue} days past due, posted to ${target.glAccount}.`
      : `${target.docNumber} is not Overdue A/R: ${target.excludedBecause} (${money(target.balance)} open, billed to ${target.customer}).`,
    invoices: [target],
    facts: factsFor([target]),
    shape: { mainClass: "Invoice", focus: target.docNumber },
  };
}

/**
 * Pick the default view from the result's shape and the ontology's hints:
 * one entity's derived fact → the graph that shows why; a grouping relation →
 * grouped; a class with a key and a money property → a table; otherwise facts.
 */
export function chooseView(result: QueryResult): ViewKind {
  const hints: ClassHints = ONTOLOGY.classes[result.shape.mainClass];
  if (result.shape.focus) return "graph";
  if (result.shape.groupBy && hints.relations?.[result.shape.groupBy]) return "grouped";
  if (hints.key && hints.money) return "table";
  return "facts";
}
