#!/usr/bin/env node
/**
 * Lab 20: System One decision models through Mycel, ranked by Brier score.
 *
 * Finds every model Mycel's public catalog tags with the `decisions`
 * capability, asks each the same twelve hard cases through `POST
 * /v1/decisions` (createJevBackend), and ranks them by mean Brier score. A
 * call that fails or returns an invalid distribution counts as 2, the worst
 * Brier any distribution can get.
 *
 *   pnpm exec tsx examples/20-system-one-decisions/run.ts --smoke                  # offline: a fake Mycel with four scripted models
 *   pnpm exec tsx examples/20-system-one-decisions/run.ts --live                   # every decision model on Mycel (MYCEL_API_KEY)
 *   pnpm exec tsx examples/20-system-one-decisions/run.ts --live --models typesafe/jev-1.14,cloudflare/clef
 *
 * The smoke prints one PASS/FAIL line per check and exits 1 on any failure.
 */
import { createServer, type Server } from "node:http";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createJevBackend, runPilot, type JudgmentCase, type PilotRecord } from "@umwelten/evaluation";
import { CASES } from "./cases.js";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    smoke: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
    models: { type: "string" },
    out: { type: "string", default: "output/system-one" },
  },
});

const WORST_BRIER = 2;

interface Row {
  model: string;
  completed: number;
  accuracy: number;
  meanBrier: number;
  medianMs: number;
}

/** The decision models in Mycel's catalog (`GET /v1/models` is public). */
async function decisionModels(baseUrl: string): Promise<string[]> {
  const res = await fetch(`${baseUrl}/v1/models`, { signal: AbortSignal.timeout(20_000) });
  const body = (await res.json()) as { data?: Array<{ id: string; capabilities?: string[] }> };
  if (!res.ok || !Array.isArray(body.data)) throw new Error(`GET /v1/models → ${res.status}`);
  return body.data.filter((m) => m.capabilities?.includes("decisions")).map((m) => m.id).sort();
}

/** Probabilities in option order and the index of the right answer, for one question. */
function distribution(testCase: JudgmentCase, record: PilotRecord, id: string): { p: number[]; observed: number } | undefined {
  const answer = record.result?.answers[id];
  const question = testCase.request.questions[id];
  const expected = testCase.expected[id];
  if (!answer || !question) return undefined;
  if (answer.kind === "binary") return { p: [1 - answer.probabilityTrue, answer.probabilityTrue], observed: Number(expected) };
  if (answer.kind === "choice" && question.kind === "choice") {
    const keys = Object.keys(question.options);
    const probs: Record<string, number> = answer.probabilities;
    return { p: keys.map((k) => probs[k] ?? 0), observed: keys.indexOf(String(expected)) };
  }
  if (answer.kind === "ordinal") return { p: answer.probabilities, observed: Number(expected) };
  return undefined;
}

function score(model: string, records: PilotRecord[]): Row {
  let correct = 0;
  let brierSum = 0;
  let questions = 0;
  for (const record of records) {
    for (const id of Object.keys(record.case.request.questions)) {
      questions++;
      const d = distribution(record.case, record, id);
      if (!d) {
        brierSum += WORST_BRIER;
        continue;
      }
      brierSum += d.p.reduce((sum, p, i) => sum + (p - Number(i === d.observed)) ** 2, 0);
      if (d.p.indexOf(Math.max(...d.p)) === d.observed) correct++;
    }
  }
  const times = records.flatMap((r) => (r.result ? [r.result.metadata.durationMs] : [])).sort((a, b) => a - b);
  return {
    model,
    completed: records.filter((r) => r.result).length,
    accuracy: questions ? correct / questions : 0,
    meanBrier: questions ? brierSum / questions : WORST_BRIER,
    medianMs: times.length ? times[Math.floor(times.length / 2)] : 0,
  };
}

async function rank(baseUrl: string, apiKey: string, endUser: string, models: string[], outDir: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (const model of models) {
    const backend = createJevBackend({ model, baseUrl, apiKey, endUser });
    const { records } = await runPilot(backend, CASES, join(outDir, model.replace(/[^a-z0-9.-]/gi, "_")));
    const row = score(model, records);
    rows.push(row);
    console.log(`  ${model.padEnd(28)} ${row.completed}/${CASES.length} answered`);
  }
  return rows.sort((a, b) => a.meanBrier - b.meanBrier);
}

