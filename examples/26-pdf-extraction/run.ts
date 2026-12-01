#!/usr/bin/env node
/**
 * Lab 26: PDF extraction, models through Mycel and web extractors through the egress proxy.
 *
 * Sends the same three PDFs (a text invoice, a scanned receipt, a two-page
 * report) to every extractor and scores each by fact recall against
 * `cases.ts`. Models get the PDF bytes as an OpenAI `file` content part on
 * Mycel's `/v1/chat/completions`. Firecrawl, Exa and Parallel get the PDF's
 * public URL at their real API hosts with no key; the Lab 05 egress proxy,
 * reached through `HTTPS_PROXY`, injects the keys. This process holds no
 * vendor key (D-28) and refuses to start with one in its environment.
 *
 *   pnpm exec tsx examples/26-pdf-extraction/run.ts --smoke   # offline: fake Mycel and fake vendors, 5 checks
 *   pnpm exec tsx examples/26-pdf-extraction/run.ts --live    # Gemini 4 Hydrogen and Haiku 5.5 through Mycel
 *   pnpm exec tsx examples/26-pdf-extraction/run.ts --live --models deepseek/deepseek-v4.1-flash --pdf-engine mistral-ocr
 *   HTTPS_PROXY=… NODE_USE_ENV_PROXY=1 NODE_EXTRA_CA_CERTS=… \
 *     pnpm exec tsx examples/26-pdf-extraction/run.ts --live  # plus Firecrawl, Exa and Parallel through the proxy
 *
 * The smoke prints one PASS/FAIL line per check and exits 1 on any failure.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { FIXTURES, scoreText, type Fixture } from "./cases.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = join(HERE, "fixtures");
const DEFAULT_MODELS = ["google/gemini-4-hydrogen", "anthropic/claude-haiku-5.5"];
const DEFAULT_PDF_BASE = "https://raw.githubusercontent.com/The-Focus-AI/umwelten/main/examples/26-pdf-extraction/fixtures";
const PROMPT =
  "Convert this PDF to Markdown. Keep every number, date, table row and footnote exactly as printed. Output only the Markdown.";

/** Vendor key variables this process must not hold (D-28). */
const VENDOR_KEY_VARS = [
  "EXA_API_KEY",
  "FIRECRAWL_API_KEY",
  "PARALLEL_API_KEY",
  "PERPLEXITY_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "GEMINI_API_KEY",
  "OPENROUTER_API_KEY",
];

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    smoke: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
    models: { type: "string" },
    "pdf-base-url": { type: "string", default: DEFAULT_PDF_BASE },
    "pdf-engine": { type: "string", default: "native" },
    out: { type: "string", default: "output/pdf-extraction" },
  },
});

// ── Extractors ──────────────────────────────────────────────────────────

interface Extractor {
  name: string;
  route: "mycel" | "proxy";
  extract(fixture: Fixture): Promise<string>;
}

interface MycelOptions {
  baseUrl: string;
  apiKey: string;
  endUser: string;
}

/**
 * A model reading the PDF through Mycel. Mycel's upstream parses PDFs for the
 * model unless told otherwise: without a pinned engine, a text-only model
 * "reads" a scanned PDF through the upstream's OCR. `engine` pins OpenRouter's
 * file-parser plugin, which Mycel passes through: `native` sends the PDF to
 * the model itself, `pdf-text` and `mistral-ocr` parse it first, `auto` leaves
 * the choice to the upstream.
 */
