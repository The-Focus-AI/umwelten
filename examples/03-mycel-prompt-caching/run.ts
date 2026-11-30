/**
 * Lab 03: a pi agent on Mycel keeps its long prompt cached across turns.
 *
 *   pnpm exec tsx examples/03-mycel-prompt-caching/run.ts            # offline walkthrough (mock Mycel)
 *   pnpm exec tsx examples/03-mycel-prompt-caching/run.ts --smoke    # offline, asserts every step, exits 0/1
 *   pnpm exec tsx examples/03-mycel-prompt-caching/run.ts --live     # hosted Mycel ($MYCEL_URL, $MYCEL_API_KEY)
 *   ... --live --smoke                                               # same assertions against hosted Mycel
 *   ... --model mycel:<id>                                           # pin another model (live default deepseek/deepseek-v4.1-flash)
 *
 * The run has two visible steps:
 *  1. AGENT: a 3-turn conversation through `runPiTurn` with a long, stable system prompt and a
 *            `lookup_section` tool. Each upstream request prints its tokens: fresh input,
 *            cache reads, cache writes, output, and the `cache_control` breakpoints pi sent.
 *  2. CACHE: the same prompt three times with pi's Mycel compat (`cacheControlFormat: "anthropic"`)
 *            and three times without it, to show that the breakpoints are what makes Mycel cache.
 */
import { randomBytes } from "node:crypto";
import type { AssistantMessage, Context, Message } from "@earendil-works/pi-ai";
import { resolvePiModel, runPiTurn, tool, type ExecutableTool, type ModelSpec } from "@umwelten/pi";
import { z } from "zod";
import { MOCK_API_KEY, MOCK_DEFAULT_MODEL, startMockMycel, type MockMycel } from "./mock-mycel.js";

const HOSTED_MYCEL = "https://mycel.thefocus.ai";
const LIVE_DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash";
const END_USER = process.env.MYCEL_END_USER?.trim() || "lab-03-agent";

// ── The task: a handbook assistant with a long stable prefix ────────────────

const SECTION_COUNT = 80;
const ADJECTIVES = ["amber", "brisk", "cobalt", "dusky", "ember", "fennel", "gilded", "hollow", "indigo", "jade", "kindled", "lunar", "mossy"];
const NOUNS = ["falcon", "lantern", "harbor", "meadow", "quarry", "thistle", "beacon", "cinder", "orchard", "pylon", "raven"];

function codeword(section: number): string {
  return `${ADJECTIVES[section % ADJECTIVES.length]}-${NOUNS[(section * 7) % NOUNS.length]}`;
}

/** Roughly 5.5k tokens: above every upstream's minimum cacheable prefix (Opus needs 4,096). */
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

const TOOLS: Record<string, ExecutableTool> = { lookup_section: lookupSection };

const TURNS: Array<{ prompt: string; expectTool?: number; expectWords: string[] }> = [
  { prompt: "What is the codeword for section 7?", expectTool: 7, expectWords: [codeword(7)] },
  { prompt: "And what is the codeword for section 23?", expectTool: 23, expectWords: [codeword(23)] },
  { prompt: "Now combine the two codewords you found into one phrase.", expectWords: [codeword(7), codeword(23)] },
];

// ── Mycel catalog: only the pinned model's price is needed ──────────────────

interface Pricing {
  prompt: number;
  completion: number;
}

function mycelV1(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/$/, "");
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

