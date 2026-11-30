#!/usr/bin/env node
/**
 * `@umwelten/pi` inside pi: find a pi-durable conversation on disk as an
 * Exploration without touching its SQLite file, then promote a rule from it
 * into `FACTS.md` with the extension's `umwelten_promote_knowledge` tool.
 *
 * Run: pnpm exec tsx examples/12-pi-session-search/demo.ts [--smoke]
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 * `umwelten_session_search` cannot find pi-durable conversations yet; that
 * is printed as a known gap, not a check (see FINDINGS.md).
 */

import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, createModels } from "@earendil-works/pi-ai";
import { umweltenPiExtension } from "@umwelten/pi";
import { DurableHabitat } from "@umwelten/habitat";
import { initializeAdapters, projectSessions, searchSessions } from "@umwelten/sessions";

/** The parts of pi's ExtensionAPI tool shape this lab calls. */
interface ToolDefinition {
  name: string;
  execute(
    toolCallId: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: { cwd: string },
  ): Promise<unknown>;
}
type ExtensionHost = Parameters<typeof umweltenPiExtension>[0];

const results: Array<{ name: string; ok: boolean; detail: string }> = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
}

/** One hash over every `habitat.sqlite*` file (database, WAL, shared memory). */
async function storeHash(dir: string): Promise<string> {
  const hash = createHash("sha256");
  for (const f of (await readdir(dir)).filter((n) => n.startsWith("habitat.sqlite")).sort()) {
    hash.update(f).update(await readFile(join(dir, f)));
  }
  return hash.digest("hex").slice(0, 16);
}

const workspace = await mkdtemp(join(tmpdir(), "umwelten-lab12-"));
const QUESTION = "How should tests run in CI?";
const RULE = "Run `pnpm test:run` (never watch-mode `pnpm test`) in automation.";

try {
  // 1. A pi-durable conversation persisted in the project.
  const faux = fauxProvider({ provider: "faux", models: [{ id: "demo-1" }] });
  faux.setResponses([fauxAssistantMessage("Always run `pnpm test:run` instead of watch-mode `pnpm test`.")]);
  const models = createModels();
  models.setProvider(faux.provider);
  const habitat = await DurableHabitat.open({
    id: "repo-assistant",
    workDir: workspace,
    models,
    model: { provider: "faux", modelId: "demo-1" },
  });
  await habitat.ask(QUESTION);
  await habitat.close();
  const before = await storeHash(workspace);

  // 2. Project it into an Exploration; discovery must not write to the store.
  initializeAdapters();
  const projected = await projectSessions(workspace);
  const durable = projected.sources.find((s) => s.displayName === "Pi Durable");
  const exploration = projected.explorations.find((e) => e.name === QUESTION);
  console.log(`Explorations: ${projected.explorations.map((e) => `"${e.name}"`).join(", ") || "none"}`);
  check("durable-projected", (durable?.sessionCount ?? 0) === 1 && exploration !== undefined,
    `Pi Durable sessions: ${durable?.sessionCount ?? 0}; exploration "${exploration?.name ?? "-"}"`);
  const after = await storeHash(workspace);
  check("store-untouched", before === after, `habitat.sqlite* hash ${before} -> ${after}`);

  // 3. Load the extension onto a stand-in pi host and promote the rule.
  const tools = new Map<string, ToolDefinition>();
  const host = {
    registerTool: (t: ToolDefinition) => void tools.set(t.name, t),
    registerCommand: () => undefined,
  } as unknown as ExtensionHost;
  umweltenPiExtension(host);
  check("tools-registered", tools.has("umwelten_session_search") && tools.has("umwelten_promote_knowledge"),
    `registered: ${[...tools.keys()].join(", ")}`);

  const promote = tools.get("umwelten_promote_knowledge");
  if (promote) {
    await promote.execute(
      "call-1",
      { target: "project-fact", title: "CI test runner", content: RULE },
      undefined,
      undefined,
      { cwd: workspace },
    );
  }
  const facts = await readFile(join(workspace, "FACTS.md"), "utf8").catch(() => "");
  console.log(`\nFACTS.md:\n${facts}`);
  check("fact-promoted", facts.includes(RULE), `FACTS.md ${facts ? "contains" : "missing"} the rule`);

  // Known gap: search scans Claude Code .jsonl transcripts only.
  const hits = await searchSessions("pnpm test:run", { searchRoots: [workspace] });
  console.log(`  KNOWN GAP  session search over this project finds ${hits.length} hit(s); pi-durable SQLite is not searched`);
} finally {
  if (!process.argv.includes("--keep")) await rm(workspace, { recursive: true, force: true });
}

console.log("");
for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
const passed = results.filter((c) => c.ok).length;
console.log(`\n  ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
