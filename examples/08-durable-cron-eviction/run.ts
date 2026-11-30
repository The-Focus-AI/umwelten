#!/usr/bin/env node
/**
 * Lab 08 — Durable cron survives HabitatHost eviction.
 *
 * A `HabitatHost`-managed Habitat has a `* * * * *` durable schedule. Its
 * `HabitatCronTask` goes to sleep, the host evicts it (`idleEvictMs`), and a
 * reopen shows `wake().at` came back from SQLite. The clock is then warped past
 * the cron boundary; a transparent reload fires the schedule and re-arms it.
 *
 *   pnpm exec tsx examples/08-durable-cron-eviction/run.ts            # narrated run, offline faux model
 *   pnpm exec tsx examples/08-durable-cron-eviction/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
 *   pnpm exec tsx examples/08-durable-cron-eviction/run.ts --live --model mycel:z-ai/glm-5.3-flash
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  contentText,
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  type FauxResponseFactory,
  type MutableModels,
} from "@earendil-works/pi-ai";
import { AssistantEntry, type Conversation, type Cursor, type EntryRecord, type ModelRef } from "@earendil-works/pi-durable";
import { HabitatHost, HabitatSchedulesDoc, type DurableHabitat } from "@umwelten/habitat";
import { parseModelSpecString, resolvePiModel } from "@umwelten/pi";

const CTX = BACKGROUND_CONTEXT;
const FAUX_REF: ModelRef = { provider: "faux", modelId: "cron-lab" };
const HABITAT = "cron-agent";
const SCHEDULE = "tick";
const IDLE_EVICT_MS = 150;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Helpers ─────────────────────────────────────────────────────────────

function oneLine(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function allEntries(conv: Conversation): Promise<EntryRecord[]> {
  const out: EntryRecord[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await conv.entries({ order: "ascending" }, 200, cursor, CTX);
    out.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return out;
}

function assistantText(e: EntryRecord): string {
  const msg = e.model?.[0];
  if (!AssistantEntry.is(e) || msg?.role !== "assistant") return "";
  return msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

const secondsFromNow = (at: number | undefined) => (at === undefined ? "?" : `+${Math.round((at - Date.now()) / 1000)}s`);

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function fauxModels(): MutableModels {
  const faux = fauxProvider({ provider: FAUX_REF.provider, models: [{ id: FAUX_REF.modelId }] });
  const brain: FauxResponseFactory = (context) => {
    faux.appendResponses([brain]);
    const lastUser = [...context.messages].reverse().find((m) => m.role === "user");
    return fauxAssistantMessage(`Cron tick acknowledged: ${lastUser?.role === "user" ? contentText(lastUser.content) : ""}`);
  };
  faux.setResponses([brain]);
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

// ── Clock warp ──────────────────────────────────────────────────────────

/**
 * Cron has minute granularity, so instead of waiting up to 60 s this process's
 * `Date.now` jumps forward. Only Harnesses opened after the warp see it.
 */
class ClockWarp {
  private readonly real = Date.now.bind(Date);
  private readonly original = Date.now;
  offsetMs = 0;
  to(at: number): void {
    if (this.offsetMs === 0) Date.now = () => this.real() + this.offsetMs;
    this.offsetMs += Math.max(0, at - Date.now());
  }
  restore(): void {
    Date.now = this.original;
  }
}

// ── Drill ───────────────────────────────────────────────────────────────

type Result = [name: string, ok: boolean, detail: string];

async function waitForSleep(habitat: DurableHabitat): Promise<number> {
  for (let i = 0; i < 100; i++) {
    const wake = habitat.harness.wake();
    if (!wake.active && wake.at !== undefined) return wake.at;
    await sleep(50);
  }
  throw new Error("cron task never went to sleep");
}