function printTable(rows: Row[]): void {
  console.log(`\n  ${"rank".padEnd(5)}${"model".padEnd(28)}${"answered".padEnd(10)}${"accuracy".padEnd(10)}${"mean Brier".padEnd(12)}median ms`);
  rows.forEach((r, i) =>
    console.log(
      `  ${String(i + 1).padEnd(5)}${r.model.padEnd(28)}${`${r.completed}/${CASES.length}`.padEnd(10)}${`${Math.round(r.accuracy * 100)}%`.padEnd(10)}${r.meanBrier.toFixed(4).padEnd(12)}${Math.round(r.medianMs)}`,
    ),
  );
}

// ── Offline: a fake Mycel with four scripted decision models and one chat model ──

type Persona = "sharp" | "hedge" | "wrong" | "sloppy";
const PERSONAS: Record<string, Persona> = {
  "fake/sharp": "sharp", // 0.9 on the right answer
  "fake/hedge": "hedge", // 0.6 on the right answer: same accuracy, worse Brier
  "fake/wrong": "wrong", // 0.9 on a wrong answer
  "fake/sloppy": "sloppy", // distributions that don't sum to 1
};

/** `n` probabilities with `mass` on `target` and the rest spread evenly. */
const spread = (n: number, target: number, mass: number): number[] =>
  Array.from({ length: n }, (_, i) => (i === target ? mass : (1 - mass) / (n - 1)));

function fakeAnswer(persona: Persona, testCase: JudgmentCase): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (const [id, q] of Object.entries(testCase.request.questions)) {
    const expected = testCase.expected[id];
    const mass = persona === "hedge" ? 0.6 : 0.9;
    if (q.kind === "binary") {
      const truth = persona === "wrong" ? !expected : Boolean(expected);
      answers[id] = { type: "noul", noul: persona === "sloppy" ? 1.2 : truth ? mass : 1 - mass };
      continue;
    }
    const keys = q.kind === "choice" ? Object.keys(q.options) : q.levels.map((_, i) => String(i));
    const right = q.kind === "choice" ? keys.indexOf(String(expected)) : Number(expected);
    const target = persona === "wrong" ? (right + 1) % keys.length : right;
    const p = spread(keys.length, target, mass).map((v) => (persona === "sloppy" ? v * 0.8 : v));
    const probabilities = Object.fromEntries(keys.map((k, i) => [k, p[i]]));
    answers[id] = q.kind === "choice" ? { type: "choice", choice: keys[target], probabilities } : { type: "score", probabilities };
  }
  return answers;
}

