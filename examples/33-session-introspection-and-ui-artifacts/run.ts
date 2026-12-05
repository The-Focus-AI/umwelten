import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { serveAgent } from "@umwelten/agent";

interface CliOpts {
  smoke: boolean;
  port: number;
  model?: string;
  workspace: string;
}

function parseArgs(): CliOpts {
  const argv = process.argv.slice(2);
  let smoke = false;
  let port = 7460;
  let model: string | undefined;
  let workspace = process.cwd();

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--smoke") smoke = true;
    else if (a === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (a === "--model" && argv[i + 1]) model = argv[++i];
    else if (a === "--workspace" && argv[i + 1]) workspace = resolve(argv[++i]!);
  }
  return { smoke, port, model, workspace };
}

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function pass(name: string, detail: string) {
  console.log(`PASS ${name}: ${detail}`);
}

function fail(name: string, detail: string) {
  console.log(`FAIL ${name}: ${detail}`);
  return false;
}

async function runSmoke(): Promise<number> {
  const root = await mkdtemp(join(tmpdir(), "umw-lab33-smoke-"));
  const ws = join(root, "workspace");
  const dataDir = join(root, "data");
  const workDir = join(root, "store");
  await mkdir(join(ws, "docs", "standards"), { recursive: true });
  await mkdir(join(ws, "docs", "specs", "surfaces"), { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(workDir, { recursive: true });

  await writeFile(
    join(ws, "docs", "standards", "ui-safety.md"),
    [
      "---",
      "kind: standard",
      "id: ui-safety",
      "version: 1",
      "status: in_force",
      "---",
      "",
      "## Invariants",
      "- **[sandboxed-ui-views]** (*NEVER*): Published `ui://` previews never execute unsandboxed outside the host allowlist.",
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(ws, "docs", "specs", "surfaces", "marketing.md"),
    "---\nkind: spec\nid: marketing\ndomain: surfaces\ntier: 1\nstatus: active\nversion: 1\n---\n",
    "utf8",
  );
  await writeFile(
    join(ws, "docs", "decisions.jsonl"),
    '{"id":"D-1","status":"decided"}\n',
    "utf8",
  );

  const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
  faux.setResponses([
    fauxAssistantMessage("Ready to publish interactive surfaces and review the session."),
    fauxAssistantMessage(
      [
        fauxToolCall(
          "publish_ui_resource",
          {
            uri: "ui://demo/landing",
            html: "<!doctype html><html><body><h1>Demo Landing</h1><p>Sandboxed UI OK</p></body></html>",
          },
          { id: "pub-ui-1" },
        ),
      ],
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("Published ui://demo/landing cleanly."),
    fauxAssistantMessage("Finished: turn 2 published ui://demo/landing."),
    fauxAssistantMessage('{"id":"D-2","status":"decided","packs":["surfaces/marketing"]}'),
    fauxAssistantMessage("Turn 3 recorded."),
    fauxAssistantMessage("Updated full session distill across beats 1-3."),
  ]);

  let server: Awaited<ReturnType<typeof serveAgent>> | undefined;
  let allPassed = true;

  try {
    server = await serveAgent({
      id: "lab33-agent",
      name: "Lab 33 Session & UI Artifacts Agent",
      workspaceDir: ws,
      readOnlyWorkspace: true,
      workDir,
      dataDir,
      port: 0,
      hostname: "127.0.0.1",
      allowUnauthenticatedLoopback: true,
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      shell: {
        components: ["workbench-layout", "chat", "beats", "workspace", "traces", "theme-switcher"],
      },
    });

    // Helper: submit a turn and wait for idle
    const sendTurn = async (text: string) => {
      const postRes = await fetch(`${server!.url}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (postRes.status !== 202) throw new Error(`POST /api/chat failed: ${postRes.status}`);
      for (let i = 0; i < 60; i++) {
        const st = (await (await fetch(`${server!.url}/api/state`)).json()) as {
          busy: boolean;
          messages: Array<Record<string, unknown>>;
        };
        if (!st.busy) return st;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Turn timed out: ${text}`);
    };

    await sendTurn("Turn 1: check goals.");
    const st2 = await sendTurn("Turn 2: publish ui://demo/landing.");

    // 1. chat-tool-args-and-ui-extracted
    const assistantCall = st2.messages.find(
      (m) => m.role === "assistant" && Array.isArray(m.calls) && (m.calls as unknown[]).length > 0,
    ) as { calls?: Array<{ name: string; arguments?: { uri?: string } }> } | undefined;
    const toolUi = st2.messages.find(
      (m) =>
        m.role === "tool" &&
        m.toolName === "publish_ui_resource" &&
        Array.isArray(m.ui) &&
        (m.ui as Array<{ uri?: string }>).some((u) => u.uri === "ui://demo/landing"),
    );
    if (assistantCall?.calls?.[0]?.arguments?.uri === "ui://demo/landing" && toolUi) {
      pass("chat-tool-args-and-ui-extracted", "args preserved + publish_ui_resource extracted");
    } else {
      allPassed = fail(
        "chat-tool-args-and-ui-extracted",
        `calls=${JSON.stringify(assistantCall)} toolUi=${Boolean(toolUi)}`,
      );
    }

    // 2. ui-view-endpoint
    const uiListRes = await fetch(`${server.url}/api/ui-resources`);
    const uiList = (await uiListRes.json()) as {
      resources: Array<{ uri: string; viewUrl: string }>;
    };
    const viewRes = await fetch(
      `${server.url}/api/ui-resources/view?uri=${encodeURIComponent("ui://demo/landing")}`,
    );
    const viewHtml = await viewRes.text();
    if (
      uiListRes.status === 200 &&
      uiList.resources.some((r) => r.uri === "ui://demo/landing") &&
      viewRes.status === 200 &&
      viewRes.headers.get("cache-control") === "no-store" &&
      (viewRes.headers.get("content-security-policy") ?? "").includes("sandbox") &&
      viewHtml.includes("Demo Landing")
    ) {
      pass("ui-view-endpoint", "200 text/html with sandbox CSP and no-store");
    } else {
      allPassed = fail("ui-view-endpoint", `status=${viewRes.status} htmlLen=${viewHtml.length}`);
    }

    // 3. ui-promote-local-artifact
    const promoRes = await fetch(`${server.url}/api/ui-resources/promote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ uri: "ui://demo/landing", publish: false }),
    });
    const promoJson = (await promoRes.json()) as {
      ok?: boolean;
      filename?: string;
      localUrl?: string;
    };
    const artRes = promoJson.localUrl ? await fetch(`${server.url}${promoJson.localUrl}`) : undefined;
    const badRes = await fetch(`${server.url}/api/artifacts/..%2Fescape.html`);
    if (
      promoRes.status === 200 &&
      promoJson.ok &&
      artRes?.status === 200 &&
      (await artRes.text()).includes("Demo Landing") &&
      badRes.status === 403
    ) {
      pass("ui-promote-local-artifact", `saved ${promoJson.filename}; traversal blocked (403)`);
    } else {
      allPassed = fail(
        "ui-promote-local-artifact",
        `promo=${promoRes.status} art=${artRes?.status} bad=${badRes.status}`,
      );
    }

    // 4. dual-scope-beats-and-session
    const beatsRes = await fetch(`${server.url}/api/beats`);
    const beatsJson = (await beatsRes.json()) as {
      lenses: Array<{ id: string }>;
      sessionLenses: Array<{ id: string }>;
      beats: Array<{ index: number; answerEntryId?: string }>;
    };
    const beat2Id = beatsJson.beats[1]?.answerEntryId;
    const badBeatRes = await fetch(`${server.url}/api/beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerEntryId: beat2Id, lens: "decisions" }),
    });
    const okBeatRes = await fetch(`${server.url}/api/beats/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answerEntryId: beat2Id, lens: "over" }),
    });
    // Wait for turn lens to finish
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${server.url}/api/beats`)).json()) as {
        beats: Array<{ lens?: { asking?: boolean; qa?: Array<{ answer?: string }> } }>;
      };
      if (!j.beats[1]?.lens?.asking && j.beats[1]?.lens?.qa?.[0]?.answer) break;
      await new Promise((r) => setTimeout(r, 25));
    }

    const sessRes = await fetch(`${server.url}/api/beats/session/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lens: "decisions" }),
    });
    const sessJson = (await sessRes.json()) as { forkId?: number; asOfBeatIndex?: number };
    let sessQaAnswer = "";
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${server.url}/api/beats`)).json()) as {
        session: { asking: boolean; qa: Array<{ answer?: string }> };
      };
      if (!j.session.asking && j.session.qa?.[0]?.answer) {
        sessQaAnswer = j.session.qa[0].answer;
        break;
      }
      await new Promise((r) => setTimeout(r, 25));
    }

    if (
      beatsJson.lenses.map((l) => l.id).join(",") === "over,quality,open" &&
      beatsJson.sessionLenses.map((l) => l.id).join(",") === "intent,decisions,rules,ogis,distill" &&
      badBeatRes.status === 400 &&
      okBeatRes.status === 202 &&
      sessRes.status === 202 &&
      sessJson.asOfBeatIndex === 2 &&
      sessQaAnswer.includes('"D-2"')
    ) {
      pass("dual-scope-beats-and-session", `beat over + session decisions across beats 1-2`);
    } else {
      allPassed = fail(
        "dual-scope-beats-and-session",
        `bad=${badBeatRes.status} ok=${okBeatRes.status} sess=${sessRes.status} ans=${sessQaAnswer}`,
      );
    }

    // 5. session-staleness-and-refresh
    await sendTurn("Turn 3: add another requirement.");
    const staleView = (await (await fetch(`${server.url}/api/beats`)).json()) as {
      session: { stale: boolean; asOfBeatIndex?: number; latestBeatIndex?: number };
    };
    const refreshRes = await fetch(`${server.url}/api/beats/session/ask`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ lens: "distill" }),
    });
    const refreshJson = (await refreshRes.json()) as { forkId?: number; asOfBeatIndex?: number };
    for (let i = 0; i < 40; i++) {
      const j = (await (await fetch(`${server.url}/api/beats`)).json()) as {
        session: { asking: boolean; qa: Array<{ answer?: string }> };
      };
      if (!j.session.asking && j.session.qa?.[0]?.answer) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    const freshView = (await (await fetch(`${server.url}/api/beats`)).json()) as {
      session: { stale: boolean; asOfBeatIndex?: number };
    };
    if (
      staleView.session.stale === true &&
      staleView.session.asOfBeatIndex === 2 &&
      refreshRes.status === 202 &&
      refreshJson.asOfBeatIndex === 3 &&
      refreshJson.forkId !== sessJson.forkId &&
      freshView.session.stale === false
    ) {
      pass("session-staleness-and-refresh", "stale at beat 2 -> fresh fork at beat 3");
    } else {
      allPassed = fail(
        "session-staleness-and-refresh",
        `stale=${JSON.stringify(staleView.session)} refresh=${JSON.stringify(refreshJson)}`,
      );
    }

    // 6. shell-assets-no-store
    const [chatJsRes, beatsJsRes] = await Promise.all([
      fetch(`${server.url}/shell/components/chat.js`),
      fetch(`${server.url}/shell/components/beats.js`),
    ]);
    const [chatJs, beatsJs] = await Promise.all([chatJsRes.text(), beatsJsRes.text()]);
    if (
      chatJsRes.status === 200 &&
      beatsJsRes.status === 200 &&
      chatJsRes.headers.get("cache-control") === "no-store" &&
      beatsJsRes.headers.get("cache-control") === "no-store" &&
      chatJs.includes("formatToolArgs") &&
      chatJs.includes("Promote to Artifact") &&
      beatsJs.includes("Session & Beats")
    ) {
      pass("shell-assets-no-store", "chat.js + beats.js served 200 with Cache-Control: no-store");
    } else {
      allPassed = fail("shell-assets-no-store", `chat=${chatJsRes.status} beats=${beatsJsRes.status}`);
    }

    if (allPassed) {
      console.log("all PASS");
      return 0;
    }
    return 1;
  } finally {
    await server?.close().catch(() => {});
    await rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

async function runLive(opts: CliOpts): Promise<void> {
  const model =
    opts.model ??
    (process.env.GEMINI_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY
      ? "google:gemini-4-hydrogen"
      : process.env.ANTHROPIC_API_KEY
        ? "anthropic:claude-sonnet-4-5"
        : "openrouter:google/gemini-2.5-flash");

  const stateRoot = join(tmpdir(), "umw-lab33-live");
  await mkdir(join(stateRoot, "store"), { recursive: true });
  await mkdir(join(stateRoot, "data"), { recursive: true });

  const server = await serveAgent({
    id: "lab33-session-ui",
    name: "Lab 33 · Session Introspection & UI Artifacts",
    workspaceDir: existsSync(opts.workspace) ? opts.workspace : process.cwd(),
    readOnlyWorkspace: true,
    workDir: join(stateRoot, "store"),
    dataDir: join(stateRoot, "data"),
    port: opts.port,
    hostname: "127.0.0.1",
    allowUnauthenticatedLoopback: true,
    model,
    shell: {
      components: ["workbench-layout", "chat", "beats", "workspace", "traces", "theme-switcher"],
    },
  });

  console.log(`Lab 33 listening at ${server.url}/shell/ (model: ${model})`);
  await new Promise<void>((resolveStop) => {
    const stop = async () => {
      await server.close();
      resolveStop();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1]!)).href;

if (isEntrypoint) {
  const opts = parseArgs();
  if (opts.smoke) {
    process.exit(await runSmoke());
  } else {
    await runLive(opts);
  }
}
