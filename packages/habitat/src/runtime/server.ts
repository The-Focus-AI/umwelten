import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Message, MutableModels } from "@earendil-works/pi-ai";
import {
  AssistantEntry,
  ToolResultEntry,
  UserEntry,
  type Conversation,
  type ConversationId,
  type Extension,
  type ModelRef,
  type Storage,
} from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  getPiModels,
  parseModelSpecString,
  registerMycelProviderOn,
  type ExecutableTool as UmweltenTool,
} from "@umwelten/pi";
import {
  discoverAgentEndpoint,
  FileSkillApprovalStore,
  McpSkillHost,
  mcpToolVisibility,
  MemorySkillApprovalStore,
  RemoteMcpClient,
  type EndpointCard,
  type SkillApprovalStore,
} from "@umwelten/protocols";
import {
  createShellHandler,
  type BuiltInComponentRef,
  type ShellManifestEntry,
  type TranspileFn,
} from "@umwelten/substrate/serve";
import { transform } from "esbuild";
import { DurableHabitat } from "../durable/durable-habitat.js";
import { bridgeMcpClientToExtension } from "../durable/extensions.js";
import {
  answerMcpSkillApproval,
  createMcpSkillsExtension,
  deactivateMcpSkill,
  getActiveMcpSkills,
  type PendingMcpSkillApproval,
} from "../durable/mcp-skills.js";
import { createBeatLens, type BeatLens, type BeatView, type RunningTurn } from "./beats.js";
import { loadHabitatManifest, type ResolvedHabitatManifest } from "./manifest.js";
import { buildSandboxEnv, createSandboxedShellScript } from "./sandbox.js";

const execFileAsync = promisify(execFile);
const ctx = BACKGROUND_CONTEXT;

export const DEFAULT_SHELL_COMPONENTS = [
  "chat",
  "beats",
  "connections",
  "workspace",
  "traces",
] as const;

export interface ConnectedEndpoint {
  label: string;
  url: string;
  kind: "mcp" | "a2a";
  card?: EndpointCard;
  client?: RemoteMcpClient;
  extension?: Extension;
  error?: string;
  auth?: { status: "signing-in" | "signed-in"; url?: string };
}

export interface ServeHabitatOptions {
  /** Pre-opened `DurableHabitat`. If omitted, `serveHabitat` opens one from options/`habitat.json`. */
  habitat?: DurableHabitat;
  /** Workspace root directory (may contain `habitat.json`, `notes/findings.md`, git repo). */
  workspaceDir?: string;
  /** Pre-loaded manifest (skips reading `habitat.json` if supplied). */
  manifest?: ResolvedHabitatManifest;
  /** Habitat id (overrides manifest id). */
  id?: string;
  /** Display name (overrides manifest name). */
  name?: string;
  /** Description (overrides manifest description). */
  description?: string;
  /** Directory storing `habitat.sqlite` (defaults to `dataDir` or `<workspaceDir>/store`). */
  workDir?: string;
  /** Persistent data directory (exposed as writable `data/` and `$DATABASE_PATH` parent). */
  dataDir?: string;
  /** Pluggable `pi-durable` Storage (e.g. `MemoryStorage` for tests). */
  storage?: Storage;
  /** Pluggable `pi-ai` Models registry. */
  models?: MutableModels;
  /** Model ref or string (`provider:model` / `provider/model`). */
  model?: ModelRef | string;
  /** System instructions (overrides manifest instructions). */
  instructions?: string;
  /** Additional tools registered on the Habitat when `serveHabitat` opens it. */
  tools?: Record<string, UmweltenTool>;
  /** Additional pi-durable extensions when `serveHabitat` opens it. */
  extensions?: Extension[];
  /** Execution environment for coding tools (`"sandbox"`, `"local"`, or custom `ExecutionEnv`). */
  env?: ExecutionEnv | "local" | "sandbox";
  /** Enable bubblewrap / sandboxed shell wrapper on `NodeExecutionEnv` (default true when `workspaceDir` is set). */
  sandbox?: boolean;
  /** HTTP bind port (default 0 = ephemeral). */
  port?: number;
  /** HTTP bind hostname (default `"127.0.0.1"`). */
  hostname?: string;
  /** Public base origin for A2A card URLs and `ui://` artifact links. */
  publicOrigin?: string;
  /** Bearer token protecting `/ask` and `/a2a` (verified with timing-safe SHA-256 digest). */
  bearerToken?: string;
  /** Allow unauthenticated loopback requests to `/ask` and `/a2a`. Defaults to `!bearerToken`. */
  allowUnauthenticatedLoopback?: boolean;
  /** Advertise `ui://` view artifacts over A2A (default true). */
  uiResources?: boolean;
  /** Enable MCP skill host + `/api/servers` + `/api/skills/approve` (default true). */
  mcpSkills?: boolean;
  /** Local skill names for MCP collision reporting. */
  localSkillNames?: string[];
  /** Path to persist MCP skill approvals. */
  approvalsPath?: string;
  /** Directory for MCP OAuth tokens. */
  authDir?: string;
  /** Loopback port for MCP OAuth callbacks. */
  oauthPort?: number;
  /** JSONL egress audit log file read by `GET /api/audit`. */
  auditFile?: string;
  /** Mycel Exchange URL for `GET /api/traces` proxy (defaults to `process.env.MYCEL_URL`). */
  mycelUrl?: string;
  /** Mycel API key for `GET /api/traces` proxy (defaults to `process.env.MYCEL_API_KEY`). */
  mycelApiKey?: string;
  /** Shell configuration overriding `habitat.json`'s `shell`. */
  shell?: {
    components?: BuiltInComponentRef[];
    customDir?: string;
    extraEntries?: ShellManifestEntry[];
    transpile?: TranspileFn;
  };
  /** Managed companion app subprocess to spawn on `$PORT` and reverse-proxy at `/`. */
  app?:
    | string
    | {
        command: string;
        args?: string[];
        port?: number;
        cwd?: string;
        healthPath?: string;
      };
}