function mycelExtractor(model: string, mycel: MycelOptions, engine: string): Extractor {
  return {
    name: engine === "native" ? model : `${model} [${engine}]`,
    route: "mycel",
    async extract(fixture) {
      const pdf = await readFile(join(FIXTURE_DIR, `${fixture.id}.pdf`));
      const res = await fetch(`${mycel.baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${mycel.apiKey}`, "x-mycel-end-user": mycel.endUser, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          max_tokens: 4000,
          ...(engine === "auto" ? {} : { plugins: [{ id: "file-parser", pdf: { engine } }] }),
          messages: [
            {
              role: "user",
              content: [
                { type: "file", file: { filename: `${fixture.id}.pdf`, file_data: `data:application/pdf;base64,${pdf.toString("base64")}` } },
                { type: "text", text: PROMPT },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`Mycel ${res.status}: ${text.slice(0, 300)}`);
      const body = JSON.parse(text) as { choices?: Array<{ message?: { content?: string | null } }> };
      return body.choices?.[0]?.message?.content ?? "";
    },
  };
}

type VendorName = "firecrawl" | "exa" | "parallel";

const VENDORS: Record<VendorName, { host: string; path: string; body(url: string): unknown; text(body: unknown): string }> = {
  firecrawl: {
    host: "api.firecrawl.dev",
    path: "/v2/scrape",
    body: (url) => ({ url, formats: ["markdown"] }),
    text: (b) => (b as { data?: { markdown?: string } }).data?.markdown ?? "",
  },
  exa: {
    host: "api.exa.ai",
    path: "/contents",
    body: (url) => ({ urls: [url], text: true }),
    text: (b) => (b as { results?: Array<{ text?: string }> }).results?.[0]?.text ?? "",
  },
  parallel: {
    host: "api.parallel.ai",
    path: "/v1/extract",
    body: (url) => ({ urls: [url], advanced_settings: { full_content: true } }),
    text: (b) => {
      const page = (b as { results?: Array<{ full_content?: string; excerpts?: string[] }> }).results?.[0];
      return page?.full_content ?? (page?.excerpts ?? []).join("\n\n");
    },
  },
};

/**
 * A web extractor called at its real host with no credentials. `origin`
 * overrides `https://<host>` (the smoke points it at a loopback fake); live,
 * fetch goes through HTTPS_PROXY and the proxy adds the key.
 */
function vendorExtractor(name: VendorName, pdfBaseUrl: string, origin?: string): Extractor {
  const v = VENDORS[name];
  return {
    name,
    route: "proxy",
    async extract(fixture) {
      const res = await fetch(`${origin ?? `https://${v.host}`}${v.path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(v.body(`${pdfBaseUrl}/${fixture.id}.pdf`)),
        signal: AbortSignal.timeout(180_000),
      });
      const text = await res.text();
      if (!res.ok) throw new Error(`${name} ${res.status}: ${text.slice(0, 300)}`);
      return v.text(JSON.parse(text) as unknown);
    },
  };
}

function vendorKeysInEnv(env: NodeJS.ProcessEnv): string[] {
  return VENDOR_KEY_VARS.filter((k) => Boolean(env[k]));
}

// ── Scoring ─────────────────────────────────────────────────────────────

interface Cell {
  fixture: string;
  recall: number;
  missed: string[];
  ms: number;
  chars: number;
  error?: string;
}

interface Row {
  extractor: string;
  route: Extractor["route"];
  meanRecall: number;
  cells: Cell[];
}

async function run(extractors: Extractor[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const ex of extractors) {
    const cells: Cell[] = [];
    for (const fixture of FIXTURES) {
      const t0 = Date.now();
      try {
        const text = await ex.extract(fixture);
        const { found, missed } = scoreText(fixture, text);
        cells.push({ fixture: fixture.id, recall: found.length / fixture.facts.length, missed, ms: Date.now() - t0, chars: text.length });
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        cells.push({ fixture: fixture.id, recall: 0, missed: fixture.facts.map((f) => f.label), ms: Date.now() - t0, chars: 0, error });
      }
    }
    rows.push({ extractor: ex.name, route: ex.route, meanRecall: cells.reduce((s, c) => s + c.recall, 0) / cells.length, cells });
  }
  return rows.sort((a, b) => b.meanRecall - a.meanRecall || a.extractor.localeCompare(b.extractor));
}

function printTable(rows: Row[]): void {
  const pct = (n: number) => `${Math.round(n * 100)}%`.padStart(5);
  console.log(`\n  ${"extractor".padEnd(30)} ${"route".padEnd(6)} ${FIXTURES.map((f) => f.id.padStart(8)).join(" ")}   mean`);
  for (const r of rows) {
    console.log(`  ${r.extractor.padEnd(30)} ${r.route.padEnd(6)} ${r.cells.map((c) => pct(c.recall).padStart(8)).join(" ")}  ${pct(r.meanRecall)}`);
    for (const c of r.cells) {
      if (c.error) console.log(`      ${c.fixture}: error ${c.error.slice(0, 160)}`);
      else if (c.chars === 0) console.log(`      ${c.fixture}: returned no text`);
      else if (c.missed.length) console.log(`      ${c.fixture}: missed ${c.missed.join(", ")} (${(c.ms / 1000).toFixed(1)}s)`);
    }
  }
}

// ── Smoke: fake Mycel and fake vendors on loopback ──────────────────────

/** The fixture's source text, from its HTML, as a perfect extractor would return it. */
async function sourceText(id: string): Promise<string> {
  const html = await readFile(join(FIXTURE_DIR, `${id}.html`), "utf8");
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

interface Seen {
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

async function startFake(handle: (seen: Seen) => Promise<[number, unknown]>): Promise<{ url: string; seen: Seen[]; close(): Promise<void> }> {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const s: Seen = { path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(s);
      const [status, body] = await handle(s);
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    seen,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

interface ChatBody {
  model: string;
  plugins?: Array<{ id: string; pdf?: { engine?: string } }>;
  messages: Array<{ content: Array<{ type: string; text?: string; file?: { filename: string; file_data: string } }> }>;
}

async function smoke(): Promise<boolean> {
  const results: Array<{ name: string; ok: boolean; detail: string }> = [];
  const check = (name: string, ok: boolean, detail: string): void => void results.push({ name, ok, detail });
  const PDF_BASE = "https://fixtures.example/lab26";

  // Hand-written transcription of the invoice: different formatting, VAT line left out. Expected 5 of 6 facts.
  const invoice = FIXTURES.find((f) => f.id === "invoice");
  if (!invoice) throw new Error("invoice fixture missing");
  const transcript = [
    "# Northwind Tooling GmbH",
    "**Invoice:** NW-2026-0417 — issued 2026-11-14, due December 14, 2026",
    "| Item | Qty | Unit | Total |",
    "|---|---|---|---|",
    "| Torque wrench TW-90 | 3 | € 412.50 | € 1,237.50 |",
    "**Total due: €1686.83**",
  ].join("\n");
  const hand = scoreText(invoice, transcript);
  const swapped = scoreText(invoice, transcript.replace("| 3 | € 412.50", "| 412.50 | 3"));
  check("recall-matches-hand-count",
    hand.found.length === 5 && hand.missed.join() === "VAT line" && swapped.missed.join() === "wrench row,VAT line",
    `transcript finds ${hand.found.length}/6, misses [${hand.missed.join(", ")}]; with two cells swapped, misses [${swapped.missed.join(", ")}]`);

  const fixturesById = new Map<string, Buffer>();
  for (const f of FIXTURES) fixturesById.set(f.id, await readFile(join(FIXTURE_DIR, `${f.id}.pdf`)));

  const mycel = await startFake(async (s) => {
    if (!s.headers.authorization?.startsWith("Bearer ") || !s.headers["x-mycel-end-user"]) return [401, { error: "unauthorized" }];
    const body = JSON.parse(s.body) as ChatBody;
    const file = body.messages[0]?.content.find((p) => p.type === "file")?.file;
    const id = file?.filename.replace(/\.pdf$/, "") ?? "";
    if (!file || !fixturesById.has(id)) return [400, { error: "no PDF file part" }];
    let text = await sourceText(id);
    if (body.model === "fake/no-footnote") text = text.replace(/Retention excludes[^.]*\./, "");
    return [200, { choices: [{ message: { content: text } }] }];
  });
  const vendors = await startFake(async (s) => {
    const url = (JSON.parse(s.body) as { url?: string; urls?: string[] }).url ?? (JSON.parse(s.body) as { urls?: string[] }).urls?.[0] ?? "";
    const id = url.slice(PDF_BASE.length + 1).replace(/\.pdf$/, "");
    if (s.path === "/v2/scrape") return [200, { success: true, data: { markdown: await sourceText(id) } }];
    if (s.path === "/contents") return [200, { results: [{ url, text: "" }] }];
    return [500, { error: "upstream fetch failed" }];
  });
  try {
    const mycelOpts = { baseUrl: mycel.url, apiKey: "lab26-fake-key", endUser: "lab-26" };
    const rows = await run([
      mycelExtractor("fake/full", mycelOpts, "native"),
      mycelExtractor("fake/no-footnote", mycelOpts, "native"),
      ...(["firecrawl", "exa", "parallel"] as const).map((v) => vendorExtractor(v, PDF_BASE, vendors.url)),
    ]);
    printTable(rows);

    const pdfParts = mycel.seen.map((s) => {
      const body = JSON.parse(s.body) as ChatBody;
      const part = body.messages[0]?.content.find((p) => p.type === "file")?.file;
      const id = part?.filename.replace(/\.pdf$/, "") ?? "";
      const bytes = Buffer.from(part?.file_data.replace(/^data:application\/pdf;base64,/, "") ?? "", "base64");
      return fixturesById.get(id)?.equals(bytes) === true && s.headers["x-mycel-end-user"] === "lab-26" &&
        body.plugins?.[0]?.pdf?.engine === "native";
    });
    check("pdf-reaches-mycel", pdfParts.length === 6 && pdfParts.every(Boolean),
      `${pdfParts.filter(Boolean).length}/6 Mycel requests carried the fixture's exact bytes as a file part, an end user and engine "native"`);

    const keyed = vendors.seen.filter((s) => s.headers.authorization !== undefined || s.headers["x-api-key"] !== undefined);
    const urls = vendors.seen.map((s) => JSON.stringify(JSON.parse(s.body)).match(/https:\/\/fixtures\.example\/lab26\/\w+\.pdf/)?.[0]);
    check("no-vendor-key-sent", vendors.seen.length === 9 && keyed.length === 0 && urls.every(Boolean),
      `${vendors.seen.length} vendor requests, ${keyed.length} with an authorization or x-api-key header; each names a fixture URL`);

    // Hand-computed: full text and Firecrawl find everything; no-footnote misses 1 of the report's 7 → (1 + 1 + 6/7) / 3.
    const order = rows.map((r) => r.extractor).join(",");
    const noFootnote = rows.find((r) => r.extractor === "fake/no-footnote");
    const parallel = rows.find((r) => r.extractor === "parallel");
    check("ranks-by-recall",
      order === "fake/full,firecrawl,fake/no-footnote,exa,parallel" &&
        Math.abs((noFootnote?.meanRecall ?? 0) - (2 + 6 / 7) / 3) < 1e-9 &&
        parallel?.cells.every((c) => c.error?.includes("500")) === true,
      `order ${order}; no-footnote mean ${noFootnote?.meanRecall.toFixed(4)} (expected ${((2 + 6 / 7) / 3).toFixed(4)}); parallel errors kept per cell`);

    const refused = vendorKeysInEnv({ PATH: "/bin", EXA_API_KEY: "x", MYCEL_API_KEY: "y" });
    check("refuses-vendor-keys", refused.join() === "EXA_API_KEY",
      `an env with EXA_API_KEY and MYCEL_API_KEY is refused for [${refused.join(", ")}]`);
  } finally {
    await mycel.close();
    await vendors.close();
  }

  console.log("");
  for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  const passed = results.filter((c) => c.ok).length;
  console.log(`\n  ${passed}/${results.length} passed`);
  return passed === results.length;
}

// ── Live ────────────────────────────────────────────────────────────────

async function live(): Promise<void> {
  const keys = vendorKeysInEnv(process.env);
  if (keys.length) throw new Error(`Refusing to run with vendor keys in the environment (${keys.join(", ")}); models go through Mycel and web tools through the egress proxy (D-28)`);
  const apiKey = process.env.MYCEL_API_KEY;
  if (!apiKey) throw new Error("--live needs MYCEL_API_KEY (models go through Mycel only, D-28)");
  const mycel = {
    baseUrl: (process.env.MYCEL_URL ?? "https://mycel.thefocus.ai").replace(/\/+$/, ""),
    apiKey,
    endUser: process.env.MYCEL_END_USER ?? "lab-26",
  };
  const models = values.models ? values.models.split(",").map((m) => m.trim()).filter(Boolean) : DEFAULT_MODELS;
  const extractors = models.map((m) => mycelExtractor(m, mycel, values["pdf-engine"]));
  const proxied = Boolean(process.env.HTTPS_PROXY && process.env.NODE_USE_ENV_PROXY === "1");
  if (proxied) extractors.push(...(["firecrawl", "exa", "parallel"] as const).map((v) => vendorExtractor(v, values["pdf-base-url"])));
  console.log(`${extractors.length} extractor(s) × ${FIXTURES.length} PDFs; models via ${mycel.baseUrl}, PDF engine ${values["pdf-engine"]}`);
  if (!proxied) console.log("Web extractors skipped: set HTTPS_PROXY and NODE_USE_ENV_PROXY=1 to the Lab 05 egress proxy to include them.");
  else console.log(`Web extractors via ${new URL(process.env.HTTPS_PROXY ?? "").host}, PDFs from ${values["pdf-base-url"]}`);
  const rows = await run(extractors);
  printTable(rows);
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "results.json"), JSON.stringify({ mycel: mycel.baseUrl, rows }, null, 2));
  console.log(`\nWrote ${join(values.out, "results.json")}`);
}

if (values.live) {
  await live();
} else {
  process.exitCode = (await smoke()) ? 0 : 1;
}
