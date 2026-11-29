/**
 * Lab 02: a pi agent that gets its model from Mycel and keeps its prompt cached.
 *
 *   pnpm exec tsx examples/lab-02-mycel-traces/run.ts            # offline walkthrough (mock Mycel)
 *   pnpm exec tsx examples/lab-02-mycel-traces/run.ts --smoke    # offline, asserts every step, exits 0/1
 *   pnpm exec tsx examples/lab-02-mycel-traces/run.ts --live     # hosted Mycel ($MYCEL_URL, $MYCEL_API_KEY)
 *   ... --live --smoke                                           # same assertions against hosted Mycel
 *   ... --model mycel:<id>                                       # skip automatic selection
 *
 * The run has four visible steps:
 *  1. CATALOG: read `GET /v1/models` and show price, capabilities, and the verdict for each model.
 *  2. SELECT:  pick the cheapest model with chat + streaming + tool-calling for this task's token profile.
 *  3. AGENT:   a 3-turn conversation through `runPiTurn` with a long, stable system prompt and a
 *              `lookup_section` tool. Each upstream request prints its tokens: fresh input,
 *              cache reads, cache writes, output, and the `cache_control` breakpoints pi sent.
 *  4. CACHE:   for every eligible model, two identical requests with pi's Mycel compat
 *              (`cacheControlFormat: "anthropic"`) and two without it, to show which upstreams
 *              cache and that the breakpoints are what makes them cache.
 *
 * Tools slot: `agentTools()` returns plain `@umwelten/pi` ExecutableTools. Lab 03's
 * `createWebTools()` returns the same shape (`web_search`, `web_fetch`); those tools call the
 * real API URLs and get their keys injected by Lab 03's per-agent HTTPS MITM proxy, which the
 * agent process reaches through `HTTPS_PROXY` + `NODE_EXTRA_CA_CERTS` + `NODE_USE_ENV_PROXY=1`.
 */
import { randomBytes } from "node:crypto";
import type { AssistantMessage, Context, Message } from "@earendil-works/pi-ai";
import { resolvePiModel, runPiTurn, tool, type ExecutableTool, type ModelSpec } from "@umwelten/pi";
import { z } from "zod";
import { estimateUsd, fetchCatalog, mycelV1, selectModel, type CatalogEntry, type Selection, type TaskProfile } from "./catalog.js";
import { MOCK_API_KEY, startMockMycel, type MockMycel } from "./mock-mycel.js";

const HOSTED_MYCEL = "https://mycel.thefocus.ai";
const END_USER = process.env.MYCEL_END_USER?.trim() || "lab-02-agent";

// ── The task: a handbook assistant with a long stable prefix ────────────────

const SECTION_COUNT = 80;
const ADJECTIVES = ["amber", "brisk", "cobalt", "dusky", "ember", "fennel", "gilded", "hollow", "indigo", "jade", "kindled", "lunar", "mossy"];
const NOUNS = ["falcon", "lantern", "harbor", "meadow", "quarry", "thistle", "beacon", "cinder", "orchard", "pylon", "raven"];

export function codeword(section: number): string {
  return `${ADJECTIVES[section % ADJECTIVES.length]}-${NOUNS[(section * 7) % NOUNS.length]}`;
}

/** Roughly 6k tokens: above every upstream's minimum cacheable prefix (Opus needs 4,096). */
function handbookSystemPrompt(nonce: string): string {
  const sections = Array.from({ length: SECTION_COUNT }, (_, i) => {
    const n = i + 1;
    return (
      `Section ${n}. Procedure ${n} covers intake, review, and sign-off for work order class ${n}. ` +
      `Operators record the order number, the requesting team, and the reviewer before starting; ` +
      `escalate to the duty lead when class ${n} work touches shared infrastructure.`
    );
  });
  return [
    `You are the handbook assistant for the umwelten lab (session ${nonce}).`,
    "Every section has a codeword that is NOT printed below. To learn a codeword you MUST call the",
    "lookup_section tool with the section number; never guess one. Quote codewords exactly as the tool",
    "returns them. Keep answers to one or two sentences.",
    "",
    "HANDBOOK",
    ...sections,
  ].join("\n");
}