export interface RunningHabitatServer {
  url: string;
  port: number;
  habitat: DurableHabitat;
  host: McpSkillHost;
  beatLens: BeatLens;
  manifest?: ResolvedHabitatManifest;
  httpServer: Server;
  connect(url: string, label?: string): Promise<ConnectedEndpoint>;
  disconnect(label: string): Promise<void>;
  close(): Promise<void>;
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function isLoopbackAddress(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function verifyBearerHeader(req: IncomingMessage, expectedToken: string): boolean {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) return false;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return false;
  return timingSafeEqual(sha256Digest(token), sha256Digest(expectedToken));
}

function isAuthorized(
  req: IncomingMessage,
  options: { bearerToken?: string; allowUnauthenticatedLoopback: boolean },
): boolean {
  if (options.bearerToken && verifyBearerHeader(req, options.bearerToken)) {
    return true;
  }
  if (
    options.allowUnauthenticatedLoopback &&
    isLoopbackAddress(req.socket?.remoteAddress) &&
    !req.headers["x-forwarded-for"]
  ) {
    return true;
  }
  return false;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((b) =>
        b && typeof b === "object" && "text" in b ? String((b as { text: unknown }).text) : "",
      )
      .join("\n");
  }
  return "";
}

function hostLabel(url: string): string {
  const u = new URL(url);
  const host = u.hostname === "127.0.0.1" ? "localhost" : u.hostname;
  return `${host}-${u.port || (u.protocol === "https:" ? "443" : "80")}`;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4 * 1024 * 1024) {
      throw new Error("Request body too large");
    }
  }
  return body.trim() ? (JSON.parse(body) as Record<string, unknown>) : {};
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(body));
}

async function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function resolveModelOption(
  rawModel: ModelRef | string | undefined,
  manifest: ResolvedHabitatManifest | undefined,
  models: MutableModels,
  habitatId: string,
  mycelUrl?: string,
  mycelApiKey?: string,
): Promise<ModelRef | undefined> {
  let candidate = rawModel ?? manifest?.model;
  if (!candidate && manifest?.defaultProvider && manifest?.defaultModel) {
    candidate = { provider: manifest.defaultProvider, modelId: manifest.defaultModel };
  }
  if (!candidate) return undefined;

  if (typeof candidate !== "string") {
    if (candidate.provider === "mycel") {
      await registerMycelProviderOn(models, {
        endUser: habitatId,
        baseUrl: mycelUrl,
        apiKey: mycelApiKey,
        extraModelIds: [candidate.modelId],
      });
    }
    return candidate;
  }

  const spec = parseModelSpecString(candidate);
  if (spec.provider === "mycel") {
    await registerMycelProviderOn(models, {
      endUser: habitatId,
      baseUrl: mycelUrl,
      apiKey: mycelApiKey,
      extraModelIds: [spec.name],
    });
  }
  return { provider: spec.provider, modelId: spec.name };
}

async function inspectWorkspace(workspaceDir: string | undefined) {
  if (!workspaceDir) {
    return {
      configured: false,
      root: null,
      branch: null,
      dirty: false,
      modified: [] as Array<{ status: string; path: string }>,
      commits: [] as Array<{
        hash: string;
        shortHash: string;
        author: string;
        date: string;
        subject: string;
      }>,
      findings: null as string | null,
    };
  }

  const root = resolve(workspaceDir);
  let branch: string | null = null;
  let dirty = false;
  const modified: Array<{ status: string; path: string }> = [];
  const commits: Array<{
    hash: string;
    shortHash: string;
    author: string;
    date: string;
    subject: string;
  }> = [];

  try {
    const branchRes = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      timeout: 3000,
    });
    branch = branchRes.stdout.trim() || null;
  } catch {
    try {
      const symRes = await execFileAsync("git", ["symbolic-ref", "--short", "HEAD"], {
        cwd: root,
        timeout: 3000,
      });
      branch = symRes.stdout.trim() || null;
    } catch {
      branch = null;
    }
  }

  try {
    const statusRes = await execFileAsync("git", ["status", "--porcelain"], {
      cwd: root,
      timeout: 3000,
    });
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      modified.push({
        status: line.slice(0, 2).trim() || "M",
        path: line.slice(3).trim(),
      });
    }
    dirty = modified.length > 0;
  } catch {
    // Not a git repo or git unavailable
  }

  try {
    const logRes = await execFileAsync(
      "git",
      ["log", "-n", "10", "--format=%H%x09%h%x09%an%x09%aI%x09%s"],
      { cwd: root, timeout: 3000 },
    );
    for (const line of logRes.stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [hash, shortHash, author, date, ...subjectParts] = line.split("\t");
      if (hash && shortHash) {
        commits.push({
          hash,
          shortHash,
          author: author ?? "",
          date: date ?? "",
          subject: subjectParts.join("\t"),
        });
      }
    }
  } catch {
    // Empty git history or not a git repo
  }

  let findings: string | null = null;
  const findingsPath = join(root, "notes", "findings.md");
  if (existsSync(findingsPath)) {
    try {
      findings = await readFile(findingsPath, "utf8");
    } catch {
      findings = null;
    }
  }

  return { configured: true, root, branch, dirty, modified, commits, findings };
}

