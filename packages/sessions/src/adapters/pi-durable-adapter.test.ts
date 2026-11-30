import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { AdapterRegistry } from "./adapter.js";
import { PiDurableSessionAdapter } from "./pi-durable-adapter.js";
import { projectSessions } from "../projection/projector.js";

describe("PiDurableSessionAdapter → Exploration projection", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "umwelten-pi-durable-adapter-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await chmod(dir, 0o755);
    await rm(dir, { recursive: true, force: true });
  });

  it("discovers root and forked pi-durable SQLite conversations and projects them as Explorations", async () => {
    const dbPath = join(dir, "habitat.sqlite");
    const storage = await openNodeSqliteStorage(dbPath);

    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall("lookup_fact", { topic: "mycel" }, { id: "tc-1" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("Mycel settles in micro-dollars."),
      fauxAssistantMessage("Forked exploration into supplier headroom."),
    ]);

    const models = createModels();
    models.setProvider(faux.provider);

    const registry = createRegistry();
    registry.install(
      defineExtension({
        name: "test.tools",
        tools: [
          defineTool({
            name: "lookup_fact",
            description: "Look up a project fact",
            parameters: {
              type: "object",
              properties: { topic: { type: "string" } },
              required: ["topic"],
            },
            async execute(args) {
              return {
                output: [
                  {
                    type: "text",
                    text: `Fact for ${(args as { topic: string }).topic}: integer micro-dollars`,
                  },
                ],
              };
            },
          }),
        ],
      }),
    );

    const harness = await Harness.open(
      storage,
      { models, registry },
      BACKGROUND_CONTEXT,
    );
    const root = await harness.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: "faux", modelId: "faux-1" } },
    });

    const sub1 = await root.submit(
      { type: "input", content: "How does Mycel handle money?", whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    await sub1.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);

    const entriesPage = await root.entries(
      { order: "descending" },
      10,
      undefined,
      BACKGROUND_CONTEXT,
    );
    const answerEntry = entriesPage.items.find((e) => AssistantEntry.is(e))!;

    const forked = await root.fork(
      answerEntry.id,
      {
        ownership: { kind: "ownerless" },
        agent: { model: { provider: "faux", modelId: "faux-1" } },
      },
      BACKGROUND_CONTEXT,
    );
    const sub2 = await forked.submit(
      { type: "input", content: "Now branch into supplier headroom.", whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    await sub2.wait(BACKGROUND_CONTEXT);
    await forked.waitForIdle(BACKGROUND_CONTEXT);

    await harness.close(BACKGROUND_CONTEXT);

    // Discover and project through PiDurableSessionAdapter
    const adapter = new PiDurableSessionAdapter({ storeDir: dir });
    const discovered = await adapter.discoverSessions({ projectPath: dir });
    expect(discovered.totalCount).toBe(2);

    const fullFork = await adapter.getSession(discovered.sessions[0].id);
    expect(fullFork).not.toBeNull();
    expect(fullFork!.metrics.toolCalls).toBeGreaterThanOrEqual(1);

    const adapterReg = new AdapterRegistry();
    adapterReg.register(adapter);
    const projected = await projectSessions(dir, { registry: adapterReg });
    expect(projected.explorations).toHaveLength(2);
    expect(projected.sources[0].source).toBe("pi-durable");
  });

  /** One root conversation with a single faux exchange, closed so only `habitat.sqlite` remains. */
  async function writeStore(dbPath: string): Promise<void> {
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([fauxAssistantMessage("Mycel settles in micro-dollars.")]);
    const models = createModels();
    models.setProvider(faux.provider);
    const harness = await Harness.open(
      await openNodeSqliteStorage(dbPath),
      { models, registry: createRegistry() },
      BACKGROUND_CONTEXT,
    );
    const root = await harness.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: "faux", modelId: "faux-1" } },
    });
    const sub = await root.submit(
      { type: "input", content: "How does Mycel handle money?", whenBusy: "followUp" },
      BACKGROUND_CONTEXT,
    );
    await sub.wait(BACKGROUND_CONTEXT);
    await root.waitForIdle(BACKGROUND_CONTEXT);
    await harness.close(BACKGROUND_CONTEXT);
  }

  /** Name and SHA-256 of every `habitat.sqlite*` file (main db, -wal, -shm, journals). */
  async function snapshotStore(): Promise<Record<string, string>> {
    const snapshot: Record<string, string> = {};
    for (const name of (await readdir(dir)).sort()) {
      if (!name.startsWith("habitat.sqlite")) continue;
      snapshot[name] = createHash("sha256")
        .update(await readFile(join(dir, name)))
        .digest("hex");
    }
    return snapshot;
  }

  it("reads a store it cannot write (read-only file and directory) and leaves it byte-identical", async () => {
    const dbPath = join(dir, "habitat.sqlite");
    await writeStore(dbPath);
    for (const name of await readdir(dir)) await chmod(join(dir, name), 0o444);
    await chmod(dir, 0o555);
    const before = await snapshotStore();
    expect(Object.keys(before)).toEqual(["habitat.sqlite"]);

    const adapter = new PiDurableSessionAdapter({ storeDir: dir });
    const discovered = await adapter.discoverSessions({ projectPath: dir });
    expect(discovered.totalCount).toBe(1);
    const messages = await adapter.getMessages(discovered.sessions[0].id);
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);

    const adapterReg = new AdapterRegistry();
    adapterReg.register(adapter);
    const projected = await projectSessions(dir, { registry: adapterReg });
    expect(projected.explorations).toHaveLength(1);

    expect(await snapshotStore()).toEqual(before);
  });

  it("skips an older-schema store with a diagnostic instead of migrating it", async () => {
    const dbPath = join(dir, "habitat.sqlite");
    await writeStore(dbPath);
    // Mark the store as written by pi-durable schema version 1; a read-write open would migrate it to the current version.
    const db = new DatabaseSync(dbPath);
    db.exec("UPDATE durable_schema SET version = 1 WHERE singleton = 1");
    db.close();
    const before = await snapshotStore();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const adapter = new PiDurableSessionAdapter({ storeDir: dir });
    const discovered = await adapter.discoverSessions({ projectPath: dir });

    expect(discovered.totalCount).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("schema version 1"));
    expect(await snapshotStore()).toEqual(before);
    const check = new DatabaseSync(dbPath, { readOnly: true });
    expect(check.prepare("SELECT version FROM durable_schema").get()).toEqual({ version: 1 });
    check.close();
  });
});
