import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import ts from "typescript";
import { createShellHandler } from "../../../packages/substrate/serve/serve-shell.js";
import { transcribeAudio } from "../transcribe.js";
import { DurableAgent } from "@umwelten/agent";
import { beatAnalyzer, questionTracker } from "./beats.js";
import { parallelSearch } from "./parallel.js";
import {
  createJevBackend,
  createLlmJudgmentBackend,
  createPiClassifyBackend,
} from "@umwelten/evaluation";
import {
  getPiModels,
  loadEnv,
  resolveDefaultClassifierModel,
  resolveDefaultRuntimeModel,
} from "@umwelten/pi";
import {
  createRouter,
  input,
  message,
  systemOne,
  tools,
  type History,
} from "./router.js";

async function bundlePage(html: string, ambient: URL, state: string) {
  const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html);
  if (!script) throw new Error("Missing conversation client");
  const { outputFiles } = await build({
    stdin: { contents: script[1], resolveDir: import.meta.dirname },
    plugins: [
      {
        name: "conversation-routes",
        setup(builder) {
          builder.onResolve({ filter: /^\/ambient\.js$/ }, () => ({
            path: fileURLToPath(ambient),
          }));
          builder.onResolve(
            { filter: /^\/shell\/substrate\/\w+\.js$/ },
            ({ path }) => ({
              path: join(
                import.meta.dirname,
                "../../../packages/substrate/src",
                path.split("/").at(-1)!.replace(/\.js$/, ".ts"),
              ),
            }),
          );
        },
      },
    ],
    bundle: true,
    format: "esm",
    minify: true,
    write: false,
  });
  // A conversation can contain literal closing script tags, including in tool output.
  const snapshot = state.replaceAll("<", "\\u003c");
  return html.replace(
    script[0],
    () =>
      `<script type="application/json" id="initial-state">${snapshot}</script>` +
      `<script type="module">${outputFiles[0].text}</script>`,
  );
}

export async function run(
  lab: 40 | 41,
  smoke: () => Promise<unknown>,
  ambient?: URL,
) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: process.env.PORT ?? `75${lab}` },
      model: { type: "string" },
      smoke: { type: "boolean" },
      dir: { type: "string", default: `output/lab${lab}` },
    },
  });

  if (values.smoke) return smoke();
  loadEnv();
  const models = getPiModels();
  const resolved = await resolveDefaultRuntimeModel(models, {
    explicitModel: values.model,
  });
  if (!resolved)
    throw new Error("Configure a runtime model or pass --model provider:name");
  const { provider, modelId } = resolved;
  const classifier = await resolveDefaultClassifierModel(models);
  const backend = process.env.MYCEL_API_KEY
    ? createJevBackend({
        endUser: process.env.MYCEL_END_USER ?? `umwelten-lab${lab}`,
        model: "cloudflare/clef-flash",
      })
    : classifier
      ? createPiClassifyBackend({
          provider: classifier.provider,
          name: classifier.modelId,
        })
      : createLlmJudgmentBackend({ provider, name: modelId });
  const searchKey = lab === 41 && process.env.PARALLEL_API_KEY?.trim();
  const agent = await DurableAgent.open({
    id: `lab${lab}`,
    workDir: values.dir,
    model: { provider, modelId },
    models,
    tools: searchKey
      ? { ...tools, web_search: parallelSearch(searchKey) }
      : tools,
  });
  agent.harness.resume();
  const path = join(values.dir, "timeline.json");
  const history: History = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : { turns: [], topics: [] };
  const router = createRouter(
    agent,
    systemOne(backend, !!searchKey),
    history,
    () => {
      writeFileSync(`${path}.tmp`, JSON.stringify(history));
      renameSync(`${path}.tmp`, path);
    },
    beatAnalyzer(backend, `${provider}:${modelId}`),
    lab === 41 ? questionTracker(`${provider}:${modelId}`) : undefined,
  );
  const shell = createShellHandler({
    prefix: "/shell",
    transpile: async (source) =>
      ts.transpileModule(source, {
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      }).outputText,
  });
  const snapshot = (routedTopic?: string) =>
    JSON.stringify({
      ...router.state(),
      routedTopic,
      webSearch: !!searchKey,
      model: `${provider}:${modelId}`,
    });
  const server = createServer(async (req, res) => {
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "application/json");
    try {
      if (req.url?.startsWith("/shell/substrate/") && (await shell(req, res)))
        return;
      if (req.url === "/" && req.method === "GET") {
        const html = readFileSync(
          new URL("./index.html", import.meta.url),
          "utf8",
        ).replaceAll("{{lab}}", String(lab));
        const page = ambient
          ? await bundlePage(html, ambient, snapshot())
          : html;
        res.setHeader("content-type", "text/html; charset=utf-8");
        return res.end(page);
      }
      const views = req.url?.match(/^\/api\/turn\/(\d+)\/views$/);
      if (views && req.method === "GET")
        return res.end(JSON.stringify(await router.views(Number(views[1]))));
      const audio = req.url === "/api/audio/transcribe";
      const preview = req.url === "/api/preview";
      let routedTopic;
      if (
        (req.url === "/api/turn" || audio || preview) &&
        req.method === "POST" &&
        req.headers["content-type"]?.startsWith("application/json")
      ) {
        let body = "";
        for await (const chunk of req.setEncoding("utf8")) {
          body += chunk;
          if (body.length > (audio ? 5300000 : 32000))
            throw new Error("Message too long");
        }
        const data = JSON.parse(body);
        if (audio) {
          if (!process.env.MYCEL_API_KEY)
            throw new Error("Set MYCEL_API_KEY to use voice input.");
          if (typeof data?.audioBase64 !== "string" || !data.audioBase64)
            throw new Error("No recording received");
          const { status, payload } = await transcribeAudio(data.audioBase64);
          return res.writeHead(status).end(JSON.stringify(payload));
        }
        if (preview)
          return res.end(
            JSON.stringify(await router.preview(message.parse(data))),
          );
        const request = input.safeParse(data);
        if (!request.success)
          throw new Error("Enter a message of up to 8,000 characters.");
        routedTopic = await router.submit(request.data);
      } else if (req.url !== "/api/state" || req.method !== "GET") {
        return res.writeHead(404).end();
      }
      res.end(snapshot(routedTopic));
    } catch (error) {
      res.writeHead(400).end(
        JSON.stringify({
          error: error instanceof Error ? error.message : "Routing failed",
        }),
      );
    }
  });
  server.listen(Number(values.port), "127.0.0.1", () =>
    console.log(`Lab ${lab} listening on ${values.port}`),
  );
}