async function readAuditEntries(auditFile: string | undefined, limit = 100) {
  if (!auditFile) return { entries: [], configured: false };
  if (!existsSync(auditFile)) return { entries: [], configured: true };
  try {
    const raw = await readFile(auditFile, "utf8");
    const parsed: unknown[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        parsed.push(JSON.parse(trimmed));
      } catch {
        // Ignore partial/malformed trailing line
      }
    }
    const capped = parsed.slice(-Math.max(1, Math.min(limit, 500))).reverse();
    return { entries: capped, configured: true };
  } catch {
    return { entries: [], configured: true };
  }
}

async function spawnAppSubprocess(
  appConfig: NonNullable<ServeHabitatOptions["app"]>,
  workspaceDir: string | undefined,
  env: Record<string, string>,
): Promise<{ child: ChildProcess; port: number; healthPath: string }> {
  const normalized =
    typeof appConfig === "string"
      ? { command: appConfig, args: [] as string[], port: undefined, cwd: undefined, healthPath: "/" }
      : {
          command: appConfig.command,
          args: appConfig.args ?? [],
          port: appConfig.port,
          cwd: appConfig.cwd,
          healthPath: appConfig.healthPath ?? "/",
        };

  const port = normalized.port ?? (await allocateFreePort());
  const baseCwd = workspaceDir ? resolve(workspaceDir) : process.cwd();
  const cwd = normalized.cwd ? resolve(baseCwd, normalized.cwd) : baseCwd;
  const childEnv = { ...env, PORT: String(port) };

  let child: ChildProcess;
  if (typeof appConfig === "string") {
    const candidatePath = resolve(cwd, normalized.command);
    if (existsSync(candidatePath)) {
      if (/\.(mjs|js|cjs)$/.test(candidatePath)) {
        child = spawn(process.execPath, [candidatePath], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
      } else {
        child = spawn(candidatePath, [], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
      }
    } else {
      child = spawn("/bin/sh", ["-c", normalized.command], { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    }
  } else {
    child = spawn(normalized.command, normalized.args, { cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  }

  return { child, port, healthPath: normalized.healthPath };
}

function proxyToApp(req: IncomingMessage, res: ServerResponse, appPort: number): void {
  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  headers.host = `127.0.0.1:${appPort}`;
  delete headers.connection;

  const upstream = httpRequest(
    {
      hostname: "127.0.0.1",
      port: appPort,
      path: req.url ?? "/",
      method: req.method ?? "GET",
      headers,
    },
    (upRes) => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    },
  );
  upstream.on("error", (err) => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: `App upstream unavailable: ${err.message}` });
    } else {
      res.end();
    }
  });
  req.pipe(upstream);
}

/**
 * Start the canonical self-contained Habitat HTTP server:
 * - `GET /health` & `GET /readyz`
 * - `GET /.well-known/agent-card.json` & `POST /a2a` (A2A 1.0 + `ui://` artifacts)
 * - `POST /ask` (timing-safe SHA-256 Bearer auth or explicit loopback)
 * - `/api/*` Host API (state, chat, beats, servers, skills/approve, apps/tools/call, workspace, audit, traces)
 * - `/shell/*` Umwelten Shell (`@umwelten/substrate/serve`)
 * - `/` redirect to `/shell/` or reverse-proxy to managed `app` subprocess (`$PORT`)
 */
export async function serveHabitat(
  options: ServeHabitatOptions = {},
): Promise<RunningHabitatServer> {
  const workspaceDir = options.workspaceDir ? resolve(options.workspaceDir) : undefined;
  let manifest = options.manifest;
  if (!manifest && workspaceDir && existsSync(join(workspaceDir, "habitat.json"))) {
    manifest = await loadHabitatManifest(workspaceDir);
  }

  const habitatId = options.id ?? options.habitat?.id ?? manifest?.id ?? "habitat";
  const habitatName = options.name ?? options.habitat?.name ?? manifest?.name ?? habitatId;
  const habitatDescription =
    options.description ??
    options.habitat?.description ??
    manifest?.description ??
    `Durable Habitat agent (${habitatId})`;

  const mycelUrl = options.mycelUrl ?? process.env.MYCEL_URL;
  const mycelApiKey = options.mycelApiKey ?? process.env.MYCEL_API_KEY;
  const auditFile =
    options.auditFile ??
    process.env.AUTH_PROXY_AUDIT_FILE ??
    process.env.HABITAT_AUDIT_FILE;

  const mcpEnabled = options.mcpSkills !== false;
  const approvals: SkillApprovalStore = options.approvalsPath
    ? new FileSkillApprovalStore(options.approvalsPath)
    : new MemorySkillApprovalStore();
  const host = new McpSkillHost({
    approvals,
    localSkillNames: () => options.localSkillNames ?? [],
  });
  const pending = new Map<string, PendingMcpSkillApproval>();
  const endpoints = new Map<string, ConnectedEndpoint>();

  const mcpExtension = mcpEnabled
    ? createMcpSkillsExtension({
        host,
        onApprovalRequested: (p) => pending.set(p.key, p),
        onApprovalSettled: (key) => pending.delete(key),
      })
    : undefined;

  let habitat = options.habitat;
  let modelRef: ModelRef | undefined;
  let defaultInstructions =
    options.instructions ?? manifest?.resolvedInstructions ?? manifest?.instructions;

  const dataDir = options.dataDir
    ? resolve(options.dataDir)
    : workspaceDir
      ? join(workspaceDir, "data")
      : undefined;
  const effectiveWorkDir = options.workDir
    ? resolve(options.workDir)
    : options.storage
      ? undefined
      : options.dataDir
        ? resolve(options.dataDir)
        : workspaceDir
          ? join(workspaceDir, "store")
          : undefined;

  if (!habitat) {
    const models = options.models ?? getPiModels();
    modelRef = await resolveModelOption(
      options.model,
      manifest,
      models,
      habitatId,
      mycelUrl,
      mycelApiKey,
    );

    let executionEnv: ExecutionEnv | "local" | undefined =
      options.env === "local"
        ? "local"
        : options.env && options.env !== "sandbox"
          ? options.env
          : undefined;

    if (!executionEnv && workspaceDir && (options.env === "sandbox" || options.sandbox !== false)) {
      const storeDir = effectiveWorkDir ?? join(workspaceDir, "store");
      if (dataDir) await mkdir(dataDir, { recursive: true });
      await mkdir(storeDir, { recursive: true });
      const databasePath = dataDir ? join(dataDir, "agent.sqlite") : undefined;
      const sandboxOpts = {
        workspaceDir,
        dataDir,
        readOnlyDirs: manifest?.readOnlyPaths ?? [],
        storeDir,
        habitatSqlitePath: join(storeDir, "habitat.sqlite"),
        databasePath,
      };
      const shellEnv = buildSandboxEnv(sandboxOpts);
      const scriptPath = join(storeDir, "sandbox-shell.sh");
      await writeFile(scriptPath, createSandboxedShellScript(sandboxOpts), "utf8");
      await chmod(scriptPath, 0o755);
      executionEnv = new NodeExecutionEnv({
        cwd: workspaceDir,
        shellPath: scriptPath,
        shellEnv,
      });
    } else if (!executionEnv && workspaceDir) {
      executionEnv = "local";
    }

    const extensions: Extension[] = [
      ...(mcpExtension ? [mcpExtension] : []),
      ...(options.extensions ?? []),
    ];

    habitat = await DurableHabitat.open(
      {
        id: habitatId,
        name: habitatName,
        description: habitatDescription,
        ...(effectiveWorkDir ? { workDir: effectiveWorkDir } : {}),
        ...(options.storage ? { storage: options.storage } : {}),
        models,
        ...(modelRef ? { model: modelRef } : {}),
        ...(defaultInstructions ? { instructions: defaultInstructions } : {}),
        ...(executionEnv ? { env: executionEnv } : {}),
        ...(workspaceDir ? { ownedRepoRoot: workspaceDir } : {}),
        ...(manifest?.readOnlyPaths?.length
          ? { mountedReadOnlyRoots: manifest.readOnlyPaths }
          : {}),
        ...(options.tools ? { tools: options.tools } : {}),
        extensions,
        ...(options.publicOrigin ? { publicOrigin: options.publicOrigin } : {}),
      },
      ctx,
    );
    habitat.harness.resume();
  } else {
    if (mcpExtension && !habitat.registry.snapshot().extension(mcpExtension.name)) {
      habitat.registry.install(mcpExtension);
    }
    habitat.harness.resume();
  }

  const rootConv = await habitat.root(ctx);
  if (!modelRef) {
    if (typeof options.model === "object") modelRef = options.model;
    else if (typeof options.model === "string") {
      const s = parseModelSpecString(options.model);
      modelRef = { provider: s.provider, modelId: s.name };
    } else if (typeof manifest?.model === "object") {
      modelRef = manifest.model;
    } else if (typeof manifest?.model === "string") {
      const s = parseModelSpecString(manifest.model);
      modelRef = { provider: s.provider, modelId: s.name };
    }
  }

  const beatLens = createBeatLens(habitat);
  const knownConversations = new Map<ConversationId, Conversation>([[rootConv.id, rootConv]]);
  let currentConv: Conversation = rootConv;
  let busy = false;
  let turn: RunningTurn | undefined;
  let lastError: string | undefined;
  let closing = false;

  async function resolveConversation(idParam?: unknown): Promise<Conversation> {
    if (idParam === undefined || idParam === null || idParam === "") return currentConv;
    const id = Number(idParam);
    if (!Number.isInteger(id) || id < 0) throw new Error(`Invalid conversationId: ${String(idParam)}`);
    const convId = id as ConversationId;
    const cached = knownConversations.get(convId);
    if (cached) return cached;
    const found = await habitat!.harness.conversation(convId, ctx);
    if (!found) throw new Error(`Conversation ${id} not found`);
    knownConversations.set(found.id, found);
    return found;
  }

  async function conversationSummary(conv: Conversation, activeId: number) {
    const page = await conv.entries({ order: "ascending" }, 20, undefined, ctx);
    let title = conv.id === rootConv.id ? "Main thread" : `Thread #${conv.id}`;
    for (const entry of page.items) {
      const msg = entry.model?.[0] as Message | undefined;
      if (UserEntry.is(entry) && msg?.role === "user") {
        const raw = textOf(msg.content).trim().replace(/\s+/g, " ");
        if (raw) {
          title = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
          break;
        }
      }
    }
    return { id: conv.id, title, active: conv.id === activeId };
  }

  async function connect(url: string, label?: string): Promise<ConnectedEndpoint> {
    const card = await discoverAgentEndpoint(url, { timeoutMs: 5000 });
    let chosen = label?.trim() || hostLabel(url);
    if (endpoints.has(chosen)) chosen = `${chosen}-${card.kind}`;
    if (endpoints.has(chosen)) throw new Error(`Label "${chosen}" is already in use.`);
    const endpoint: ConnectedEndpoint = { label: chosen, url, kind: card.kind, card };
    const attach = async (client: RemoteMcpClient) => {
      endpoint.client = client;
      endpoint.extension = bridgeMcpClientToExtension(client);
      habitat!.registry.install(endpoint.extension);
      await host.addServer(client);
    };
    if (card.kind === "mcp" && card.auth !== "oauth-required") {
      const client = new RemoteMcpClient({ serverUrl: url, label: chosen, interactiveAuth: false });
      await client.connect();
      await attach(client);
    } else if (card.auth === "oauth-required") {
      endpoint.auth = { status: "signing-in" };
      const client = new RemoteMcpClient({
        serverUrl: url,
        label: chosen,
        clientName: `umwelten ${habitatName}`,
        ...(options.oauthPort ? { oauthPort: options.oauthPort } : {}),
        ...(options.authDir ? { authStorePath: join(options.authDir, `${chosen}.json`) } : {}),
        onAuthorizationUrl: (authUrl) => {
          endpoint.auth = { status: "signing-in", url: authUrl.toString() };
        },
      });
      void client
        .connect()
        .then(async () => {
          if (endpoints.get(chosen) !== endpoint) return void client.disconnect();
          await attach(client);
          endpoint.auth = { status: "signed-in" };
        })
        .catch((error: unknown) => {
          endpoint.auth = undefined;
          endpoint.error = `Sign-in failed: ${error instanceof Error ? error.message : String(error)}`;
        });
    }
    endpoints.set(chosen, endpoint);
    return endpoint;
  }

  async function disconnect(label: string): Promise<void> {
    const endpoint = endpoints.get(label);
    if (!endpoint) return;
    endpoints.delete(label);
    if (endpoint.extension) habitat!.registry.uninstall(endpoint.extension);
    if (endpoint.client) {
      for (const a of await getActiveMcpSkills(habitat!.harness, currentConv.id, ctx)) {
        if (a.serverLabel === label) await deactivateMcpSkill(currentConv, a, ctx);
      }
      await host.removeServer(label);
      await endpoint.client.disconnect();
    }
  }

  // Connect manifest MCP servers if configured (non-fatal if an endpoint is temporarily down)
  for (const spec of manifest?.mcp ?? []) {
    const rawUrl = typeof spec === "string" ? spec : spec.url;
    const rawLabel = typeof spec === "string" ? undefined : spec.label;
    const eqIdx = typeof spec === "string" && spec.includes("=") && !/^https?:\/\//.test(spec.split("=")[0])
      ? spec.indexOf("=")
      : -1;
    const url = eqIdx >= 0 ? rawUrl.slice(eqIdx + 1) : rawUrl;
    const label = eqIdx >= 0 ? rawUrl.slice(0, eqIdx) : rawLabel;
    try {
      await connect(url, label);
    } catch (error) {
      const fallbackLabel = label?.trim() || hostLabel(url);
      endpoints.set(fallbackLabel, {
        label: fallbackLabel,
        url,
        kind: "mcp",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async function buildServersSnapshot(convId: ConversationId) {
    const active = mcpEnabled ? await getActiveMcpSkills(habitat!.harness, convId, ctx) : [];
    const servers = await Promise.all(
      [...endpoints.values()].map(async (e) => ({
        label: e.label,
        url: e.url,
        kind: e.kind,
        error: e.error,
        auth: e.auth,
        name: e.card?.name,
        version: e.card?.version,
        description: e.card?.description,
        protocolVersion: e.client?.protocolVersion,
        skillsSupported: e.client ? e.client.skills.supported : undefined,
        tools:
          e.client
            ?.getToolDescriptors()
            .map((t) => ({ name: t.name, description: t.description, visibility: mcpToolVisibility(t) })) ??
          [],
        skills: await Promise.all(
          host
            .list()
            .filter((r) => r.serverLabel === e.label)
            .map(async (r) => ({
              qualifiedName: r.qualifiedName,
              name: r.name,
              description: r.description,
              uri: r.uri,
              manifestHash: r.manifestHash,
              files: r.files,
              dynamic: r.dynamic,
              ignoredFields: Object.keys(r.ignoredFields),
              approved: await host.isApproved(r),
              active: active.some((a) => a.serverLabel === r.serverLabel && a.uri === r.uri),
            })),
        ),
        a2aSkills:
          e.kind === "a2a"
            ? (e.card?.capabilities ?? []).map((c) => ({
                id: c.id,
                name: c.name,
                description: c.description,
              }))
            : [],
      })),
    );
    return {
      servers,
      collisions: host.collisions(),
      pending: [...pending.values()],
      active,
    };
  }

  async function transcript(conv: Conversation) {
    const page = await conv.entries({ order: "ascending" }, 500, undefined, ctx);
    const messages: Array<Record<string, unknown>> = [];
    for (const entry of page.items) {
      const message = entry.model?.[0] as Message | undefined;
      if (!message) continue;
      if (UserEntry.is(entry) && message.role === "user") {
        messages.push({ role: "user", text: textOf(message.content) });
      } else if (AssistantEntry.is(entry) && message.role === "assistant") {
        const text = message.content
          .filter((b) => b.type === "text")
          .map((b) => (b as { text: string }).text)
          .join("\n");
        const calls = message.content
          .filter((b) => b.type === "toolCall")
          .map((b) => ({
            id: (b as { id: string }).id,
            name: (b as { name: string }).name,
            arguments: (b as { arguments: unknown }).arguments,
          }));
        if (text || calls.length) messages.push({ role: "assistant", text, calls });
      } else if (ToolResultEntry.is(entry) && message.role === "toolResult") {
        messages.push({
          role: "tool",
          toolName: message.toolName,
          callId: message.toolCallId,
          isError: message.isError,
          text: textOf(message.content),
          ui: (message.details as { uiResources?: unknown[] } | undefined)?.uiResources ?? [],
        });
      }
    }
    return messages;
  }

  const shellComponents =
    options.shell?.components ?? manifest?.shell?.components ?? [...DEFAULT_SHELL_COMPONENTS];
  const shellCustomDir = options.shell?.customDir ?? manifest?.shellCustomDir;
  const transpile: TranspileFn =
    options.shell?.transpile ??
    (async (source) =>
      (await transform(source, { loader: "ts", format: "esm", target: "es2022" })).code);

  const shellHandler = createShellHandler({
    prefix: "/shell",
    builtInComponents: shellComponents,
    customComponentsDir: shellCustomDir,
    extraEntries: options.shell?.extraEntries,
    transpile,
  });

  // Optional managed companion app subprocess
  const appSpec = options.app ?? manifest?.app;
  let managedApp: { child: ChildProcess; port: number; healthPath: string } | undefined;
  if (appSpec) {
    const appEnv = buildSandboxEnv({
      workspaceDir: workspaceDir ?? process.cwd(),
      dataDir,
      databasePath: dataDir ? join(dataDir, "agent.sqlite") : undefined,
      allowEnvKeys: manifest?.keys,
    });
    managedApp = await spawnAppSubprocess(appSpec, workspaceDir, appEnv);
  }

  const allowLoopback =
    options.allowUnauthenticatedLoopback ?? (options.bearerToken ? false : true);

  let publicBaseOrigin = options.publicOrigin?.replace(/\/$/, "") ?? "";
  let a2aHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;

  const httpServer: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    try {
      // 1. Health & Readiness
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          id: habitat!.id,
          name: habitat!.name,
        });
      }
      if (req.method === "GET" && pathname === "/readyz") {
        if (closing) return sendJson(res, 503, { ready: false, reason: "closing" });
        if (managedApp && managedApp.child.exitCode !== null) {
          return sendJson(res, 503, { ready: false, reason: "app_exited", exitCode: managedApp.child.exitCode });
        }
        return sendJson(res, 200, {
          ready: true,
          id: habitat!.id,
          ...(managedApp ? { appPort: managedApp.port } : {}),
        });
      }

      // 2. Programmatic /ask endpoint (Bearer SHA-256 or explicit loopback)
      if (req.method === "POST" && pathname === "/ask") {
        if (!isAuthorized(req, { bearerToken: options.bearerToken, allowUnauthenticatedLoopback: allowLoopback })) {
          return sendJson(res, 401, { error: "Authentication required." });
        }
        const body = await readJsonBody(req);
        const prompt =
          typeof body.prompt === "string"
            ? body.prompt
            : typeof body.message === "string"
              ? body.message
              : typeof body.text === "string"
                ? body.text
                : "";
        if (!prompt.trim()) {
          return sendJson(res, 400, { error: "prompt is required" });
        }
        const conv = await resolveConversation(body.conversationId);
        const result = await habitat!.ask(prompt, {
          conversation: conv,
          ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
        });
        return sendJson(res, 200, {
          text: result.text,
          answerEntryId: result.answerEntryId,
          conversationId: conv.id,
        });
      }

      // 3. Umwelten Shell (/shell/*)
      if (await shellHandler(req, res)) {
        return;
      }

      // 4. Host API (/api/*)
      if (pathname.startsWith("/api/")) {
        if (req.method === "GET" && pathname === "/api/state") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const [messages, srvState, conversations] = await Promise.all([
            transcript(conv),
            buildServersSnapshot(conv.id),
            Promise.all([...knownConversations.values()].map((c) => conversationSummary(c, conv.id))),
          ]);
          let beats: BeatView[] = [];
          let beatsError: string | undefined;
          try {
            beats = await beatLens.beats(conv, conv.id === currentConv.id ? turn : undefined);
          } catch (error) {
            beatsError = error instanceof Error ? error.message : String(error);
          }
          return sendJson(res, 200, {
            agent: {
              id: habitat!.id,
              name: habitat!.name,
              description: habitat!.description,
              url: publicBaseOrigin,
              agentCard: `${publicBaseOrigin}/.well-known/agent-card.json`,
            },
            model: modelRef ? `${modelRef.provider}/${modelRef.modelId}` : "default",
            conversationId: conv.id,
            conversations,
            busy,
            error: lastError,
            ...srvState,
            messages,
            ui: { beats: { lenses: beatLens.lenses } },
            beats,
            beatsError,
          });
        }

        if (req.method === "POST" && pathname === "/api/chat") {
          const body = await readJsonBody(req);
          const text =
            typeof body.text === "string"
              ? body.text
              : typeof body.prompt === "string"
                ? body.prompt
                : typeof body.message === "string"
                  ? body.message
                  : "";
          if (!text.trim()) return sendJson(res, 400, { error: "text is required" });
          const conv = await resolveConversation(body.conversationId);
          currentConv = conv;
          if (!busy) {
            turn = { beatsBefore: (await beatLens.beats(conv)).length, prompt: text };
          }
          busy = true;
          lastError = undefined;
          const sub = await conv.submit(
            { type: "input", content: text, whenBusy: "followUp" },
            ctx,
          );
          void sub
            .wait(ctx)
            .then(() => conv.waitForIdle(ctx))
            .catch((error: unknown) => {
              lastError = error instanceof Error ? error.message : String(error);
            })
            .finally(() => {
              busy = false;
              turn = undefined;
            });
          return sendJson(res, 202, { ok: true, conversationId: conv.id });
        }

        if (req.method === "POST" && pathname === "/api/chat/new") {
          if (busy || pending.size > 0) {
            return sendJson(res, 409, { error: "Finish or answer the current turn first." });
          }
          const created = await habitat!.harness.createConversation(
            {
              ownership: { kind: "ownerless" },
              agent: {
                ...(modelRef ? { model: modelRef } : {}),
                ...(defaultInstructions ? { instructions: defaultInstructions } : {}),
              },
            },
            ctx,
          );
          knownConversations.set(created.id, created);
          currentConv = created;
          lastError = undefined;
          return sendJson(res, 200, { conversationId: created.id });
        }

        if (req.method === "POST" && pathname === "/api/chat/select") {
          const body = await readJsonBody(req);
          const conv = await resolveConversation(body.conversationId);
          currentConv = conv;
          return sendJson(res, 200, { conversationId: conv.id });
        }

        if (req.method === "GET" && pathname === "/api/beats") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const beats = await beatLens.beats(conv, conv.id === currentConv.id ? turn : undefined);
          return sendJson(res, 200, {
            conversationId: conv.id,
            lenses: beatLens.lenses,
            beats,
          });
        }

        if (req.method === "POST" && pathname === "/api/beats/ask") {
          const body = await readJsonBody(req);
          const conv = await resolveConversation(body.conversationId);
          const { forkId } = await beatLens.ask(
            conv,
            conv.id === currentConv.id ? turn : undefined,
            String(body.answerEntryId ?? ""),
            {
              ...(typeof body.lens === "string" ? { lens: body.lens } : {}),
              ...(typeof body.question === "string" ? { question: body.question } : {}),
            },
          );
          return sendJson(res, 202, { forkId });
        }

        if (req.method === "GET" && pathname === "/api/servers") {
          return sendJson(res, 200, await buildServersSnapshot(currentConv.id));
        }

        if (req.method === "POST" && pathname === "/api/servers") {
          const body = await readJsonBody(req);
          if (typeof body.url !== "string" || !body.url.trim()) {
            return sendJson(res, 400, { error: "url is required" });
          }
          const e = await connect(body.url.trim(), typeof body.label === "string" ? body.label : undefined);
          return sendJson(res, 200, { label: e.label, kind: e.kind, auth: e.auth, error: e.error });
        }

        const serverMatch = pathname.match(/^\/api\/servers\/([^/]+)(\/refresh)?$/);
        if (serverMatch) {
          const label = decodeURIComponent(serverMatch[1]!);
          if (req.method === "DELETE") {
            await disconnect(label);
            return sendJson(res, 200, { ok: true });
          }
          if (req.method === "POST" && serverMatch[2]) {
            const e = endpoints.get(label);
            if (!e) return sendJson(res, 404, { error: `Unknown server "${label}"` });
            await e.client?.refreshTools();
            if (e.client) {
              e.extension = bridgeMcpClientToExtension(e.client);
              habitat!.registry.install(e.extension);
            }
            return sendJson(res, 200, await host.refresh(label));
          }
        }

        if (req.method === "POST" && pathname === "/api/skills/approve") {
          const body = await readJsonBody(req);
          const allow = body.allow !== false;
          if (typeof body.key === "string" && body.key) {
            const ask = pending.get(body.key);
            if (!ask) return sendJson(res, 404, { error: "No such pending approval" });
            const result = await answerMcpSkillApproval(habitat!.harness, ask, allow, ctx);
            pending.delete(body.key);
            return sendJson(res, 200, { result });
          }
          if (typeof body.serverLabel === "string" && typeof body.uri === "string") {
            const ref = { serverLabel: body.serverLabel, uri: body.uri };
            const matchingPending = [...pending.values()].find(
              (p) =>
                p.kind === "skill-load" &&
                p.skill?.serverLabel === ref.serverLabel &&
                p.skill?.uri === ref.uri,
            );
            if (matchingPending) {
              const result = await answerMcpSkillApproval(habitat!.harness, matchingPending, allow, ctx);
              pending.delete(matchingPending.key);
              return sendJson(res, 200, { result });
            }
            const rec = host.resolve(ref);
            if (allow) {
              await host.approve(rec, rec.manifestHash);
              return sendJson(res, 200, { approved: true, manifestHash: rec.manifestHash });
            } else {
              await host.revoke(ref);
              await deactivateMcpSkill(currentConv, ref, ctx);
              return sendJson(res, 200, { approved: false });
            }
          }
          return sendJson(res, 400, { error: "key or (serverLabel, uri) is required" });
        }

        const approvalMatch = pathname.match(/^\/api\/approvals\/([^/]+)$/);
        if (req.method === "POST" && approvalMatch) {
          const key = decodeURIComponent(approvalMatch[1]!);
          const ask = pending.get(key);
          if (!ask) return sendJson(res, 404, { error: "No such pending approval" });
          const body = await readJsonBody(req);
          const result = await answerMcpSkillApproval(habitat!.harness, ask, body.allow === true, ctx);
          pending.delete(key);
          return sendJson(res, 200, { result });
        }

        if (req.method === "POST" && pathname === "/api/skills/inspect") {
          const body = await readJsonBody(req);
          const rec = host.resolve({
            serverLabel: String(body.serverLabel),
            uri: String(body.uri),
          });
          return sendJson(res, 200, await host.inspect(rec, body.path ? String(body.path) : undefined));
        }

        if (req.method === "POST" && pathname === "/api/skills/revoke") {
          const body = await readJsonBody(req);
          const ref = { serverLabel: String(body.serverLabel), uri: String(body.uri) };
          await host.revoke(ref);
          await deactivateMcpSkill(currentConv, ref, ctx);
          return sendJson(res, 200, { ok: true });
        }

        if (req.method === "POST" && pathname === "/api/apps/tools/call") {
          const body = await readJsonBody(req);
          const endpoint = endpoints.get(String(body.server));
          if (!endpoint?.client) {
            return sendJson(res, 404, { error: `No connected MCP server "${String(body.server)}"` });
          }
          const args =
            body.arguments && typeof body.arguments === "object"
              ? (body.arguments as Record<string, unknown>)
              : {};
          return sendJson(res, 200, await endpoint.client.callToolForApp(String(body.name), args));
        }

        if (req.method === "GET" && pathname === "/api/workspace") {
          return sendJson(res, 200, await inspectWorkspace(workspaceDir));
        }

        if (req.method === "GET" && pathname === "/api/audit") {
          const limit = Number(url.searchParams.get("limit") ?? "100");
          return sendJson(
            res,
            200,
            await readAuditEntries(auditFile, Number.isFinite(limit) ? limit : 100),
          );
        }

        if (req.method === "GET" && pathname === "/api/traces") {
          if (!mycelUrl) {
            return sendJson(res, 200, { traces: [], available: false });
          }
          try {
            const target = new URL(`${mycelUrl.replace(/\/$/, "")}/api/traces`);
            target.searchParams.set("endUser", habitat!.id);
            const limit = url.searchParams.get("limit");
            if (limit) target.searchParams.set("limit", limit);
            const upstreamRes = await fetch(target, {
              headers: mycelApiKey ? { authorization: `Bearer ${mycelApiKey}` } : undefined,
              signal: AbortSignal.timeout(3000),
            });
            if (!upstreamRes.ok) {
              return sendJson(res, 200, { traces: [], available: false, status: upstreamRes.status });
            }
            const payload = (await upstreamRes.json()) as { traces?: unknown[] } | unknown[];
            const traces = Array.isArray(payload)
              ? payload
              : Array.isArray(payload?.traces)
                ? payload.traces
                : [];
            return sendJson(res, 200, { traces, available: true });
          } catch {
            return sendJson(res, 200, { traces: [], available: false });
          }
        }

        return sendJson(res, 404, { error: "Not found" });
      }

      // 5. A2A 1.0 (/.well-known/agent-card.json, /a2a, /a2a/ui/*)
      if (a2aHandler && (await a2aHandler(req, res))) {
        return;
      }

      // 6. Root & App Proxy
      if (managedApp) {
        return proxyToApp(req, res, managedApp.port);
      }
      if (req.method === "GET" && pathname === "/") {
        res.writeHead(302, { Location: "/shell/" });
        res.end();
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 400, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  });

  const bindHost = options.hostname ?? "127.0.0.1";
  const bindPort = options.port ?? 0;
  await new Promise<void>((resolveListen, rejectListen) => {
    httpServer.once("error", rejectListen);
    httpServer.listen(bindPort, bindHost, () => {
      httpServer.off("error", rejectListen);
      resolveListen();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : bindPort;
  const localUrl = `http://${bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost}:${actualPort}`;
  if (!publicBaseOrigin) publicBaseOrigin = localUrl;

  const surface = habitat.createA2ASurface({
    endpointUrl: `${publicBaseOrigin}/a2a`,
    uiResources: options.uiResources ?? true,
    bearerToken: options.bearerToken,
    allowUnauthenticatedLoopback: allowLoopback,
  });
  a2aHandler = surface.httpHandler;

  return {
    url: localUrl,
    port: actualPort,
    habitat,
    host,
    beatLens,
    manifest,
    httpServer,
    connect,
    disconnect,
    async close() {
      closing = true;
      for (const label of [...endpoints.keys()]) {
        await disconnect(label);
      }
      if (managedApp && managedApp.child.exitCode === null) {
        const child = managedApp.child;
        child.kill("SIGTERM");
        await new Promise<void>((resolveExit) => {
          const timer = setTimeout(() => {
            if (child.exitCode === null) child.kill("SIGKILL");
            resolveExit();
          }, 2000);
          timer.unref?.();
          child.once("exit", () => {
            clearTimeout(timer);
            resolveExit();
          });
        });
      }
      await surface.adapter.close();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
      await habitat!.close();
    },
  };
}
