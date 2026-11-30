/**
 * Lab 02: a pi agent asks Mycel which model to use.
 *
 *   pnpm exec tsx examples/02-mycel-model-selection/run.ts            # offline walkthrough (mock Mycel)
 *   pnpm exec tsx examples/02-mycel-model-selection/run.ts --smoke    # offline, asserts every step, exits 0/1
 *   pnpm exec tsx examples/02-mycel-model-selection/run.ts --live     # hosted Mycel ($MYCEL_URL, $MYCEL_API_KEY)
 *   ... --live --smoke                                                # same assertions against hosted Mycel
 *
 * The run has three visible steps:
 *  1. CATALOG: read `GET /v1/models` and show price, capabilities, and the verdict for each model.
 *  2. SELECT:  pick the cheapest model with chat + streaming + tool-calling for this task's token profile.
 *  3. TURN:    one `runPiTurn` on `mycel:<chosen id>` with a `lookup_section` tool, to prove the
 *              chosen id resolves through pi and answers with a tool call.
 */
import { resolvePiModel, runPiTurn, tool, type ModelSpec } from "@umwelten/pi";
import { z } from "zod";
import { fetchCatalog, mycelV1, selectModel, type CatalogEntry, type Selection, type TaskProfile } from "./catalog.js";
import { MOCK_API_KEY, startMockMycel, type MockMycel } from "./mock-mycel.js";

const HOSTED_MYCEL = "https://mycel.thefocus.ai";
const END_USER = process.env.MYCEL_END_USER?.trim() || "lab-02-agent";

// ── The task ────────────────────────────────────────────────────────────────

/**
 * A handbook assistant: a long stable system prompt (~5.5k tokens) and short answers.
 * The profile is what selection prices; the turn below uses a short prompt to keep the run cheap.
 */
const TASK: TaskProfile = {
  requiredCapabilities: ["chat", "streaming", "tool-calling"],
  promptTokensPerRequest: 5500,
  completionTokensPerRequest: 300,
};

const SECTION_COUNT = 80;
const ADJECTIVES = ["amber", "brisk", "cobalt", "dusky", "ember", "fennel", "gilded", "hollow", "indigo", "jade", "kindled", "lunar", "mossy"];
const NOUNS = ["falcon", "lantern", "harbor", "meadow", "quarry", "thistle", "beacon", "cinder", "orchard", "pylon", "raven"];

function codeword(section: number): string {
  return `${ADJECTIVES[section % ADJECTIVES.length]}-${NOUNS[(section * 7) % NOUNS.length]}`;
}

const SYSTEM_PROMPT = [
  "You are the handbook assistant for the umwelten lab.",
  `The handbook has sections 1-${SECTION_COUNT}. Every section has a codeword that is NOT given here.`,
  "To learn a codeword you MUST call the lookup_section tool with the section number; never guess one.",
  "Quote codewords exactly as the tool returns them. Keep answers to one sentence.",
].join("\n");

const lookupSection = tool<{ section: number }, string>({
  description: "Look up a handbook section and return its codeword.",
  inputSchema: z.object({ section: z.number().int().describe(`Section number, 1-${SECTION_COUNT}`) }),
  execute: ({ section }) => {
    if (section < 1 || section > SECTION_COUNT) throw new Error(`No section ${section}; the handbook has 1-${SECTION_COUNT}.`);
    return `Section ${section} codeword: ${codeword(section)}`;
  },
});

const TURN = { prompt: "What is the codeword for section 7?", section: 7 };

// ── Wire tap: which model pi actually asks Mycel for ────────────────────────

function tapFetch(v1: string): { models: string[]; restore(): void } {
  const original = globalThis.fetch;
  const models: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(`${v1}/chat/completions`) && typeof init?.body === "string") {
      const body = JSON.parse(init.body) as { model?: unknown };
      models.push(typeof body.model === "string" ? body.model : "?");
    }
    return original(input, init);
  };
  return { models, restore: () => void (globalThis.fetch = original) };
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