async function startFakeMycel(): Promise<{ url: string; close(): Promise<void> }> {
  const catalog = [
    ...Object.keys(PERSONAS).map((id) => ({ id, capabilities: ["decisions"] })),
    { id: "fake/chat", capabilities: ["chat", "streaming"] },
  ];
  const server: Server = createServer((req, res) => {
    void (async () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "GET" && req.url === "/v1/models") return json(200, { object: "list", data: catalog });
      if (req.method !== "POST" || req.url !== "/v1/decisions") return json(404, { error: "not_found" });
      if (!req.headers.authorization?.startsWith("Bearer ") || !req.headers["x-mycel-end-user"]) return json(401, { error: "unauthorized" });
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { model: string; state: unknown };
      const persona = PERSONAS[body.model];
      const testCase = CASES.find((c) => JSON.stringify(c.request.state) === JSON.stringify(body.state));
      if (!persona || !testCase) return json(400, { error: "unknown model or case" });
      json(200, { model: body.model, answers: fakeAnswer(persona, testCase), usage: { input_tokens: 100, output_tokens: 0 } });
    })();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

async function smoke(): Promise<boolean> {
  const results: Array<{ name: string; ok: boolean; detail: string }> = [];
  const check = (name: string, ok: boolean, detail: string): void => void results.push({ name, ok, detail });
  const fake = await startFakeMycel();
  const outDir = await mkdtemp(join(tmpdir(), "umwelten-lab20-"));
  try {
    const models = await decisionModels(fake.url);
    check("finds-decision-models", models.join(",") === "fake/hedge,fake/sharp,fake/sloppy,fake/wrong",
      `catalog decisions models: ${models.join(", ")}; fake/chat ${models.includes("fake/chat") ? "included" : "left out"}`);

    const rows = await rank(fake.url, "lab20-fake-key", "lab-20", models, outDir);
    printTable(rows);
    const row = (m: string) => rows.find((r) => r.model === m);
    check("valid-answers-scored", ["fake/sharp", "fake/hedge", "fake/wrong"].every((m) => row(m)?.completed === CASES.length),
      ["fake/sharp", "fake/hedge", "fake/wrong"].map((m) => `${m} ${row(m)?.completed ?? 0}/${CASES.length}`).join(", "));

    // Hand-computed: binary Brier is 2(1−p)²; a 3-option answer with mass p on the right one is (1−p)² + 2((1−p)/2)².
    // Four binary and eight 3-option questions. Wrong: 2·0.9² binary; 0.9² + 0.95² + 0.05² for 3 options.
    const expected: Record<string, number> = {
      "fake/sharp": (4 * 0.02 + 8 * 0.015) / 12,
      "fake/hedge": (4 * 0.32 + 8 * 0.24) / 12,
      "fake/wrong": (4 * 1.62 + 8 * 1.715) / 12,
    };
    check("brier-matches-hand-computed",
      Object.entries(expected).every(([m, b]) => Math.abs((row(m)?.meanBrier ?? NaN) - b) < 1e-9),
      Object.entries(expected).map(([m, b]) => `${m} ${row(m)?.meanBrier.toFixed(4)} (expected ${b.toFixed(4)})`).join(", "));

    check("brier-separates-equal-accuracy",
      row("fake/sharp")?.accuracy === 1 && row("fake/hedge")?.accuracy === 1 && (row("fake/sharp")?.meanBrier ?? 9) < (row("fake/hedge")?.meanBrier ?? 0),
      `sharp and hedge both ${Math.round((row("fake/hedge")?.accuracy ?? 0) * 100)}% accurate; Brier ${row("fake/sharp")?.meanBrier.toFixed(4)} vs ${row("fake/hedge")?.meanBrier.toFixed(4)}`);

    check("invalid-answers-rank-last",
      row("fake/sloppy")?.completed === 0 && rows.at(-1)?.model === "fake/sloppy" && row("fake/sloppy")?.meanBrier === WORST_BRIER,
      `sloppy answered ${row("fake/sloppy")?.completed ?? "-"}/${CASES.length}, Brier ${row("fake/sloppy")?.meanBrier}, ranked ${rows.findIndex((r) => r.model === "fake/sloppy") + 1} of ${rows.length}`);
  } finally {
    await fake.close();
    await rm(outDir, { recursive: true, force: true });
  }
  console.log("");
  for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
  const passed = results.filter((c) => c.ok).length;
  console.log(`\n  ${passed}/${results.length} passed`);
  return passed === results.length;
}

async function live(): Promise<void> {
  const apiKey = process.env.MYCEL_API_KEY;
  if (!apiKey) throw new Error("--live needs MYCEL_API_KEY (models go through Mycel only, D-28)");
  const baseUrl = (process.env.MYCEL_URL ?? "https://mycel.thefocus.ai").replace(/\/+$/, "");
  const endUser = process.env.MYCEL_END_USER ?? process.env.HABITAT_ID ?? "lab-20";
  const models = values.models ? values.models.split(",").map((m) => m.trim()).filter(Boolean) : await decisionModels(baseUrl);
  if (models.length === 0) throw new Error(`No decision models in ${baseUrl}/v1/models`);
  console.log(`${models.length} decision model(s) on ${baseUrl} × ${CASES.length} cases`);
  const rows = await rank(baseUrl, apiKey, endUser, models, values.out);
  printTable(rows);
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, "ranking.json"), JSON.stringify({ baseUrl, cases: CASES.length, rows }, null, 2));
}

if (values.live) {
  await live();
} else {
  process.exitCode = (await smoke()) ? 0 : 1;
}