const lookupSection = tool<{ section: number }, string>({
  description: "Look up a handbook section and return its codeword.",
  inputSchema: z.object({ section: z.number().int().describe("Section number, 1-80") }),
  execute: ({ section }) => {
    if (section < 1 || section > SECTION_COUNT) throw new Error(`No section ${section}; the handbook has 1-${SECTION_COUNT}.`);
    return `Section ${section} codeword: ${codeword(section)}`;
  },
});

/** The agent's tools. Lab 03's `createWebTools(...)` result spreads in here. */
function agentTools(): Record<string, ExecutableTool> {
  return { lookup_section: lookupSection };
}

const TURNS: Array<{ prompt: string; expectTool?: number; expectWords: string[] }> = [
  { prompt: "What is the codeword for section 7?", expectTool: 7, expectWords: [codeword(7)] },
  { prompt: "And what is the codeword for section 23?", expectTool: 23, expectWords: [codeword(23)] },
  { prompt: "Now combine the two codewords you found into one phrase.", expectWords: [codeword(7), codeword(23)] },
];

const TASK: TaskProfile = {
  requiredCapabilities: ["chat", "streaming", "tool-calling"],
  promptTokensPerRequest: Math.ceil(handbookSystemPrompt("x").length / 4) + 400,
  completionTokensPerRequest: 300,
};

// ── Wire tap: what pi actually sends to Mycel ───────────────────────────────

interface WireRecord {
  model: string;
  breakpoints: number;
}

function countBreakpoints(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((n: number, v) => n + countBreakpoints(v), 0);
  if (value && typeof value === "object") {
    return ("cache_control" in value ? 1 : 0) + Object.values(value).reduce((n: number, v) => n + countBreakpoints(v), 0);
  }
  return 0;
}

