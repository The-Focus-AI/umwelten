#!/usr/bin/env node
/**
 * Lab 12: a pi-durable store reads as Explorations, one per conversation,
 * without being written to.
 *
 * Runs one DurableHabitat turn, forks it at the answer and runs a different
 * turn on the fork, closes the habitat, then projects the directory with
 * @umwelten/sessions. The store's file and directory are made read-only
 * first, so a reader that writes (migrations, -wal/-shm files) cannot project
 * it at all. Offline faux model.
 *
 *   pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --smoke
 *   pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --keep   # keep the temp dir
 *
 * Every check prints PASS or FAIL; the process exits 1 if any check fails.
 */

import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, createModels } from "@earendil-works/pi-ai";
import { DurableHabitat } from "@umwelten/habitat";
import { getAdapterRegistry, projectSessions } from "@umwelten/sessions";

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
const FORK_QUESTION = "And what about running them locally?";
const FORK_ANSWER = "Locally, watch mode is fine.";

try {
  // 1. A root conversation and a fork of it, persisted in habitat.sqlite.
  const faux = fauxProvider({ provider: "faux", models: [{ id: "demo-1" }] });
  faux.setResponses([
    fauxAssistantMessage("Always run `pnpm test:run` instead of watch-mode `pnpm test`."),
    fauxAssistantMessage(FORK_ANSWER),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const habitat = await DurableHabitat.open({
    id: "repo-assistant",
    workDir: workspace,
    models,
    model: { provider: "faux", modelId: "demo-1" },
  });
  const first = await habitat.ask(QUESTION);
  if (first.answerEntryId === undefined) throw new Error("no answer to fork from");
  const fork = await habitat.fork(first.answerEntryId);
  await habitat.ask(FORK_QUESTION, { conversation: fork });
  await habitat.close();
  const before = await storeHash(workspace);
  for (const f of await readdir(workspace)) {
    if (f.startsWith("habitat.sqlite")) await chmod(join(workspace, f), 0o444);
  }
  await chmod(workspace, 0o555);

  // 2. Project the directory.
  const adapter = getAdapterRegistry().get("pi-durable");
  if (!adapter) throw new Error("pi-durable adapter not registered");
  const projected = await projectSessions(workspace);
  const durable = projected.sourceSessions.filter((s) => s.source === "pi-durable");
  const transcripts = await Promise.all(
    durable.map(async (s) => ({
      id: s.id,
      text: (await adapter.getMessages(s.id)).map((m) => `${m.role}: ${m.content}`),
    })),
  );
  for (const t of transcripts) console.log(`${t.id.slice(-12)}\n  ${t.text.join("\n  ")}`);

  const durableExplorations = projected.explorations.filter((e) =>
    e.members.some((m) => m.kind === "reference" && durable.some((s) => s.id === m.sourceSessionId)),
  );
  check("one-per-conversation",
    durable.length === 2 && durableExplorations.length === 2,
    `${durable.length} pi-durable session(s), ${durableExplorations.length} Exploration(s) for root + 1 fork`);

  const root = transcripts.find((t) => !t.text.some((l) => l.includes(FORK_QUESTION)));
  const forked = transcripts.find((t) => t.text.some((l) => l.includes(FORK_QUESTION)));
  check("root-unchanged",
    root !== undefined && root.text.length === 2 && root.text[0] === `user: ${QUESTION}`,
    `root has ${root?.text.length ?? 0} message(s) and none from the fork`);
  check("fork-inherits-and-diverges",
    forked !== undefined && forked.text[0] === `user: ${QUESTION}` && forked.text.at(-1) === `assistant: ${FORK_ANSWER}`,
    `fork has ${forked?.text.length ?? 0} message(s): the root's question, then its own turn`);

  const after = await storeHash(workspace);
  const files = (await readdir(workspace)).filter((n) => n.startsWith("habitat.sqlite")).sort();
  check("store-untouched", before === after, `read-only ${files.join(", ")}: hash ${before} -> ${after}, no new files`);
} finally {
  await chmod(workspace, 0o755);
  if (process.argv.includes("--keep")) console.log(`kept ${workspace}`);
  else await rm(workspace, { recursive: true, force: true });
}

console.log("");
for (const c of results) console.log(`  ${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
const passed = results.filter((c) => c.ok).length;
console.log(`\n  ${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