async function cronDrill(host: HabitatHost, ref: ModelRef, clock: ClockWarp, verbose: boolean): Promise<Result[]> {
  const log = (s: string) => verbose && console.log(s);
  const results: Result[] = [];
  const check = (name: string, ok: boolean, detail: string) => results.push([name, ok, detail]);

  host.register(HABITAT, {
    model: ref,
    instructions: "You acknowledge cron ticks in one sentence.",
    schedules: [{ id: SCHEDULE, cron: "* * * * *", prompt: "[cron] tick from the durable schedule" }],
  });

  // 1. Open, wait for the HabitatCronTask to sleep until the next minute.
  const first = await host.get(HABITAT);
  const firedBefore = (await first.harness.snapshot(HabitatSchedulesDoc, CTX))?.lastFiredAt[SCHEDULE];
  const sleepingAt = await waitForSleep(first);
  const cronTask = (await first.harness.inspect(CTX)).tasks.find((t) => t.record.kind === "umwelten.cron");
  log(`${HABITAT}: HabitatCronTask ${cronTask?.state.kind ?? "?"}; wake at=${secondsFromNow(sleepingAt)}`);
  check("asleep", cronTask !== undefined, `HabitatCronTask ${cronTask?.state.kind ?? "missing"}, wake at ${secondsFromNow(sleepingAt)}`);

  // 2. Idle past idleEvictMs; the host drops the Harness from RAM.
  await sleep(IDLE_EVICT_MS + 50);
  const evicted = await host.evictIdle();
  const evictedOk = evicted.includes(HABITAT) && !host.listOpenIds().includes(HABITAT);
  check("evicted", evictedOk, `evictIdle() (idleEvictMs=${IDLE_EVICT_MS}) -> [${evicted.join(", ")}]; open [${host.listOpenIds().join(", ")}]`);

  // 3. Reopen without the warp: the deadline is read back from the task row.
  const peek = await host.get(HABITAT);
  const peekAt = await waitForSleep(peek);
  check("wake-at-survives", peek !== first && peekAt === sleepingAt, `reopened wake at ${secondsFromNow(peekAt)} (same deadline: ${peekAt === sleepingAt})`);
  await sleep(IDLE_EVICT_MS + 50);
  if (!(await host.evictIdle()).includes(HABITAT)) throw new Error("second eviction did not happen");

  // 4. Warp past the boundary, then simulate the host's alarm: host.get() + resume().
  clock.to(sleepingAt + 500);
  log(`warped clock +${Math.round(clock.offsetMs / 1000)}s; alarm -> host.get() + resume()`);
  const reloaded = await host.get(HABITAT);
  reloaded.harness.resume();
  let firedAt: number | undefined;
  for (let i = 0; i < 200; i++) {
    firedAt = (await reloaded.harness.snapshot(HabitatSchedulesDoc, CTX))?.lastFiredAt[SCHEDULE];
    if (firedAt !== undefined && firedAt !== firedBefore) break;
    await sleep(50);
  }
  const conv = await reloaded.root();
  await conv.waitForIdle(CTX);
  const reply = [...(await allEntries(conv))].reverse().map(assistantText).find(Boolean) ?? "";
  const fired = firedAt !== undefined && firedAt !== firedBefore && reply.length > 0;
  check("fired", fired, `schedule fired a turn on the reloaded Habitat; reply="${oneLine(reply, 60)}"`);

  // 5. Re-armed for the next minute.
  const next = await waitForSleep(reloaded);
  check("rearmed", next > sleepingAt, `next wake at ${secondsFromNow(next)} (later than the one that fired)`);
  return results;
}

// ── Main ────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const smoke = args.includes("--smoke");
  const live = args.includes("--live");
  const root = await mkdtemp(join(tmpdir(), "umwelten-lab08-"));
  const clock = new ClockWarp();
  let host: HabitatHost | undefined;
  let ok = false;
  try {
    let models: () => MutableModels = fauxModels;
    let ref = FAUX_REF;
    if (live) {
      const spec = flag(args, "--model");
      if (!spec) throw new Error("--live requires --model <provider:model>");
      const target = await resolvePiModel(parseModelSpecString(spec));
      models = () => target.models;
      ref = { provider: target.piModel.provider, modelId: target.piModel.id };
    }
    console.log(`Lab 08 root: ${root}\nModel: ${ref.provider}:${ref.modelId}${live ? " (live)" : " (offline faux)"}`);
    host = new HabitatHost({ dataDir: join(root, "fleet"), idleEvictMs: IDLE_EVICT_MS, defaultModel: ref, modelsFactory: () => models() });
    const results = await cronDrill(host, ref, clock, !smoke);
    for (const [name, pass, detail] of results) console.log(`${pass ? "PASS" : "FAIL"} ${name}: ${detail}`);
    ok = results.length > 0 && results.every(([, pass]) => pass);
  } catch (err) {
    console.error(`FAIL cron: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  } finally {
    await host?.closeAll().catch(() => undefined);
    clock.restore();
    if (args.includes("--keep")) console.log(`Kept ${root}`);
    else await rm(root, { recursive: true, force: true });
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
