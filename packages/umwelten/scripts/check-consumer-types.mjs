/**
 * Typecheck the published package the way a consumer does.
 *
 * Packs `umwelten` with `pnpm pack` (the release publishes with `pnpm publish`,
 * so `publishConfig` applies and `types` point at dist/), installs the tarball
 * into a fresh directory outside the workspace, and runs `tsc --noEmit` with
 * `skipLibCheck: false` and `moduleResolution: "nodenext"` over a file that
 * imports the public API.
 *
 * The file also carries `@ts-expect-error` lines with wrong-typed values: if a
 * declaration collapsed to `any` (an unresolved import under skipLibCheck),
 * those lines stop erroring and tsc reports the directive as unused.
 *
 *   pnpm --filter umwelten build && node packages/umwelten/scripts/check-consumer-types.mjs
 *   node packages/umwelten/scripts/check-consumer-types.mjs umwelten@0.7.1   # a published version instead
 */

import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const tsVersion = require("typescript/package.json").version;
const typesNodeVersion = require("@types/node/package.json").version;

const CONSUMER = `\
import { createMcpServer, NeonStore } from "umwelten/mcp-serve";
import type { McpServeConfig, McpServeStore, UpstreamOAuthProvider } from "umwelten/mcp-serve";
import { createContext, serviceKey } from "umwelten/substrate";
import { createShellHandler } from "umwelten/substrate/serve";
import {
  createCascadedVoiceBridge,
  handleVoiceBargeIn,
  SpeakabilityChunker,
  type CascadedVoiceBridge,
  type VoiceBargeInResult,
} from "umwelten/voice";
import { loadSkills, RemoteMcpClient } from "umwelten";
import {
  buildBwrapArgs,
  buildAgentUIResource,
  ConversationUIResourcesDoc,
  createA2AToMcpBridge,
  createBeatLens,
  createOpenAiCompletionsHandler,
  DurableAgent,
  extractUIResources,
  loadAgentManifest,
  observeLiveGeneration,
  parseModelSpecString,
  serveAgent,
  tool,
  withUIResources,
  type A2AToMcpBridge,
  type AgentUIResource,
  type OpenAiCompletionsHandler,
  type ServeAgentOptions,
} from "umwelten";
import { z } from "zod";

const upstream: UpstreamOAuthProvider = {
  name: "github",
  buildAuthorizeUrl: (callbackUrl, state) => \`https://github.com/login/oauth/authorize?redirect_uri=\${callbackUrl}&state=\${state}\`,
  exchangeCode: async () => ({ userId: "1", tokens: { access_token: "a", refresh_token: "a", expires_at: null } }),
  refreshToken: async (token) => ({ access_token: token, refresh_token: token, expires_at: null }),
};
const store: McpServeStore = new NeonStore("postgres://user@host/db");
const config: McpServeConfig = {
  name: "focus-skills",
  upstream,
  store,
  skills: await loadSkills("./skills"),
  registerTools: async () => {},
};
const server = createMcpServer(config);
server.listen(8080);
const client = new RemoteMcpClient({ serverUrl: "https://example.com/mcp", label: "focus" });
await client.connect();
const names: string[] = client.getToolNames();

// The Lab 04 pattern: a tool returns a ui:// view alongside its summary.
const view: AgentUIResource = buildAgentUIResource({ uri: "ui://lab/view", html: "<p>hi</p>" });
const showView = tool({
  description: "Show a view",
  inputSchema: z.object({}),
  execute: () => withUIResources({ summary: "one view" }, [view]),
});
const spec = parseModelSpecString("mycel:z-ai/glm-5.3-flash");
const agent: DurableAgent = await DurableAgent.open({ id: "lab", tools: { show_view: showView } });
const surface = agent.createA2ASurface({ endpointUrl: "http://127.0.0.1:1/a2a", uiResources: true });
const views = await agent.getUIResources();
const viewUris: string[] = extractUIResources(withUIResources({}, [view])).map((r) => r.uri);
const shellCtx = createContext();
const shellHandler = createShellHandler({ builtInComponents: ["chat", "beats"] });
const bwrapArgs: string[] = buildBwrapArgs({ workspaceDir: "/tmp/ws" });
const beatLens = createBeatLens(agent);
const manifestLoader = loadAgentManifest;
const serveOpts: ServeAgentOptions = { agent, port: 0 };
const servedPromise = serveAgent(serveOpts);
const openAiHandler: OpenAiCompletionsHandler = createOpenAiCompletionsHandler({
  getAgent: () => agent,
  defaultModel: "faux:1",
});
const a2aBridgePromise: Promise<A2AToMcpBridge> = createA2AToMcpBridge({ agentUrl: "http://127.0.0.1:1" });
const voiceBridge: CascadedVoiceBridge = createCascadedVoiceBridge({
  getAgent: () => agent,
  sttKind: "mock",
  ttsKind: "mock",
});
const chunker = new SpeakabilityChunker();
const liveObsPromise = observeLiveGeneration(agent.harness, agent.root.bind(agent) as never, {
  onTextDelta: () => {},
});
const bargeInCheck: Promise<VoiceBargeInResult> | undefined = undefined;
void handleVoiceBargeIn;

// Each line below must fail to typecheck; under \`any\` they would not.
// @ts-expect-error McpServeConfig.name is a string
const badConfig: McpServeConfig = { ...config, name: 42 };
// @ts-expect-error McpServeStore requires its methods
const badStore: McpServeStore = {};
// @ts-expect-error UpstreamOAuthProvider.buildAuthorizeUrl returns a string
const badUpstream: UpstreamOAuthProvider = { ...upstream, buildAuthorizeUrl: () => 1 };
// @ts-expect-error createMcpServer returns an McpHttpServer, which has no such method
server.notAMethod();
// @ts-expect-error loadSkills takes a directory path
await loadSkills(42);
// @ts-expect-error RemoteMcpClientOptions.serverUrl is a string
new RemoteMcpClient({ serverUrl: 1 });
// @ts-expect-error getToolNames returns string[]
const badNames: number[] = client.getToolNames();
// @ts-expect-error buildAgentUIResource needs a uri
buildAgentUIResource({ html: "<p>hi</p>" });
// @ts-expect-error parseModelSpecString returns a ModelSpec, whose provider is a string
const badProvider: number = spec.provider;

export { badConfig, badStore, badUpstream, badNames, badProvider, names, surface, views, viewUris, ConversationUIResourcesDoc, shellCtx, shellHandler, bwrapArgs, beatLens, manifestLoader, servedPromise, serviceKey, openAiHandler, a2aBridgePromise, voiceBridge, chunker, liveObsPromise, bargeInCheck };
`;

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: "inherit" });