/** Wrap global fetch so every chat request to Mycel is recorded with its `cache_control` count. */
function tapFetch(v1: string): { wire: WireRecord[]; restore(): void } {
  const original = globalThis.fetch;
  const wire: WireRecord[] = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${v1}/chat/completions`) && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { model?: string };
      wire.push({ model: body.model ?? "?", breakpoints: countBreakpoints(body) });
    }
    return original(input, init);
  };
  return { wire, restore: () => void (globalThis.fetch = original) };
}

// ── Output helpers ──────────────────────────────────────────────────────────

function table(headers: string[], rows: string[][]): void {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]): string => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  console.log(`  ${line(headers)}`);
  console.log(`  ${widths.map((w) => "─".repeat(w)).join("  ")}`);
  for (const r of rows) console.log(`  ${line(r)}`);
}

const usd = (n: number): string => `$${n.toFixed(n < 0.01 ? 5 : 4)}`;
const heading = (s: string): void => console.log(`\n━━ ${s} ${"━".repeat(Math.max(0, 70 - s.length))}`);

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

// ── Steps ───────────────────────────────────────────────────────────────────

function showCatalog(selection: Selection): void {
  heading("1. CATALOG  GET /v1/models");
  table(
    ["model", "$/M in", "$/M out", "capabilities", "est/request", "verdict"],
    selection.candidates.map((c) => [
      c.entry.id,
      String(c.entry.pricing.prompt),
      String(c.entry.pricing.completion),
      c.entry.capabilities.join(","),
      usd(c.estUsdPerRequest),
      c.eligible ? (c.entry.id === selection.chosen.id ? "◀ CHOSEN" : "eligible") : `✗ ${c.reason}`,
    ]),
  );
  heading("2. SELECT");
  console.log(
    `  Task needs ${TASK.requiredCapabilities.join(" + ")}; one request ≈ ${TASK.promptTokensPerRequest} prompt + ` +
      `${TASK.completionTokensPerRequest} completion tokens.\n  Chose ${selection.chosen.id}: the cheapest eligible model for that profile ` +
      `(${usd(selection.candidates[0].estUsdPerRequest)} per request at Mycel retail).`,
  );
}

function specFor(entry: CatalogEntry, v1: string): ModelSpec {
  return {
    provider: "mycel",
    name: entry.id,
    baseUrl: v1,
    costs: { promptTokens: entry.pricing.prompt, completionTokens: entry.pricing.completion },
  };
}

interface RequestRow {
  turn: number;
  kind: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

async function runAgent(entry: CatalogEntry, v1: string, tap: { wire: WireRecord[] }): Promise<{ rows: RequestRow[]; checks: Check[] }> {
  heading(`3. AGENT  runPiTurn × ${TURNS.length} turns on mycel:${entry.id}`);
  const spec = specFor(entry, v1);
  const systemPrompt = handbookSystemPrompt(randomBytes(4).toString("hex"));
  const tools = agentTools();
  const rows: RequestRow[] = [];
  const checks: Check[] = [];
  const wireStart = tap.wire.length;
  let history: Message[] = [];

  for (const [i, turn] of TURNS.entries()) {
    const turnNo = i + 1;
    console.log(`\n  [turn ${turnNo}] user: ${turn.prompt}`);
    const before = history.length;
    const result = await runPiTurn({
      model: spec,
      systemPrompt,
      messages: [...history, { role: "user", content: turn.prompt, timestamp: Date.now() }],
      tools,
      maxToolSteps: 6,
    });
    history = result.messages;
    for (const call of result.toolCalls) {
      console.log(`  [turn ${turnNo}] tool:  ${call.toolName}(${JSON.stringify(call.input)}) → ${String(call.output)}`);
    }
    console.log(`  [turn ${turnNo}] agent: ${result.content.trim().replace(/\s+/g, " ")}`);

    for (const m of history.slice(before)) {
      if (m.role !== "assistant") continue;
      const a: AssistantMessage = m;
      const calls = a.content.filter((b) => b.type === "toolCall").map((b) => (b.type === "toolCall" ? b.name : ""));
      rows.push({
        turn: turnNo,
        kind: calls.length > 0 ? `→ ${calls.join(", ")}` : "answer",
        input: a.usage.input,
        cacheRead: a.usage.cacheRead,
        cacheWrite: a.usage.cacheWrite,
        output: a.usage.output,
      });
    }

    if (turn.expectTool !== undefined) {
      const called = result.toolCalls.some(
        (c) => c.toolName === "lookup_section" && !c.isError && (c.input as { section?: unknown }).section === turn.expectTool,
      );
      checks.push({ name: `turn ${turnNo} called lookup_section(${turn.expectTool})`, ok: called, detail: result.toolCalls.map((c) => c.toolName).join(",") || "no tool calls" });
    }
    const answer = result.content.toLowerCase();
    const missing = turn.expectWords.filter((w) => !answer.includes(w));
    checks.push({ name: `turn ${turnNo} answer quotes ${turn.expectWords.join(" + ")}`, ok: missing.length === 0, detail: missing.length ? `missing ${missing.join(", ")}` : "ok" });
  }

  const wire = tap.wire.slice(wireStart);
  console.log("\n  Per upstream request (tokens as reported back through Mycel):");
  table(
    ["#", "turn", "step", "breakpoints", "fresh in", "cache read", "cache write", "out", "hit %"],
    rows.map((r, i) => {
      const prompt = r.input + r.cacheRead + r.cacheWrite;
      return [
        String(i + 1),
        String(r.turn),
        r.kind,
        String(wire[i]?.breakpoints ?? "?"),
        String(r.input),
        String(r.cacheRead),
        String(r.cacheWrite),
        String(r.output),
        prompt > 0 ? `${Math.round((100 * r.cacheRead) / prompt)}%` : "-",
      ];
    }),
  );

  const prompt = rows.reduce((n, r) => n + r.input + r.cacheRead + r.cacheWrite, 0);
  const cacheRead = rows.reduce((n, r) => n + r.cacheRead, 0);
  const output = rows.reduce((n, r) => n + r.output, 0);
  const retail = estimateUsd(entry, prompt, output);
  const discounted = estimateUsd(entry, prompt - cacheRead * 0.9, output);
  console.log(
    `\n  ${rows.length} requests · ${prompt} prompt tokens, ${cacheRead} read from cache (${prompt ? Math.round((100 * cacheRead) / prompt) : 0}%) · ${output} output\n` +
      `  Mycel charge at retail: ${usd(retail)}. Mycel meters tokens itself and does not read cached_tokens (ADR 0017),\n` +
      `  so cache reads are billed at the full prompt price; at a 90% cache-read discount this would be ${usd(discounted)}.`,
  );

  checks.push({ name: "every request carried cache_control breakpoints", ok: wire.length === rows.length && wire.every((w) => w.breakpoints >= 2), detail: wire.map((w) => w.breakpoints).join(",") });
  checks.push({ name: "every request used the selected model", ok: wire.every((w) => w.model === entry.id), detail: [...new Set(wire.map((w) => w.model))].join(",") });
  checks.push({ name: "later requests read the cached prefix", ok: rows.slice(1).some((r) => r.cacheRead > 0), detail: rows.map((r) => r.cacheRead).join(",") });
  return { rows, checks };
}

interface ProbeRow {
  model: string;
  /** Cache reads on each of the identical requests. */
  withFix: number[];
  withoutFix: number[];
  breakpointsWith: number;
  breakpointsWithout: number;
}

const PROBE_CALLS = 3;
const hits = (reads: number[]): boolean => reads.slice(1).some((r) => r > 0);

/** PROBE_CALLS identical requests; returns the cache reads of each and the breakpoints sent. */
async function probeCache(entry: CatalogEntry, v1: string, fix: boolean, tap: { wire: WireRecord[] }): Promise<{ reads: number[]; breakpoints: number }> {
  const target = await resolvePiModel(specFor(entry, v1));
  const model = fix
    ? target.piModel
    : { ...target.piModel, compat: { ...target.piModel.compat, cacheControlFormat: undefined } };
  const context: Context = {
    systemPrompt: handbookSystemPrompt(`${fix ? "fix" : "nofix"}-${randomBytes(4).toString("hex")}`),
    messages: [{ role: "user", content: "Reply with the single word: ok", timestamp: Date.now() }],
  };
  const reads: number[] = [];
  const wireStart = tap.wire.length;
  for (let i = 0; i < PROBE_CALLS; i++) {
    const msg = await target.models.stream(model, context, { maxTokens: 16, ...(target.headers ? { headers: target.headers } : {}) }).result();
    if (msg.stopReason === "error") throw new Error(`${entry.id}: ${msg.errorMessage ?? "error"}`);
    reads.push(msg.usage.cacheRead);
  }
  return { reads, breakpoints: Math.max(0, ...tap.wire.slice(wireStart).map((w) => w.breakpoints)) };
}

async function runCacheProbe(selection: Selection, v1: string, tap: { wire: WireRecord[] }): Promise<{ rows: ProbeRow[]; checks: Check[] }> {
  heading(`4. CACHE  same prompt ×${PROBE_CALLS}, with and without pi's Mycel cache compat`);
  const rows: ProbeRow[] = [];
  for (const c of selection.candidates.filter((x) => x.eligible)) {
    const without = await probeCache(c.entry, v1, false, tap);
    const withFix = await probeCache(c.entry, v1, true, tap);
    rows.push({ model: c.entry.id, withFix: withFix.reads, withoutFix: without.reads, breakpointsWith: withFix.breakpoints, breakpointsWithout: without.breakpoints });
  }
  table(
    ["model", "no breakpoints: reads", "with breakpoints: reads", "verdict"],
    rows.map((r) => [
      r.model + (r.model === selection.chosen.id ? " (chosen)" : ""),
      `${r.withoutFix.join(" · ")} (${r.breakpointsWithout} bp)`,
      `${r.withFix.join(" · ")} (${r.breakpointsWith} bp)`,
      hits(r.withFix) && !hits(r.withoutFix)
        ? "caches only with breakpoints"
        : hits(r.withFix) || hits(r.withoutFix)
          ? "hits without breakpoints too (automatic or routing)"
          : "no cache reads reported",
    ]),
  );
  const checks: Check[] = [
    { name: "without the compat no breakpoints are sent", ok: rows.every((r) => r.breakpointsWithout === 0), detail: rows.map((r) => r.breakpointsWithout).join(",") },
    { name: "with the compat breakpoints are sent", ok: rows.every((r) => r.breakpointsWith > 0), detail: rows.map((r) => r.breakpointsWith).join(",") },
    { name: "at least one eligible model caches through Mycel with breakpoints", ok: rows.some((r) => hits(r.withFix)), detail: rows.map((r) => `${r.model}=${r.withFix.join("/")}`).join(" ") },
  ];
  return { rows, checks };
}

