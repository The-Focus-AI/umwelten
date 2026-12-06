import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { MemoryStorage } from "@earendil-works/pi-durable";
import {
  DEFAULT_SHELL_COMPONENTS,
  attachTerminalWebSocket,
  serveAgent,
  type RunningAgentServer,
} from "@umwelten/agent";

interface CliOpts {
  smoke: boolean;
  port: number;
  workspace?: string;
  model?: string;
}

function parseArgs(): CliOpts {
  const argv = process.argv.slice(2);
  let smoke = false;
  let port = 7464;
  let workspace: string | undefined;
  let model: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--smoke") smoke = true;
    else if (a === "--port" && argv[i + 1]) port = Number(argv[++i]);
    else if (a === "--workspace" && argv[i + 1]) workspace = resolve(argv[++i]!);
    else if (a === "--model" && argv[i + 1]) model = argv[++i];
  }
  return { smoke, port, workspace, model };
}

function modelsWithFaux(faux: ReturnType<typeof fauxProvider>) {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

function recordResult(results: boolean[], ok: boolean, name: string, detail: string): void {
  results.push(ok);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
}

async function waitForOutput(chunks: string[], needle: string, timeoutMs = 4000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (chunks.join("").includes(needle)) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return chunks.join("").includes(needle);
}

async function runSmoke(): Promise<number> {
  const root = await mkdtemp(join(tmpdir(), "umw-lab34-smoke-"));
  const wsDir = join(root, "workspace");
  await mkdir(wsDir, { recursive: true });
  await writeFile(join(wsDir, "README.md"), "# Lab 34 Terminal Workbench\n", "utf8");

  const prevSecret = process.env.LAB34_TEST_API_KEY;
  process.env.LAB34_TEST_API_KEY = "sk-lab34-must-not-leak";

  const results: boolean[] = [];
  let srv: RunningAgentServer | undefined;
  let rawSrv: Server | undefined;
  let standaloneTerminal: ReturnType<typeof attachTerminalWebSocket> | undefined;

  try {
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });
    faux.setResponses([fauxAssistantMessage("Terminal lab ready.")]);

    srv = await serveAgent({
      id: "lab34-terminal",
      name: "Lab 34 Terminal Workbench",
      workspaceDir: wsDir,
      storage: new MemoryStorage(),
      models: modelsWithFaux(faux),
      model: { provider: "faux", modelId: "faux-1" },
      sandbox: false,
      terminal: {
        env: {
          HTTPS_PROXY: "http://127.0.0.1:7453",
          NODE_USE_ENV_PROXY: "1",
        },
      },
    });

    // 1. shell-has-terminal-no-traces
    const manifestRes = await fetch(`${srv.url}/shell/manifest.json`);
    const manifestJson = (await manifestRes.json()) as { entries: Array<{ id: string }> };
    const ids = manifestJson.entries.map((e) => e.id);
    const termJsRes = await fetch(`${srv.url}/shell/components/terminal.js`);
    const check1 =
      manifestRes.status === 200 &&
      ids.includes("workbench-layout") &&
      ids.includes("terminal") &&
      !ids.includes("traces") &&
      DEFAULT_SHELL_COMPONENTS.includes("terminal") &&
      termJsRes.status === 200;
    recordResult(
      results,
      check1,
      "shell-has-terminal-no-traces",
      `manifest=${ids.join(",")}, terminal.js=${termJsRes.status}`,
    );

    // 2, 3, 4. WS /api/terminal execution, secret sanitization, clean exit
    const wsUrl = `${srv.url.replace(/^http/, "ws")}/api/terminal`;
    const ws = new WebSocket(wsUrl);
    const chunks: string[] = [];
    let exitFrame: { code?: number | null; signal?: string | null } | undefined;

    await new Promise<void>((resolveOpen, rejectOpen) => {
      ws.addEventListener("open", () => resolveOpen(), { once: true });
      ws.addEventListener("error", () => rejectOpen(new Error("WebSocket error")), { once: true });
    });

    ws.addEventListener("message", (ev) => {
      const text = typeof ev.data === "string" ? ev.data : String(ev.data);
      const frame = JSON.parse(text) as {
        type: string;
        data?: string;
        code?: number | null;
        signal?: string | null;
      };
      if (frame.type === "output" && typeof frame.data === "string") {
        chunks.push(frame.data);
      } else if (frame.type === "exit") {
        exitFrame = { code: frame.code, signal: frame.signal };
      }
    });

    ws.send(
      JSON.stringify({
        type: "input",
        data: 'pwd -P && echo "PROXY=$HTTPS_PROXY" && echo "KEY=${LAB34_TEST_API_KEY:-UNSET}" && printf "LAB34_%s\\n" "TERM_OK"\n',
      }),
    );

    const gotMarker = await waitForOutput(chunks, "LAB34_TERM_OK");
    const combined = chunks.join("");

    recordResult(
      results,
      gotMarker && combined.includes(wsDir),
      "terminal-ws-exec",
      gotMarker ? `output contained LAB34_TERM_OK and ${wsDir}` : "timed out waiting for LAB34_TERM_OK",
    );

    const secretStripped =
      combined.includes("KEY=UNSET") &&
      !combined.includes("sk-lab34-must-not-leak") &&
      combined.includes("PROXY=http://127.0.0.1:7453");
    recordResult(
      results,
      secretStripped,
      "terminal-secret-sanitization",
      secretStripped ? "LAB34_TEST_API_KEY=UNSET and HTTPS_PROXY preserved" : "env sanitization mismatch",
    );

    const closePromise = new Promise<void>((resolveClose) => {
      ws.addEventListener("close", () => resolveClose(), { once: true });
    });
    ws.send(JSON.stringify({ type: "input", data: "exit 0\n" }));
    await closePromise;

    const cleanExit = exitFrame?.code === 0;
    recordResult(
      results,
      cleanExit,
      "terminal-clean-exit",
      `exit code=${String(exitFrame?.code)}`,
    );

    // 5. nested-terminal-upgrade
    standaloneTerminal = attachTerminalWebSocket({ cwd: wsDir });
    const fakeReq = { url: "/api/other" } as IncomingMessage;
    const unrelatedHandled = await standaloneTerminal.handleUpgrade(
      fakeReq,
      {} as Duplex,
      Buffer.alloc(0),
    );

    rawSrv = createServer((_req, res) => {
      res.writeHead(404).end();
    });
    rawSrv.on("upgrade", (req, socket, head) => {
      if (!standaloneTerminal!.handleUpgrade(req, socket, head)) {
        socket.destroy();
      }
    });
    await new Promise<void>((r) => rawSrv!.listen(0, "127.0.0.1", r));
    const rawPort = (rawSrv.address() as { port: number }).port;

    const nestedWs = new WebSocket(`ws://127.0.0.1:${rawPort}/agents/demo/api/terminal`);
    const nestedChunks: string[] = [];
    await new Promise<void>((resolveOpen, rejectOpen) => {
      nestedWs.addEventListener("open", () => resolveOpen(), { once: true });
      nestedWs.addEventListener("error", () => rejectOpen(new Error("Nested WS error")), { once: true });
    });
    nestedWs.addEventListener("message", (ev) => {
      const frame = JSON.parse(String(ev.data)) as { type: string; data?: string };
      if (frame.type === "output" && frame.data) nestedChunks.push(frame.data);
    });
    nestedWs.send("printf 'NESTED_%s\\n' 'LAB34_OK'\n");
    const gotNested = await waitForOutput(nestedChunks, "NESTED_LAB34_OK");
    nestedWs.close();
    await new Promise((r) => setTimeout(r, 40));

    recordResult(
      results,
      !unrelatedHandled && gotNested,
      "nested-terminal-upgrade",
      `unrelatedHandled=${String(unrelatedHandled)}, nested=${String(gotNested)}`,
    );
  } finally {
    if (prevSecret === undefined) {
      delete process.env.LAB34_TEST_API_KEY;
    } else {
      process.env.LAB34_TEST_API_KEY = prevSecret;
    }
    standaloneTerminal?.close();
    if (rawSrv) {
      await new Promise<void>((r) => rawSrv!.close(() => r()));
    }
    await srv?.close().catch(() => {});
    await rm(root, { recursive: true, force: true });
  }

  return results.every(Boolean) ? 0 : 1;
}