const packDir = await mkdtemp(join(tmpdir(), "umwelten-pack-"));
const consumerDir = await mkdtemp(join(tmpdir(), "umwelten-consumer-"));
try {
  const spec = process.argv[2];
  if (!spec) run("pnpm", ["pack", "--pack-destination", packDir], pkgDir);
  const tarball = spec ?? join(packDir, (await readdir(packDir)).find((f) => f.endsWith(".tgz")));

  await writeFile(join(consumerDir, "package.json"), JSON.stringify({ name: "consumer", private: true, type: "module" }));
  await writeFile(
    join(consumerDir, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "nodenext",
        moduleResolution: "nodenext",
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        types: ["node"],
      },
      files: ["consumer.ts"],
    }),
  );
  await writeFile(join(consumerDir, "consumer.ts"), CONSUMER);
  // --ignore-scripts: types only; skips native builds such as better-sqlite3.
  run(
    "npm",
    ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--loglevel=error", tarball, `typescript@${tsVersion}`, `@types/node@${typesNodeVersion}`],
    consumerDir,
  );

  const manifest = JSON.parse(await readFile(join(consumerDir, "node_modules/umwelten/package.json"), "utf-8"));
  if (manifest.types !== "./dist/index.d.ts") throw new Error(`packed types field is ${manifest.types}, expected ./dist/index.d.ts`);

  run(process.execPath, [join(consumerDir, "node_modules/typescript/bin/tsc"), "-p", "tsconfig.json"], consumerDir);
  console.log(`check-consumer-types: ${manifest.name}@${manifest.version} typechecks for a consumer (skipLibCheck: false, nodenext)`);
} finally {
  await rm(packDir, { recursive: true, force: true });
  await rm(consumerDir, { recursive: true, force: true });
}