async function fetchPricing(v1: string, apiKey: string, id: string): Promise<Pricing> {
  const res = await fetch(`${v1}/models`, { headers: { authorization: `Bearer ${apiKey}` } });
  if (!res.ok) throw new Error(`GET /v1/models → ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { data?: unknown };
  const list: unknown[] = Array.isArray(body.data) ? body.data : [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const m = raw as Record<string, unknown>;
    if (m.id !== id) continue;
    const p = (m.pricing ?? {}) as Record<string, unknown>;
    return {
      prompt: typeof p.prompt === "number" ? p.prompt : 0,
      completion: typeof p.completion === "number" ? p.completion : 0,
    };
  }
  throw new Error(`mycel:${id} is not in the Mycel catalog`);
}

const estimateUsd = (p: Pricing, prompt: number, completion: number): number =>
  (prompt * p.prompt + completion * p.completion) / 1_000_000;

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
      const body = JSON.parse(init.body) as { model?: unknown };
      wire.push({ model: typeof body.model === "string" ? body.model : "?", breakpoints: countBreakpoints(body) });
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

function specFor(id: string, pricing: Pricing, v1: string): ModelSpec {
  return { provider: "mycel", name: id, baseUrl: v1, costs: { promptTokens: pricing.prompt, completionTokens: pricing.completion } };
}

interface RequestRow {
  turn: number;
  kind: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

async function runAgent(spec: ModelSpec, pricing: Pricing, tap: { wire: WireRecord[] }): Promise<{ rows: RequestRow[]; checks: Check[] }> {
  heading(`1. AGENT  runPiTurn × ${TURNS.length} turns on mycel:${spec.name}`);
  const systemPrompt = handbookSystemPrompt(randomBytes(4).toString("hex"));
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
      tools: TOOLS,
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
      const calls = a.content.flatMap((b) => (b.type === "toolCall" ? [b.name] : []));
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
  console.log(
    `\n  ${rows.length} requests · ${prompt} prompt tokens, ${cacheRead} read from cache (${prompt ? Math.round((100 * cacheRead) / prompt) : 0}%) · ${output} output\n` +
      `  Mycel charge at retail: ${usd(estimateUsd(pricing, prompt, output))}. Mycel meters tokens itself and does not read cached_tokens (ADR 0017),\n` +
      `  so cache reads are billed at the full prompt price; at a 90% cache-read discount this would be ${usd(estimateUsd(pricing, prompt - cacheRead * 0.9, output))}.`,
  );

  checks.push({ name: "every request carried cache_control breakpoints", ok: wire.length === rows.length && wire.every((w) => w.breakpoints >= 2), detail: wire.map((w) => w.breakpoints).join(",") });
  checks.push({ name: "every request used the pinned model", ok: wire.every((w) => w.model === spec.name), detail: [...new Set(wire.map((w) => w.model))].join(",") });
  checks.push({ name: "later requests read the cached prefix", ok: rows.slice(1).some((r) => r.cacheRead > 0), detail: `cache reads per request: ${rows.map((r) => r.cacheRead).join(",")}` });
  return { rows, checks };
}

const PROBE_CALLS = 3;
const hits = (reads: number[]): boolean => reads.slice(1).some((r) => r > 0);

/** PROBE_CALLS identical requests; returns the cache reads of each and the breakpoints sent. */
async function probeCache(spec: ModelSpec, withCompat: boolean, tap: { wire: WireRecord[] }): Promise<{ reads: number[]; breakpoints: number }> {
  const target = await resolvePiModel(spec);
  const model = withCompat
    ? target.piModel
    : { ...target.piModel, compat: { ...target.piModel.compat, cacheControlFormat: undefined } };
  const context: Context = {
    systemPrompt: handbookSystemPrompt(`${withCompat ? "compat" : "nocompat"}-${randomBytes(4).toString("hex")}`),
    messages: [{ role: "user", content: "Reply with the single word: ok", timestamp: Date.now() }],
  };
  const reads: number[] = [];
  const wireStart = tap.wire.length;
  for (let i = 0; i < PROBE_CALLS; i++) {
    const msg = await target.models.stream(model, context, { maxTokens: 16, ...(target.headers ? { headers: target.headers } : {}) }).result();
    if (msg.stopReason === "error") throw new Error(`${spec.name}: ${msg.errorMessage ?? "error"}`);
    reads.push(msg.usage.cacheRead);
  }
  return { reads, breakpoints: Math.max(0, ...tap.wire.slice(wireStart).map((w) => w.breakpoints)) };
}

async function runCacheProbe(spec: ModelSpec, tap: { wire: WireRecord[] }): Promise<{ without: number[]; withCompat: number[]; checks: Check[] }> {
  heading(`2. CACHE  same prompt ×${PROBE_CALLS}, with and without pi's Mycel cache compat`);
  const without = await probeCache(spec, false, tap);
  const withCompat = await probeCache(spec, true, tap);
  table(
    ["model", "without compat: reads", "with compat: reads", "verdict"],
    [
      [
        spec.name,
        `${without.reads.join(" · ")} (${without.breakpoints} bp)`,
        `${withCompat.reads.join(" · ")} (${withCompat.breakpoints} bp)`,
        hits(withCompat.reads) && !hits(without.reads)
          ? "caches only with breakpoints"
          : hits(withCompat.reads) || hits(without.reads)
            ? `hits ${hits(withCompat.reads) ? "with and " : ""}without breakpoints (automatic or routing)`
            : "no cache reads reported",
      ],
    ],
  );
  const checks: Check[] = [
    { name: "without the compat no breakpoints are sent", ok: without.breakpoints === 0, detail: String(without.breakpoints) },
    { name: "with the compat breakpoints are sent", ok: withCompat.breakpoints > 0, detail: String(withCompat.breakpoints) },
  ];
  return { without: without.reads, withCompat: withCompat.reads, checks };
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
    const id = (flag(args, "--model") ?? (live ? LIVE_DEFAULT_MODEL : MOCK_DEFAULT_MODEL)).replace(/^mycel:/, "");
    const pricing = await fetchPricing(v1, apiKey, id);
    const spec = specFor(id, pricing, v1);
    tap = tapFetch(v1);

    console.log(`Lab 03 · prompt caching through Mycel · ${live ? `LIVE ${baseUrl}` : `offline mock ${baseUrl}`} · mycel:${id} · end user ${END_USER}`);

    const agent = await runAgent(spec, pricing, tap);
    checks.push(...agent.checks);

    const probe = await runCacheProbe(spec, tap);
    checks.push(...probe.checks);
    checks.push({ name: "the pinned model caches with breakpoints", ok: hits(probe.withCompat), detail: `reads with compat ${probe.withCompat.join("/")}` });
    if (mock) {
      // Offline only: hosted upstreams such as GLM report no cache-write tokens at all.
      const first = agent.rows[0];
      checks.push({ name: "first request writes the prefix, reads nothing", ok: first !== undefined && first.cacheRead === 0 && first.cacheWrite > 0, detail: first ? `read ${first.cacheRead}, write ${first.cacheWrite}` : "no requests" });
      checks.push({ name: "the pinned model caches only with breakpoints", ok: hits(probe.withCompat) && !hits(probe.without), detail: `with ${probe.withCompat.join("/")}, without ${probe.without.join("/")}` });
      checks.push({ name: "mock saw the bearer and X-Mycel-End-User on every request", ok: mock.requests.length > 0 && mock.requests.every((r) => r.authorized && r.endUser === END_USER), detail: `${mock.requests.length} requests` });
      checks.push({ name: "wire tap saw every request the mock served", ok: tap.wire.length === mock.requests.length, detail: `${tap.wire.length} tapped / ${mock.requests.length} served` });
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