function showSelection(selection: Selection): void {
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

async function runTurn(entry: CatalogEntry, v1: string): Promise<Check[]> {
  heading(`3. TURN  runPiTurn on mycel:${entry.id}`);
  const spec = specFor(entry, v1);
  const target = await resolvePiModel(spec);
  console.log(`  resolvePiModel → provider ${target.piModel.provider}, id ${target.piModel.id}, ${target.piModel.baseUrl}`);
  console.log(`\n  user:  ${TURN.prompt}`);
  const result = await runPiTurn({
    model: spec,
    systemPrompt: SYSTEM_PROMPT,
    prompt: TURN.prompt,
    tools: { lookup_section: lookupSection },
    maxToolSteps: 4,
  });
  for (const call of result.toolCalls) {
    console.log(`  tool:  ${call.toolName}(${JSON.stringify(call.input)}) → ${String(call.output)}`);
  }
  console.log(`  agent: ${result.content.trim().replace(/\s+/g, " ")}`);
  console.log(`  usage: ${result.usage.promptTokens} prompt + ${result.usage.completionTokens} completion tokens, ${usd(result.costUsd)}`);

  const called = result.toolCalls.some(
    (c) => c.toolName === "lookup_section" && !c.isError && (c.input as { section?: unknown }).section === TURN.section,
  );
  const word = codeword(TURN.section);
  return [
    { name: `mycel:${entry.id} resolves through resolvePiModel`, ok: target.piModel.id === entry.id, detail: target.piModel.id },
    { name: `turn called lookup_section(${TURN.section})`, ok: called, detail: result.toolCalls.map((c) => c.toolName).join(",") || "no tool calls" },
    { name: `answer quotes ${word}`, ok: result.content.toLowerCase().includes(word), detail: result.content.slice(0, 200) },
  ];
}

// ── Main ────────────────────────────────────────────────────────────────────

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
    tap = tapFetch(v1);

    console.log(`Lab 02 · model selection on Mycel · ${live ? `LIVE ${baseUrl}` : `offline mock ${baseUrl}`} · end user ${END_USER}`);

    const catalog = await fetchCatalog(baseUrl, apiKey);
    const selection = selectModel(catalog, TASK);
    showSelection(selection);

    const chosen = selection.chosen;
    checks.push({
      name: "chosen model has every required capability and is not an alias",
      ok: chosen.id !== "default" && TASK.requiredCapabilities.every((c) => chosen.capabilities.includes(c)),
      detail: `${chosen.id}: ${chosen.capabilities.join(",")}`,
    });
    const eligible = selection.candidates.filter((c) => c.eligible);
    checks.push({
      name: "chosen model is the cheapest eligible one for the task profile",
      ok: eligible.every((c) => c.estUsdPerRequest >= selection.candidates[0].estUsdPerRequest) && selection.candidates[0].entry.id === chosen.id,
      detail: `${eligible.length} eligible`,
    });
    if (!live) {
      const rejected = selection.candidates.filter((c) => !c.eligible);
      const byPrompt = [...eligible].sort((a, b) => a.entry.pricing.prompt - b.entry.pricing.prompt)[0];
      checks.push({
        name: "selection rejects chat-only, decisions-only and alias models",
        ok: rejected.map((c) => c.entry.id).sort().join(",") === "default,lab/chat-only,lab/decisions",
        detail: rejected.map((c) => `${c.entry.id}: ${c.reason}`).join("; "),
      });
      checks.push({
        name: "selection weighs completion price, not prompt price alone",
        ok: chosen.id === "lab/balanced" && byPrompt.entry.id === "lab/cheap-prompt",
        detail: `chose ${chosen.id}; cheapest prompt price is ${byPrompt.entry.id}`,
      });
    }

    checks.push(...(await runTurn(chosen, v1)));
    checks.push({
      name: "every chat request asked Mycel for the chosen model",
      ok: tap.models.length > 0 && tap.models.every((m) => m === chosen.id),
      detail: [...new Set(tap.models)].join(",") || "no requests",
    });

    if (mock) {
      checks.push({
        name: "mock saw the bearer and X-Mycel-End-User on every request",
        ok: mock.requests.length > 0 && mock.requests.every((r) => r.authorized && r.endUser === END_USER),
        detail: `${mock.requests.length} requests`,
      });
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