async function runInteractive(opts: CliOpts): Promise<void> {
  const root = opts.workspace
    ? opts.workspace
    : await mkdtemp(join(tmpdir(), "umw-lab34-live-"));
  await mkdir(root, { recursive: true });

  const srv = await serveAgent({
    id: "lab34-terminal",
    name: "Lab 34 Terminal Workbench",
    workspaceDir: root,
    port: opts.port,
    ...(opts.model ? { model: opts.model } : {}),
    sandbox: false,
    shell: {
      components: ["workbench-layout", "terminal", "workspace", "chat"],
    },
  });

  console.log(`Lab 34 Terminal Workbench running at ${srv.url}/shell/`);
  console.log(
    `Model: ${
      srv.model
        ? `${srv.model.provider}:${srv.model.modelId}`
        : "none (start local-model-labs-m4-max, start Ollama, or set UMWELTEN_MODEL / MYCEL_API_KEY)"
    }`,
  );
  console.log(`Workspace: ${root}`);
  console.log(`Terminal WS: ${srv.url.replace(/^http/, "ws")}/api/terminal`);

  await new Promise<void>((resolveStop) => {
    const stop = async () => {
      await srv.close();
      if (!opts.workspace) {
        await rm(root, { recursive: true, force: true }).catch(() => {});
      }
      resolveStop();
    };
    process.once("SIGINT", () => void stop());
    process.once("SIGTERM", () => void stop());
  });
}

const opts = parseArgs();
if (opts.smoke) {
  runSmoke()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
} else {
  runInteractive(opts).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