// ── Main ────────────────────────────────────────────────────────────────────

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const live = args.includes("--live");
  const smoke = args.includes("--smoke");
  const modelOverride = flag(args, "--model");

  let mock: MockMycel | undefined;
  let tap: ReturnType<typeof tapFetch> | undefined;
  const checks: Check[] = [];
  try {
    let baseUrl: string;
    let apiKey: string;
    if (live) {
      baseUrl = process.env.MYCEL_URL?.trim() || HOSTED_MYCEL;
      apiKey = process.env.MYCEL_API_KEY?.trim() ?? "";
      if (!apiKey) throw new Error("--live needs MYCEL_API_KEY (and MYCEL_URL, default https://mycel.thefocus.ai)");
    } else {
      mock = await startMockMycel();
      baseUrl = mock.url;
      apiKey = MOCK_API_KEY;
    }
    // resolvePiModel's Mycel endpoint reads these for the bearer and X-Mycel-End-User.
    process.env.MYCEL_API_KEY = apiKey;
    process.env.MYCEL_END_USER = END_USER;
    const v1 = mycelV1(baseUrl);
    tap = tapFetch(v1);

    console.log(`Lab 02 · pi agent on Mycel · ${live ? `LIVE ${baseUrl}` : `offline mock ${baseUrl}`} · end user ${END_USER}`);

    const catalog = await fetchCatalog(baseUrl, apiKey);
    const selection = selectModel(catalog, TASK);
    if (modelOverride) {
      const id = modelOverride.replace(/^mycel:/, "");
      const entry = catalog.find((m) => m.id === id);
      if (!entry) throw new Error(`--model ${modelOverride} is not in the Mycel catalog`);
      selection.chosen = entry;
    }
    showCatalog(selection);
    if (!live && !modelOverride) {
      const byPrompt = [...selection.candidates].filter((c) => c.eligible).sort((a, b) => a.entry.pricing.prompt - b.entry.pricing.prompt)[0];
      checks.push({ name: "selection rejects chat-only, decisions-only and alias models", ok: selection.candidates.filter((c) => !c.eligible).map((c) => c.entry.id).sort().join(",") === "default,lab/chat-only,lab/decisions", detail: selection.candidates.filter((c) => !c.eligible).map((c) => `${c.entry.id}: ${c.reason}`).join("; ") });
      checks.push({ name: "selection weighs completion price, not prompt price alone", ok: selection.chosen.id === "lab/balanced" && byPrompt.entry.id === "lab/cheap-prompt", detail: `chose ${selection.chosen.id}; cheapest prompt price is ${byPrompt.entry.id}` });
    }

    const agent = await runAgent(selection.chosen, v1, tap);
    checks.push(...agent.checks);
    const probe = await runCacheProbe(selection, v1, tap);
    checks.push(...probe.checks);

    if (mock) {
      checks.push({ name: "mock saw the bearer and X-Mycel-End-User on every request", ok: mock.requests.length > 0 && mock.requests.every((r) => r.authorized && r.endUser === END_USER), detail: `${mock.requests.length} requests` });
      checks.push({ name: "wire tap saw every request the mock served", ok: tap.wire.length === mock.requests.length, detail: `${tap.wire.length} tapped / ${mock.requests.length} served` });
      const first = agent.rows[0];
      checks.push({ name: "first request writes the prefix, reads nothing", ok: first.cacheRead === 0 && first.cacheWrite > 0, detail: `read ${first.cacheRead}, write ${first.cacheWrite}` });
      checks.push({ name: "chosen model caches only with breakpoints", ok: probe.rows.some((r) => r.model === selection.chosen.id && hits(r.withFix) && !hits(r.withoutFix)), detail: "control" });
    }

    if (!agent.rows.slice(1).some((r) => r.cacheRead > 0)) {
      const caching = probe.rows.filter((r) => hits(r.withFix)).map((r) => r.model);
      console.log(
        `\n  Note: the agent's requests reported no cache reads on ${selection.chosen.id}.${caching.length ? ` Models that cached in the probe: ${caching.join(", ")}.` : ""}\n` +
          "  Because Mycel bills cache reads at full price, caching does not change the buyer's cost today,\n" +
          "  so the selector stays price-only; pass --model to pin a caching model for latency.",
      );
    }
  } finally {
    tap?.restore();
    await mock?.close();
  }

  heading(smoke ? "SMOKE" : "CHECKS");
  for (const c of checks) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}${c.ok ? "" : `  (${c.detail})`}`);
  const failed = checks.filter((c) => !c.ok).length;
  console.log(`\n  ${checks.length - failed}/${checks.length} passed`);
  if (smoke && failed > 0) process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err));
  process.exitCode = 1;
});
