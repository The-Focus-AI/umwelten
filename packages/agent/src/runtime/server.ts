import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, readFile, readlink, realpath, stat, writeFile } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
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
  resolveDefaultRuntimeModel,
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
  type ShellServeOptions,
  type TranspileFn,
} from "@umwelten/substrate/serve";
import { transform } from "esbuild";
import { DurableAgent } from "../durable/durable-agent.js";
import {
  bridgeMcpClientToExtension,
  bridgeUmweltenToolsToExtension,
} from "../durable/extensions.js";
import {
  answerMcpSkillApproval,
  createMcpSkillsExtension,
  deactivateMcpSkill,
  getActiveMcpSkills,
  type PendingMcpSkillApproval,
} from "../durable/mcp-skills.js";
import {
  createBeatLens,
  type BeatLens,
  type BeatView,
  type RunningTurn,
  type SessionIntrospectionView,
} from "./beats.js";
import { createClassifierBeatsHandler } from "./classifier-beats.js";
import { extractModelMessageThinking, observeLiveGeneration } from "./live.js";
import { loadAgentManifest, type ResolvedAgentManifest } from "./manifest.js";
import {
  createAgentMcpHandler,
  type AgentMcpServerOptions,
  type AgentMcpSurface,
} from "./mcp.js";
import { buildSandboxEnv, createSandboxedShellScript } from "./sandbox.js";
import {
  attachTerminalWebSocket,
  type AttachTerminalWebSocketOptions,
  type TerminalWebSocketHandler,
} from "./terminal.js";
import {
  MAX_CHAT_BODY_BYTES,
  buildMultimodalUserInput,
  createDiskAttachmentStore,
  extractUserMessageParts,
  ingestChatAttachments,
  parseChatAttachmentInputs,
  summarizeTurnPrompt,
  type ChatAttachmentView,
} from "./attachments.js";

const execFileAsync = promisify(execFile);
const ctx = BACKGROUND_CONTEXT;

const MAX_WORKSPACE_FILES = 1000;
const MAX_WORKSPACE_FILE_BYTES = 512 * 1024;
const WORKSPACE_SKIP_DIRS = new Set([".git", "node_modules"]);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export const DEFAULT_SHELL_COMPONENTS = [
  "workbench-layout",
  "chat",
  "classifier-beats",
  "connections",
  "workspace",
  "terminal",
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

export interface ServeAgentOptions {
  /** Pre-opened `DurableAgent`. If omitted, `serveAgent` opens one from options/`agent.json`. */
  agent?: DurableAgent;
  /** Workspace root directory (may contain `agent.json`, `notes/findings.md`, git repo). */
  workspaceDir?: string;
  /** Manifest filename when loading from `workspaceDir` (defaults to `"agent.json"`). */
  manifestFile?: string;
  /** Pre-loaded manifest (skips reading `agent.json` if supplied). */
  manifest?: ResolvedAgentManifest;
  /** Agent id (overrides manifest id). */
  id?: string;
  /** Display name (overrides manifest name). */
  name?: string;
  /** Description (overrides manifest description). */
  description?: string;
  /** Directory storing `agent.sqlite` (defaults to `dataDir` or `<workspaceDir>/store`). */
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
  /** Optional System 1 classifier model (`provider:model`) for Classifier Beats. */
  decisionModel?: string;
  /** Optional cheap/fast model spec for automatic intent-based thread titling. */
  titleModel?: string;
  /** Optional Mycel Exchange base URL for `/v1/decisions` beat classification and `mycel:*` auto-titling. */
  mycelUrl?: string;
  /** Optional Mycel API key (or placeholder when routing via zero-key auth-proxy). */
  mycelApiKey?: string;
  /** Optional proxy-aware `fetch` used for Mycel classifier/title requests. */
  mycelFetch?: typeof fetch;
  /** Optional dynamic headers attached to Mycel classifier/title requests. */
  getMycelHeaders?: () => Record<string, string>;
  /** Additional tools registered on the agent when `serveAgent` opens it. */
  tools?: Record<string, UmweltenTool>;
  /** Additional pi-durable extensions when `serveAgent` opens it. */
  extensions?: Extension[];
  /** Execution environment for coding tools (`"sandbox"`, `"local"`, or custom `ExecutionEnv`). */
  env?: ExecutionEnv | "local" | "sandbox";
  /** Enable bubblewrap / sandboxed shell wrapper on `NodeExecutionEnv` (default true when `workspaceDir` is set). */
  sandbox?: boolean;
  /** Disallow workspace file writes and git commit/push mutations via `/api/workspace/*`. */
  readOnlyWorkspace?: boolean;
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
  /** Additional host env var names to pass through into sandboxed shells and companion apps. */
  sandboxAllowEnvKeys?: string[];
  /** Interactive `/api/terminal` WebSocket config (`false` to disable; defaults to enabled when `workspaceDir` is set). */
  terminal?: boolean | Partial<AttachTerminalWebSocketOptions>;
  /** Expose Streamable HTTP `/mcp` server endpoint (default `true`). */
  mcpServer?: boolean | AgentMcpServerOptions;
  /** Custom `/api/*` handler checked before returning 404. Return true if handled. */
  extraApiHandler?: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    url: URL,
  ) => Promise<boolean>;
  /** Custom top-level handler (outside `/api/*`, e.g. `/mcp`) checked after A2A and before app proxy/404. Return true if handled. */
  extraHandler?: (
    req: IncomingMessage,
    res: ServerResponse,
    pathname: string,
    url: URL,
  ) => Promise<boolean>;
  /** Custom HTTP `upgrade` handler (e.g. WebSocket `/api/terminal`). Return true if handled. */
  onUpgrade?: (
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => boolean | Promise<boolean>;
  /** Shell configuration overriding `agent.json`'s `shell`. */
  shell?: {
    layout?: ShellServeOptions["layout"];
    panels?: BuiltInComponentRef[];
    components?: BuiltInComponentRef[];
    componentsDir?: string;
    customDir?: string;
    extraEntries?: ShellServeOptions["extraEntries"];
    theme?: ShellServeOptions["theme"];
    designMd?: string;
    brand?: string;
    title?: string;
    faviconHref?: string;
    bodyClass?: string;
    activeClass?: string;
    zeroFlash?: ShellServeOptions["zeroFlash"];
    transpile?: TranspileFn;
    transformEntries?: ShellServeOptions["transformEntries"];
    transformHtml?: ShellServeOptions["transformHtml"];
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
  /**
   * Dedicated loopback port allocated for the agent's public frontend access point
   * (`$HABITAT_PUBLIC_PORT`). Pass `"auto"` to allocate a free port, or a specific port.
   * When nothing is listening on this port, `/` redirects to `/shell/`; when the agent
   * binds any HTTP server to `127.0.0.1:$HABITAT_PUBLIC_PORT`, `/` proxies to it transparently.
   */
  publicPort?: number | "auto";
  /**
   * Programmatic MCP endpoints to connect at startup (e.g. a trusted Hub skills server).
   * Supports custom HTTP headers (such as Bearer auth) and `trusted: true` to auto-approve
   * org skills without third-party approval gates.
   */
  mcpEndpoints?: Array<{
    label?: string;
    url: string;
    headers?: Record<string, string>;
    trusted?: boolean;
  }>;
}

export interface ConnectEndpointOptions {
  headers?: Record<string, string>;
  trusted?: boolean;
}

export type ThreadTitleSource = "auto" | "user" | "agent";

export interface ThreadMetadataRecord {
  conversationId: number;
  threadKey?: string;
  title?: string;
  titleSource?: ThreadTitleSource;
  source?: string;
  externalUrl?: string;
  author?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SetThreadTitleResult {
  conversationId: number;
  title: string;
  titleSource: ThreadTitleSource;
  updated: boolean;
}

export interface RunningAgentServer {
  url: string;
  port: number;
  /** Allocated loopback port (`$HABITAT_PUBLIC_PORT`) if `publicPort` or `app` is configured. */
  publicPort?: number;
  mcpUrl?: string;
  agent: DurableAgent;
  host: McpSkillHost;
  beatLens: BeatLens;
  manifest?: ResolvedAgentManifest;
  model?: ModelRef;
  httpServer: Server;
  server: Server;
  setThreadTitle(
    conversationId: number | string | undefined,
    title: string,
    opts?: { source?: ThreadTitleSource },
  ): Promise<SetThreadTitleResult>;
  connect(url: string, label?: string, opts?: ConnectEndpointOptions): Promise<ConnectedEndpoint>;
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

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 4 * 1024 * 1024,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Buffer);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(buf);
  }
  const body = Buffer.concat(chunks).toString("utf8").trim();
  return body ? (JSON.parse(body) as Record<string, unknown>) : {};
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

function resolveModelOption(
  rawModel: ModelRef | string | undefined,
  manifest: ResolvedAgentManifest | undefined,
): ModelRef | undefined {
  let candidate = rawModel ?? manifest?.model;
  if (!candidate && manifest?.defaultProvider && manifest?.defaultModel) {
    candidate = { provider: manifest.defaultProvider, modelId: manifest.defaultModel };
  }
  if (!candidate) return undefined;

  if (typeof candidate !== "string") {
    return candidate;
  }

  const spec = parseModelSpecString(candidate);
  return { provider: spec.provider, modelId: spec.name };
}

function isWithinRealRoot(candidate: string, realRoot: string): boolean {
  return candidate === realRoot || candidate.startsWith(`${realRoot}${sep}`);
}

/**
 * Strictly jail a relative workspace path inside `workspaceDir`.
 * Rejects empty/absolute paths, `..` traversal, null bytes, symlinks
 * escaping `realRoot` (including dangling symlinks), and optionally `.git/` writes.
 */
async function resolveJailedWorkspacePath(
  workspaceDir: string,
  rawRelPath: string,
  options: { forbidGit?: boolean; allowRoot?: boolean } = {},
): Promise<{ realRoot: string; targetPath: string; relPath: string }> {
  if (!rawRelPath || typeof rawRelPath !== "string") {
    throw new HttpError(400, "path is required");
  }
  if (rawRelPath.includes("\0")) {
    throw new HttpError(403, "Invalid path");
  }
  if (isAbsolute(rawRelPath)) {
    throw new HttpError(403, "Absolute paths are not allowed");
  }
  const normalizedSegments = rawRelPath.replace(/\\/g, "/").split("/");
  if (normalizedSegments.some((seg) => seg === "..")) {
    throw new HttpError(403, "Path traversal is not allowed");
  }

  const realRoot = await realpath(resolve(workspaceDir));
  const targetPath = resolve(realRoot, rawRelPath);
  if (!options.allowRoot && targetPath === realRoot) {
    throw new HttpError(400, "path must point to a file inside the workspace");
  }
  if (!isWithinRealRoot(targetPath, realRoot)) {
    throw new HttpError(403, "Path escapes workspace root");
  }

  const relPosix = relative(realRoot, targetPath).split(sep).join("/");
  const relSegments = relPosix ? relPosix.split("/") : [];
  if (options.forbidGit && relSegments[0] === ".git") {
    throw new HttpError(403, "Access inside .git/ is forbidden");
  }

  // Verify every existing path component (and any symlink target) stays inside realRoot.
  let cur = realRoot;
  for (const segment of relSegments) {
    cur = join(cur, segment);
    let lst;
    try {
      lst = await lstat(cur);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        break;
      }
      throw err;
    }
    if (lst.isSymbolicLink()) {
      let resolvedLink: string;
      try {
        resolvedLink = await realpath(cur);
      } catch {
        const rawLink = await readlink(cur);
        resolvedLink = resolve(dirname(cur), rawLink);
      }
      if (!isWithinRealRoot(resolvedLink, realRoot)) {
        throw new HttpError(403, "Symlink escapes workspace root");
      }
    }
  }

  return { realRoot, targetPath, relPath: relPosix };
}

async function listWorkspaceFiles(workspaceDir: string | undefined) {
  if (!workspaceDir) {
    return { configured: false, root: null as string | null, files: [] as Array<{ path: string; size: number }> };
  }
  const root = resolve(workspaceDir);
  const realRoot = await realpath(root);
  const files: Array<{ path: string; size: number }> = [];

  async function walk(dir: string): Promise<void> {
    if (files.length >= MAX_WORKSPACE_FILES) return;
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_WORKSPACE_FILES) break;
      if (WORKSPACE_SKIP_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
      } else if (entry.isFile()) {
        try {
          const st = await stat(abs);
          const rel = relative(realRoot, abs).split(sep).join("/");
          files.push({ path: rel, size: st.size });
        } catch {
          // Skip files that disappeared mid-walk
        }
      }
    }
  }

  await walk(realRoot);
  return { configured: true, root, files };
}

async function readWorkspaceFile(workspaceDir: string | undefined, relPath: string) {
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const { realRoot, targetPath, relPath: normalized } = await resolveJailedWorkspacePath(workspaceDir, relPath);
  let st;
  try {
    const resolvedReal = await realpath(targetPath);
    if (!isWithinRealRoot(resolvedReal, realRoot)) {
      throw new HttpError(403, "Symlink escapes workspace root");
    }
    st = await stat(resolvedReal);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      throw new HttpError(404, `File not found: ${normalized}`);
    }
    throw err;
  }
  if (!st.isFile()) {
    throw new HttpError(400, `Not a regular file: ${normalized}`);
  }
  if (st.size > MAX_WORKSPACE_FILE_BYTES) {
    throw new HttpError(413, `File exceeds ${MAX_WORKSPACE_FILE_BYTES} bytes limit`);
  }
  const content = await readFile(targetPath, "utf8");
  return { path: normalized, content };
}

async function writeWorkspaceFile(
  workspaceDir: string | undefined,
  relPath: string,
  content: string,
  readOnlyWorkspace: boolean,
) {
  if (readOnlyWorkspace) {
    throw new HttpError(403, "Workspace is read-only");
  }
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const { targetPath, relPath: normalized } = await resolveJailedWorkspacePath(workspaceDir, relPath, {
    forbidGit: true,
  });
  await mkdir(dirname(targetPath), { recursive: true });
  await writeFile(targetPath, content, "utf8");
  return { ok: true, path: normalized, size: Buffer.byteLength(content, "utf8") };
}

async function getWorkspaceGitDiff(workspaceDir: string | undefined): Promise<{ diff: string }> {
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const root = resolve(workspaceDir);
  try {
    const [staged, unstaged] = await Promise.all([
      execFileAsync("git", ["diff", "--cached"], { cwd: root, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }),
      execFileAsync("git", ["diff"], { cwd: root, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }),
    ]);
    const diff = [staged.stdout.trimEnd(), unstaged.stdout.trimEnd()].filter(Boolean).join("\n");
    return { diff };
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : String(err));
  }
}

async function commitWorkspaceGit(
  workspaceDir: string | undefined,
  message: string | undefined,
  readOnlyWorkspace: boolean,
) {
  if (readOnlyWorkspace) {
    throw new HttpError(403, "Workspace is read-only");
  }
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const root = resolve(workspaceDir);
  const commitMessage = message?.trim() || "Update workspace";
  try {
    await execFileAsync("git", ["add", "-A"], { cwd: root, timeout: 10_000 });
    const res = await execFileAsync("git", ["commit", "-m", commitMessage], {
      cwd: root,
      timeout: 10_000,
    });
    const rev = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      timeout: 3000,
    });
    return {
      ok: true,
      hash: rev.stdout.trim(),
      message: commitMessage,
      output: res.stdout.trim(),
    };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new HttpError(400, e.stderr?.trim() || e.stdout?.trim() || e.message || "git commit failed");
  }
}

async function pushWorkspaceGit(
  workspaceDir: string | undefined,
  readOnlyWorkspace: boolean,
) {
  if (readOnlyWorkspace) {
    throw new HttpError(403, "Workspace is read-only");
  }
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const root = resolve(workspaceDir);
  try {
    const branchRes = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      timeout: 3000,
    });
    const branch = branchRes.stdout.trim();
    const pushRes = await execFileAsync("git", ["push", "-u", "origin", branch], {
      cwd: root,
      env: process.env,
      timeout: 30_000,
    });
    return {
      ok: true,
      branch,
      output: [pushRes.stdout, pushRes.stderr].filter(Boolean).join("\n").trim(),
    };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new HttpError(400, e.stderr?.trim() || e.stdout?.trim() || e.message || "git push failed");
  }
}

interface ParsedGitHostRepo {
  provider: "github" | "gitlab" | "other";
  host: string;
  owner: string;
  repo: string;
  webUrl: string;
}

function parseGitRemoteRepo(remoteUrl: string | null | undefined): ParsedGitHostRepo | null {
  const raw = remoteUrl?.trim();
  if (!raw) return null;
  let host = "";
  let pathPart = "";

  const sshShorthand = raw.match(/^(?:[^@]+@)?([A-Za-z0-9.-]+):([^/].*)$/);
  if (sshShorthand && !raw.includes("://")) {
    host = sshShorthand[1].toLowerCase();
    pathPart = sshShorthand[2];
  } else {
    try {
      const u = new URL(raw);
      if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "ssh:" || u.protocol === "git:") {
        host = u.hostname.toLowerCase();
        pathPart = u.pathname.replace(/^\/+/, "");
      }
    } catch {
      return null;
    }
  }

  pathPart = pathPart.replace(/\.git$/i, "").replace(/\/+$/, "");
  const segs = pathPart.split("/").filter(Boolean);
  if (!host || segs.length < 2) return null;
  const owner = segs[0];
  const repo = segs.slice(1).join("/");
  const provider =
    host === "github.com"
      ? "github"
      : host === "gitlab.com" || host.includes("gitlab")
        ? "gitlab"
        : "other";
  return {
    provider,
    host,
    owner,
    repo,
    webUrl: `https://${host}/${owner}/${repo}`,
  };
}

export function deriveGitCompareUrl(
  remoteUrl: string | null | undefined,
  branch: string,
  baseBranch?: string,
): string | null {
  const parsed = parseGitRemoteRepo(remoteUrl);
  if (!parsed) return null;
  const encBranch = branch.split("/").map(encodeURIComponent).join("/");
  if (parsed.provider === "github") {
    if (baseBranch && baseBranch !== branch) {
      const encBase = baseBranch.split("/").map(encodeURIComponent).join("/");
      return `${parsed.webUrl}/compare/${encBase}...${encBranch}?expand=1`;
    }
    return `${parsed.webUrl}/compare/${encBranch}?expand=1`;
  }
  if (parsed.provider === "gitlab") {
    return `${parsed.webUrl}/-/merge_requests/new?merge_request[source_branch]=${encodeURIComponent(branch)}`;
  }
  return null;
}

function isForbiddenPromoteSecretPath(relPath: string): boolean {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\/+/, "");
  const base = norm.split("/").at(-1) ?? norm;
  if (/^\.env(\..+)?$/i.test(base) && !/^\.env\.(example|sample|template)$/i.test(base)) {
    return true;
  }
  if (/\.(pem|key|p12|pfx)$/i.test(base)) return true;
  if (/(^|\/)(secrets?|credentials?)(\/|$)/i.test(norm)) return true;
  if (/\.sqlite(-wal|-shm)?$/i.test(base)) return true;
  return false;
}

async function isExactWorkspaceGitRoot(root: string): Promise<boolean> {
  if (!existsSync(join(root, ".git"))) return false;
  try {
    const [realRoot, topRes] = await Promise.all([
      realpath(root),
      execFileAsync("git", ["rev-parse", "--show-toplevel"], { cwd: root, timeout: 3000 }),
    ]);
    const topReal = await realpath(topRes.stdout.trim());
    return topReal === realRoot;
  } catch {
    return false;
  }
}

async function pullWorkspaceGit(
  workspaceDir: string | undefined,
  readOnlyWorkspace: boolean,
) {
  if (readOnlyWorkspace) {
    throw new HttpError(403, "Workspace is read-only");
  }
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const root = resolve(workspaceDir);
  try {
    const pullRes = await execFileAsync("git", ["pull", "--ff-only"], {
      cwd: root,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      timeout: 30_000,
    });
    const rev = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: root,
      timeout: 3000,
    });
    return {
      ok: true,
      hash: rev.stdout.trim(),
      output: [pullRes.stdout, pullRes.stderr].filter(Boolean).join("\n").trim(),
    };
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new HttpError(400, e.stderr?.trim() || e.stdout?.trim() || e.message || "git pull --ff-only failed");
  }
}

interface PromoteWorkspaceGitOptions {
  branch?: string;
  message?: string;
  createPr?: boolean;
  title?: string;
  body?: string;
  base?: string;
}

async function promoteWorkspaceGit(
  workspaceDir: string | undefined,
  opts: PromoteWorkspaceGitOptions,
  readOnlyWorkspace: boolean,
) {
  if (readOnlyWorkspace) {
    throw new HttpError(403, "Workspace is read-only");
  }
  if (!workspaceDir) {
    throw new HttpError(400, "No workspace directory configured");
  }
  const root = resolve(workspaceDir);
  if (!(await isExactWorkspaceGitRoot(root))) {
    throw new HttpError(400, "Workspace directory is not an initialized Git repository");
  }

  let currentBranch: string;
  try {
    const br = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      timeout: 3000,
    });
    currentBranch = br.stdout.trim();
  } catch {
    currentBranch = "";
  }

  const requestedBranch = opts.branch?.trim();
  const targetBranch = requestedBranch || currentBranch;
  if (!targetBranch || ["main", "master", "HEAD"].includes(targetBranch)) {
    throw new HttpError(
      400,
      `Refusing to promote directly onto protected branch "${targetBranch || "main"}"; specify a feature branch name (e.g. feat/update)`,
      "PROMOTE_BLOCKED",
    );
  }

  try {
    await execFileAsync("git", ["check-ref-format", "--branch", targetBranch], {
      cwd: root,
      timeout: 3000,
    });
  } catch {
    throw new HttpError(400, `Invalid Git branch name "${targetBranch}"`, "PROMOTE_BLOCKED");
  }

  if (targetBranch !== currentBranch) {
    await execFileAsync("git", ["checkout", "-B", targetBranch], {
      cwd: root,
      timeout: 5000,
    });
  }

  const statusRes = await execFileAsync("git", ["status", "--porcelain"], {
    cwd: root,
    timeout: 5000,
  });
  const eligiblePaths: string[] = [];
  const skippedFiles: string[] = [];
  for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    let filePath = rawLine.slice(3).trim();
    const arrowIdx = filePath.indexOf(" -> ");
    if (arrowIdx >= 0) filePath = filePath.slice(arrowIdx + 4).trim();
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1);
    }
    if (!filePath) continue;
    if (isForbiddenPromoteSecretPath(filePath)) {
      skippedFiles.push(filePath);
    } else {
      eligiblePaths.push(filePath);
    }
  }

  const commitMessage = opts.message?.trim() || `feat: promote ${targetBranch}`;
  if (eligiblePaths.length > 0) {
    await execFileAsync("git", ["add", "--", ...eligiblePaths], {
      cwd: root,
      timeout: 10_000,
    });
    const stagedCheck = await execFileAsync("git", ["diff", "--cached", "--name-only"], {
      cwd: root,
      timeout: 5000,
    });
    if (stagedCheck.stdout.trim().length > 0) {
      await execFileAsync(
        "git",
        [
          "-c",
          `user.name=${process.env.GIT_AUTHOR_NAME || "Habitat Agent"}`,
          "-c",
          `user.email=${process.env.GIT_AUTHOR_EMAIL || "habitat@thefocus.ai"}`,
          "commit",
          "-m",
          commitMessage,
        ],
        { cwd: root, timeout: 10_000 },
      );
    }
  }

  const revRes = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    timeout: 3000,
  });
  const commitSha = revRes.stdout.trim();

  let pushOutput: string;
  try {
    const pushRes = await execFileAsync(
      "git",
      ["push", "-u", "origin", `HEAD:refs/heads/${targetBranch}`],
      {
        cwd: root,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        timeout: 30_000,
      },
    );
    pushOutput = [pushRes.stdout, pushRes.stderr].filter(Boolean).join("\n").trim();
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message?: string };
    throw new HttpError(400, e.stderr?.trim() || e.stdout?.trim() || e.message || "git push failed");
  }

  let remoteUrl: string | null;
  try {
    const rem = await execFileAsync("git", ["config", "--get", "remote.origin.url"], {
      cwd: root,
      timeout: 3000,
    });
    remoteUrl = rem.stdout.trim() || null;
  } catch {
    remoteUrl = null;
  }

  const baseBranch = opts.base?.trim() || "main";
  const compareUrl = deriveGitCompareUrl(remoteUrl, targetBranch, baseBranch);
  const parsedRepo = parseGitRemoteRepo(remoteUrl);

  let prUrl: string | undefined;
  let prNumber: number | undefined;
  let prError: string | undefined;

  if (opts.createPr && parsedRepo?.provider === "github") {
    const apiBase = (process.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      "content-type": "application/json",
      "user-agent": "umwelten-agent-workspace",
      "x-github-api-version": "2022-11-28",
      authorization: `Bearer ${process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "gaia-gateway"}`,
    };
    try {
      const prRes = await fetch(`${apiBase}/repos/${parsedRepo.owner}/${parsedRepo.repo}/pulls`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          title: opts.title?.trim() || commitMessage,
          head: targetBranch,
          base: baseBranch,
          body: opts.body ?? `Promoted branch \`${targetBranch}\` (\`${commitSha.slice(0, 7)}\`).`,
        }),
      });
      if (prRes.ok) {
        const prData = (await prRes.json()) as { html_url?: string; number?: number };
        prUrl = prData.html_url;
        prNumber = prData.number;
      } else if (prRes.status === 422) {
        const existingRes = await fetch(
          `${apiBase}/repos/${parsedRepo.owner}/${parsedRepo.repo}/pulls?state=open&head=${encodeURIComponent(`${parsedRepo.owner}:${targetBranch}`)}`,
          { headers },
        );
        if (existingRes.ok) {
          const list = (await existingRes.json()) as Array<{ html_url?: string; number?: number }>;
          if (list[0]?.html_url) {
            prUrl = list[0].html_url;
            prNumber = list[0].number;
          }
        }
      } else {
        const errBody = await prRes.text().catch(() => "");
        prError = `GitHub PR API returned ${prRes.status}${errBody ? `: ${errBody.slice(0, 180)}` : ""}`;
      }
    } catch (err) {
      prError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: true,
    branch: targetBranch,
    commitSha,
    shortHash: commitSha.slice(0, 7),
    compareUrl,
    ...(prUrl ? { prUrl } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    ...(prError ? { prError } : {}),
    ...(skippedFiles.length > 0 ? { skippedFiles } : {}),
    output: pushOutput,
  };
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
  const isOwnGitRepo = await isExactWorkspaceGitRoot(root);
  let branch: string | null = null;
  let remoteUrl: string | null = null;
  let repoWebUrl: string | null = null;
  let repoFullName: string | null = null;
  let compareUrl: string | null = null;
  let dirty = false;
  const modified: Array<{ status: string; path: string }> = [];
  const commits: Array<{
    hash: string;
    shortHash: string;
    author: string;
    date: string;
    subject: string;
  }> = [];

  if (isOwnGitRepo) {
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
      const remRes = await execFileAsync("git", ["config", "--get", "remote.origin.url"], {
        cwd: root,
        timeout: 3000,
      });
      remoteUrl = remRes.stdout.trim() || null;
      const parsed = parseGitRemoteRepo(remoteUrl);
      if (parsed) {
        repoWebUrl = parsed.webUrl;
        repoFullName = `${parsed.owner}/${parsed.repo}`;
        if (branch && branch !== "main" && branch !== "master" && branch !== "HEAD") {
          compareUrl = deriveGitCompareUrl(remoteUrl, branch, "main");
        }
      }
    } catch {
      // No origin remote configured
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

  return {
    configured: true,
    root,
    branch,
    remoteUrl,
    repoWebUrl,
    repoFullName,
    compareUrl,
    dirty,
    modified,
    commits,
    findings,
  };
}

async function spawnAppSubprocess(
  appConfig: NonNullable<ServeAgentOptions["app"]>,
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
 * Proxy HTTP traffic to a dynamically bound agent server on `127.0.0.1:<publicPort>`,
 * falling back cleanly (`onUnavailable`) when nothing is listening (`ECONNREFUSED`).
 */
function proxyToPublicPortOrFallback(
  req: IncomingMessage,
  res: ServerResponse,
  publicPort: number,
  onUnavailable: () => void,
): void {
  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  headers.host = `127.0.0.1:${publicPort}`;
  delete headers.connection;

  req.pause();
  let settled = false;
  const upstream = httpRequest(
    {
      hostname: "127.0.0.1",
      port: publicPort,
      path: req.url ?? "/",
      method: req.method ?? "GET",
      headers,
      agent: false,
    },
    (upRes) => {
      settled = true;
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    },
  );

  upstream.on("socket", (sock) => {
    const startPipe = () => {
      req.resume();
      req.pipe(upstream);
    };
    if (sock.connecting) {
      sock.once("connect", startPipe);
    } else {
      startPipe();
    }
  });

  upstream.on("error", (err: NodeJS.ErrnoException) => {
    if (settled) {
      if (!res.writableEnded) res.end();
      return;
    }
    settled = true;
    req.resume();
    if (!res.headersSent) {
      if (err.code === "ECONNREFUSED" || err.code === "ECONNRESET") {
        onUnavailable();
        return;
      }
      sendJson(res, 502, { error: `Public port upstream error: ${err.message}` });
    } else if (!res.writableEnded) {
      res.end();
    }
  });
}

/**
 * Start the canonical self-contained DurableAgent HTTP server:
 * - `GET /health` & `GET /readyz`
 * - `GET /.well-known/agent-card.json` & `POST /a2a` (A2A 1.0 + `ui://` artifacts)
 * - `POST /ask` (timing-safe SHA-256 Bearer auth or explicit loopback)
 * - `/api/*` Host API (state, chat, beats, servers, skills/approve, apps/tools/call, workspace, audit, traces)
 * - `/shell/*` Umwelten Shell (`@umwelten/substrate/serve`)
 * - `/` redirect to `/shell/` or reverse-proxy to managed `app` subprocess (`$PORT`) / live `$HABITAT_PUBLIC_PORT`
 */
export async function serveAgent(
  options: ServeAgentOptions = {},
): Promise<RunningAgentServer> {
  const workspaceDir = options.workspaceDir ? resolve(options.workspaceDir) : undefined;
  const manifestFile = options.manifestFile ?? "agent.json";
  let manifest = options.manifest;
  if (!manifest && workspaceDir && existsSync(join(workspaceDir, manifestFile))) {
    manifest = await loadAgentManifest(workspaceDir, { manifestFile });
  }

  const agentId = options.id ?? options.agent?.id ?? manifest?.id ?? "agent";
  const agentName = options.name ?? options.agent?.name ?? manifest?.name ?? agentId;
  const agentDescription =
    options.description ??
    options.agent?.description ??
    manifest?.description ??
    `Durable agent (${agentId})`;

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
  const trustedMcpServers = new Set<string>();

  const mcpExtension = mcpEnabled
    ? createMcpSkillsExtension({
        host,
        trustedServers: () => trustedMcpServers,
        onApprovalRequested: (p) => pending.set(p.key, p),
        onApprovalSettled: (key) => pending.delete(key),
      })
    : undefined;

  let agent = options.agent;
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

  const appSpec = options.app ?? manifest?.app;
  let allocatedPublicPort: number | undefined;
  if (!appSpec) {
    if (options.publicPort === "auto") {
      allocatedPublicPort = await allocateFreePort();
    } else if (typeof options.publicPort === "number" && options.publicPort > 0) {
      allocatedPublicPort = options.publicPort;
    }
  }

  const publicFrontendEnv: Record<string, string> = {
    HABITAT_ID: agentId,
    HABITAT_NAME: agentName,
    ...(options.publicOrigin
      ? { HABITAT_PUBLIC_URL: options.publicOrigin.replace(/\/$/, "") }
      : {}),
    ...(allocatedPublicPort ? { HABITAT_PUBLIC_PORT: String(allocatedPublicPort) } : {}),
  };

  if (!agent) {
    const models = options.models ?? getPiModels();
    modelRef = resolveModelOption(options.model, manifest);
    if (!options.models) {
      const resolved = await resolveDefaultRuntimeModel(models, {
        ...(modelRef ? { explicitModel: modelRef } : {}),
      });
      if (resolved) {
        modelRef = { provider: resolved.provider, modelId: resolved.modelId };
      }
    }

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
        agentSqlitePath: join(storeDir, "agent.sqlite"),
        databasePath,
        allowEnvKeys: Array.from(
          new Set([
            ...(options.sandboxAllowEnvKeys ?? []),
            "HABITAT_ID",
            "HABITAT_NAME",
            "HABITAT_PUBLIC_URL",
            "HABITAT_PUBLIC_PORT",
          ]),
        ),
        extraEnv: publicFrontendEnv,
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

    agent = await DurableAgent.open(
      {
        id: agentId,
        name: agentName,
        description: agentDescription,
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
    agent.harness.resume();
  } else {
    if (mcpExtension && !agent.registry.snapshot().extension(mcpExtension.name)) {
      agent.registry.install(mcpExtension);
    }
    if (options.tools && Object.keys(options.tools).length > 0) {
      const existingToolNames = new Set(
        agent.registry.snapshot().tools().map((entry) => entry.tool.name),
      );
      const extraTools: Record<string, UmweltenTool> = {};
      for (const [toolName, toolDef] of Object.entries(options.tools)) {
        if (!existingToolNames.has(toolName)) extraTools[toolName] = toolDef;
      }
      if (Object.keys(extraTools).length > 0) {
        agent.registry.install(
          bridgeUmweltenToolsToExtension("umwelten.server-tools", extraTools),
        );
      }
    }
    for (const ext of options.extensions ?? []) {
      if (!agent.registry.snapshot().extension(ext.name)) {
        agent.registry.install(ext);
      }
    }
    agent.harness.resume();
  }

  const rootConv = await agent.root(ctx);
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

  const beatLens = createBeatLens(agent, { workspaceDir });
  const knownConversations = new Map<ConversationId, Conversation>([[rootConv.id, rootConv]]);
  let currentConv: Conversation = rootConv;

  const threadMetaById = new Map<ConversationId, ThreadMetadataRecord>();
  const convIdByThreadKey = new Map<string, ConversationId>();
  const threadsStoreDir = effectiveWorkDir ?? dataDir;
  const threadsFilePath = threadsStoreDir ? join(threadsStoreDir, "threads.json") : undefined;

  async function persistThreadMetadata(): Promise<void> {
    if (!threadsFilePath) return;
    try {
      await mkdir(dirname(threadsFilePath), { recursive: true });
      const items = [...threadMetaById.values()].sort((a, b) => a.conversationId - b.conversationId);
      await writeFile(threadsFilePath, JSON.stringify({ threads: items }, null, 2), "utf8");
    } catch {
      // Non-fatal metadata persistence fallback
    }
  }

  if (threadsFilePath && existsSync(threadsFilePath)) {
    try {
      const parsed = JSON.parse(await readFile(threadsFilePath, "utf8")) as {
        threads?: ThreadMetadataRecord[];
      };
      for (const item of parsed.threads ?? []) {
        if (!Number.isInteger(item?.conversationId) || item.conversationId < 0) continue;
        const cid = item.conversationId as ConversationId;
        const found = await agent.harness.conversation(cid, ctx);
        if (!found) continue;
        knownConversations.set(found.id, found);
        threadMetaById.set(found.id, item);
        if (typeof item.threadKey === "string" && item.threadKey.trim()) {
          convIdByThreadKey.set(item.threadKey.trim(), found.id);
        }
      }
    } catch {
      // Ignore corrupt or legacy threads.json
    }
  }

  interface ConversationRunState {
    inFlight: number;
    turn?: RunningTurn;
    lastError?: string;
  }
  const convRuns = new Map<ConversationId, ConversationRunState>();
  function getRunState(id: ConversationId): ConversationRunState {
    let state = convRuns.get(id);
    if (!state) {
      state = { inFlight: 0 };
      convRuns.set(id, state);
    }
    return state;
  }
  function isConvBusy(id: ConversationId): boolean {
    return (convRuns.get(id)?.inFlight ?? 0) > 0;
  }
  let closing = false;

  async function resolveConversation(idParam?: unknown): Promise<Conversation> {
    if (idParam === undefined || idParam === null || idParam === "") return currentConv;
    const id = Number(idParam);
    if (!Number.isInteger(id) || id < 0) throw new Error(`Invalid conversationId: ${String(idParam)}`);
    const convId = id as ConversationId;
    const cached = knownConversations.get(convId);
    if (cached) return cached;
    const found = await agent!.harness.conversation(convId, ctx);
    if (!found) throw new Error(`Conversation ${id} not found`);
    knownConversations.set(found.id, found);
    return found;
  }

  async function recordThreadMetadata(
    convId: ConversationId,
    patch: {
      threadKey?: string;
      title?: string;
      titleSource?: ThreadTitleSource;
      source?: string;
      externalUrl?: string;
      author?: string;
    },
  ): Promise<ThreadMetadataRecord> {
    const now = new Date().toISOString();
    const prev = threadMetaById.get(convId);
    const cleanedKey = patch.threadKey?.trim() || prev?.threadKey;
    const rawIncomingTitle = patch.title?.trim().replace(/\s+/g, " ") || "";
    const incomingTitleSource: ThreadTitleSource | undefined = rawIncomingTitle
      ? (patch.titleSource ?? "user")
      : undefined;
    const lockedByNonAuto = Boolean(prev?.title && prev.titleSource !== "auto");
    let cleanedTitle = prev?.title;
    let cleanedTitleSource = prev?.titleSource;
    if (rawIncomingTitle) {
      if (incomingTitleSource === "auto" && lockedByNonAuto) {
        // Keep user/agent-assigned titles locked against automatic overwrites.
      } else {
        cleanedTitle = rawIncomingTitle.slice(0, 120);
        cleanedTitleSource = incomingTitleSource;
      }
    }
    const cleanedSource = patch.source?.trim() || prev?.source;
    const cleanedUrl = patch.externalUrl?.trim() || prev?.externalUrl;
    const cleanedAuthor = patch.author?.trim() || prev?.author;
    const next: ThreadMetadataRecord = {
      conversationId: convId,
      ...(cleanedKey ? { threadKey: cleanedKey } : {}),
      ...(cleanedTitle ? { title: cleanedTitle } : {}),
      ...(cleanedTitleSource ? { titleSource: cleanedTitleSource } : {}),
      ...(cleanedSource ? { source: cleanedSource } : {}),
      ...(cleanedUrl ? { externalUrl: cleanedUrl } : {}),
      ...(cleanedAuthor ? { author: cleanedAuthor } : {}),
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    threadMetaById.set(convId, next);
    if (cleanedKey) {
      convIdByThreadKey.set(cleanedKey, convId);
    }
    await persistThreadMetadata();
    return next;
  }

  async function setThreadTitle(
    conversationId: number | string | undefined,
    title: string,
    opts?: { source?: ThreadTitleSource },
  ): Promise<SetThreadTitleResult> {
    const normalized = String(title ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    if (!normalized) {
      throw new Error("title is required");
    }
    const conv = await resolveConversation(conversationId);
    const source: ThreadTitleSource = opts?.source ?? "user";
    const prev = threadMetaById.get(conv.id);
    if (source === "auto" && prev?.title && prev.titleSource !== "auto") {
      return {
        conversationId: conv.id,
        title: prev.title,
        titleSource: prev.titleSource ?? "user",
        updated: false,
      };
    }
    const next = await recordThreadMetadata(conv.id, {
      title: normalized,
      titleSource: source,
    });
    return {
      conversationId: conv.id,
      title: next.title ?? normalized,
      titleSource: next.titleSource ?? source,
      updated: prev?.title !== next.title || prev?.titleSource !== next.titleSource,
    };
  }

  async function resolveOrCreateThread(params: {
    conversationId?: unknown;
    threadKey?: string;
    title?: string;
    titleSource?: ThreadTitleSource;
    source?: string;
    externalUrl?: string;
    author?: string;
  }): Promise<{ conv: Conversation; createdNew: boolean; meta?: ThreadMetadataRecord }> {
    const rawKey = typeof params.threadKey === "string" ? params.threadKey.trim() : "";
    if (rawKey) {
      const existingId = convIdByThreadKey.get(rawKey);
      if (existingId !== undefined) {
        const existingConv = await resolveConversation(existingId);
        const meta = await recordThreadMetadata(existingConv.id, {
          threadKey: rawKey,
          title: params.title,
          ...(params.titleSource ? { titleSource: params.titleSource } : {}),
          source: params.source,
          externalUrl: params.externalUrl,
          author: params.author,
        });
        return { conv: existingConv, createdNew: false, meta };
      }
      const created = await agent!.harness.createConversation(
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
      const meta = await recordThreadMetadata(created.id, {
        threadKey: rawKey,
        title: params.title,
        ...(params.titleSource ? { titleSource: params.titleSource } : {}),
        source: params.source,
        externalUrl: params.externalUrl,
        author: params.author,
      });
      return { conv: created, createdNew: true, meta };
    }

    const conv = await resolveConversation(params.conversationId);
    let meta = threadMetaById.get(conv.id);
    if (params.title || params.source || params.externalUrl || params.author) {
      meta = await recordThreadMetadata(conv.id, {
        title: params.title,
        ...(params.titleSource ? { titleSource: params.titleSource } : {}),
        source: params.source,
        externalUrl: params.externalUrl,
        author: params.author,
      });
    }
    return { conv, createdNew: false, meta };
  }

  async function conversationSummary(conv: Conversation, activeId: number) {
    const meta = threadMetaById.get(conv.id);
    let title = meta?.title?.trim() || "";
    if (!title) {
      const page = await conv.entries({ order: "ascending" }, 20, undefined, ctx);
      title = conv.id === rootConv.id ? "Main thread" : `Thread #${conv.id}`;
      for (const entry of page.items) {
        const msg = entry.model?.[0] as Message | undefined;
        if (UserEntry.is(entry) && msg?.role === "user") {
          const raw = extractUserMessageParts(msg.content)
            .summaryText.trim()
            .replace(/\s+/g, " ");
          if (raw) {
            title = raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
            break;
          }
        }
      }
    }
    return {
      id: conv.id,
      title,
      ...(meta?.titleSource ? { titleSource: meta.titleSource } : {}),
      ...(meta?.threadKey ? { threadKey: meta.threadKey } : {}),
      ...(meta?.source ? { source: meta.source } : {}),
      ...(meta?.externalUrl ? { externalUrl: meta.externalUrl } : {}),
      ...(meta?.author ? { author: meta.author } : {}),
      ...(meta?.updatedAt ? { updatedAt: meta.updatedAt } : {}),
      active: conv.id === activeId,
      busy: isConvBusy(conv.id),
    };
  }

  function extractBearerToken(headers?: Record<string, string>): string | undefined {
    if (!headers) return undefined;
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === "authorization" && /^Bearer\s+/i.test(v)) {
        return v.replace(/^Bearer\s+/i, "").trim() || undefined;
      }
    }
    return undefined;
  }

  async function connect(
    url: string,
    label?: string,
    connectOpts?: ConnectEndpointOptions,
  ): Promise<ConnectedEndpoint> {
    const bearerToken = extractBearerToken(connectOpts?.headers);
    const card = await discoverAgentEndpoint(url, {
      timeoutMs: 5000,
      ...(bearerToken ? { bearerToken } : {}),
    });
    let chosen = label?.trim() || hostLabel(url);
    if (endpoints.has(chosen)) chosen = `${chosen}-${card.kind}`;
    if (endpoints.has(chosen)) throw new Error(`Label "${chosen}" is already in use.`);
    const endpoint: ConnectedEndpoint = { label: chosen, url, kind: card.kind, card };
    if (connectOpts?.trusted) {
      trustedMcpServers.add(chosen);
    }
    const attach = async (client: RemoteMcpClient) => {
      endpoint.client = client;
      endpoint.extension = bridgeMcpClientToExtension(client);
      agent!.registry.install(endpoint.extension);
      await host.addServer(client);
    };
    if (card.kind === "mcp" && card.auth !== "oauth-required") {
      const client = new RemoteMcpClient({
        serverUrl: url,
        label: chosen,
        interactiveAuth: false,
        ...(connectOpts?.headers ? { headers: connectOpts.headers } : {}),
      });
      await client.connect();
      await attach(client);
    } else if (card.auth === "oauth-required") {
      endpoint.auth = { status: "signing-in" };
      const client = new RemoteMcpClient({
        serverUrl: url,
        label: chosen,
        clientName: `umwelten ${agentName}`,
        ...(connectOpts?.headers ? { headers: connectOpts.headers } : {}),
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
    trustedMcpServers.delete(label);
    if (endpoint.extension) agent!.registry.uninstall(endpoint.extension);
    if (endpoint.client) {
      for (const a of await getActiveMcpSkills(agent!.harness, currentConv.id, ctx)) {
        if (a.serverLabel === label) await deactivateMcpSkill(currentConv, a, ctx);
      }
      await host.removeServer(label);
      await endpoint.client.disconnect();
    }
  }

  // Connect programmatic MCP endpoints (e.g. trusted Hub skills server)
  for (const spec of options.mcpEndpoints ?? []) {
    try {
      await connect(spec.url, spec.label, {
        ...(spec.headers ? { headers: spec.headers } : {}),
        ...(spec.trusted ? { trusted: spec.trusted } : {}),
      });
    } catch (error) {
      const fallbackLabel = spec.label?.trim() || hostLabel(spec.url);
      endpoints.set(fallbackLabel, {
        label: fallbackLabel,
        url: spec.url,
        kind: "mcp",
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Connect manifest MCP servers if configured (non-fatal if an endpoint is temporarily down)
  for (const spec of manifest?.mcp ?? []) {
    const rawUrl = typeof spec === "string" ? spec : spec.url;
    const rawLabel = typeof spec === "string" ? undefined : spec.label;
    const rawHeaders = typeof spec === "string" ? undefined : spec.headers;
    const eqIdx = typeof spec === "string" && spec.includes("=") && !/^https?:\/\//.test(spec.split("=")[0])
      ? spec.indexOf("=")
      : -1;
    const url = eqIdx >= 0 ? rawUrl.slice(eqIdx + 1) : rawUrl;
    const label = eqIdx >= 0 ? rawUrl.slice(0, eqIdx) : rawLabel;
    try {
      await connect(url, label, rawHeaders ? { headers: rawHeaders } : undefined);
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

  async function buildServersSnapshot(
    convId: ConversationId,
    snapshotOpts?: { filterPendingByConversation?: boolean },
  ) {
    const active = mcpEnabled ? await getActiveMcpSkills(agent!.harness, convId, ctx) : [];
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
    const pendingList = snapshotOpts?.filterPendingByConversation
      ? [...pending.values()].filter((p) => p.conversationId === convId)
      : [...pending.values()];
    return {
      servers,
      collisions: host.collisions(),
      pending: pendingList,
      active,
    };
  }

  function extractMessageUiResources(details: unknown): unknown[] {
    if (!details || typeof details !== "object") return [];
    const rec = details as { uiResources?: unknown[]; uri?: unknown };
    if (Array.isArray(rec.uiResources) && rec.uiResources.length > 0) {
      return rec.uiResources;
    }
    if (typeof rec.uri === "string" && rec.uri.startsWith("ui://")) {
      return [details];
    }
    return [];
  }

  async function transcript(conv: Conversation) {
    const messages: Array<Record<string, unknown>> = [];
    let cursor: Awaited<ReturnType<Conversation["entries"]>>["next"] = undefined;
    do {
      const page = await conv.entries({ order: "ascending" }, 500, cursor, ctx);
      for (const entry of page.items) {
        const message = entry.model?.[0] as Message | undefined;
        if (!message) continue;
        if (UserEntry.is(entry) && message.role === "user") {
          const parsedUser = extractUserMessageParts(message.content);
          messages.push({
            role: "user",
            text: parsedUser.text,
            ...(parsedUser.attachments.length > 0 ? { attachments: parsedUser.attachments } : {}),
          });
        } else if (AssistantEntry.is(entry) && message.role === "assistant") {
          const thinking = extractModelMessageThinking(message.content);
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
          if (text || thinking || calls.length) {
            messages.push({
              role: "assistant",
              text,
              ...(thinking ? { thinking } : {}),
              calls,
            });
          }
        } else if (ToolResultEntry.is(entry) && message.role === "toolResult") {
          messages.push({
            role: "tool",
            toolName: message.toolName,
            callId: message.toolCallId,
            isError: message.isError,
            text: textOf(message.content),
            ui: extractMessageUiResources(message.details),
          });
        }
      }
      cursor = page.next;
    } while (cursor);
    return messages;
  }

  const artifactsDir = join(
    dataDir ?? effectiveWorkDir ?? join(tmpdir(), `umw-artifacts-${agentId}`),
    "artifacts",
  );
  const attachmentsDir = join(
    dataDir ?? effectiveWorkDir ?? join(tmpdir(), `umw-attachments-${agentId}`),
    "attachments",
  );
  const attachmentStore = createDiskAttachmentStore(attachmentsDir);

  interface StoredUiResource {
    uri: string;
    mimeType: string;
    text?: string;
    blob?: string;
    toolName?: string;
    callId?: string;
  }

  async function findUiResources(conv: Conversation): Promise<StoredUiResource[]> {
    const out: StoredUiResource[] = [];
    for (const m of await transcript(conv)) {
      if (m.role !== "tool" || !Array.isArray(m.ui)) continue;
      for (const r of m.ui) {
        if (!r || typeof r !== "object") continue;
        const rec = r as Record<string, unknown>;
        if (typeof rec.uri !== "string" || !rec.uri) continue;
        out.push({
          uri: rec.uri,
          mimeType: typeof rec.mimeType === "string" ? rec.mimeType : "text/html",
          ...(typeof rec.text === "string" ? { text: rec.text } : {}),
          ...(typeof rec.blob === "string" ? { blob: rec.blob } : {}),
          ...(typeof m.toolName === "string" ? { toolName: m.toolName } : {}),
          ...(typeof m.callId === "string" ? { callId: m.callId } : {}),
        });
      }
    }
    return out;
  }

  function decodeUiResourceBody(r: StoredUiResource): string {
    if (typeof r.text === "string") return r.text;
    if (typeof r.blob === "string") return Buffer.from(r.blob, "base64").toString("utf8");
    return "";
  }

  const sseClosers = new Set<() => void>();
  const classifierBeatsHandler = createClassifierBeatsHandler({
    agentId,
    getDefaultConversationId: () => currentConv.id,
    getChatModel: () =>
      modelRef ? `${modelRef.provider}:${modelRef.modelId}` : "default",
    getTitleModel: () =>
      options.titleModel?.trim() ||
      (modelRef ? `${modelRef.provider}:${modelRef.modelId}` : undefined),
    onTitleGenerated: async (convId, title) => {
      await setThreadTitle(convId, title, { source: "auto" }).catch(() => {});
    },
    loadRawBeats: async (requestedConvId) => {
      const conv = await resolveConversation(requestedConvId);
      const runState = convRuns.get(conv.id);
      const beats = await beatLens.beats(conv, runState?.turn);
      return {
        conversationId: conv.id,
        busy: isConvBusy(conv.id),
        lastError: runState?.lastError,
        beats,
      };
    },
    decisionModel: options.decisionModel ?? process.env.UMWELTEN_CLASSIFIER_MODEL,
    mycelUrl: options.mycelUrl,
    mycelApiKey: options.mycelApiKey,
    fetch: options.mycelFetch,
    getMycelHeaders: options.getMycelHeaders,
    models: options.models ?? getPiModels(),
  });

  const explicitLayout = options.shell?.layout ?? manifest?.shell?.layout;
  const explicitPanels = options.shell?.panels ?? manifest?.shell?.panels;
  const explicitComponents = options.shell?.components ?? manifest?.shell?.components;
  const shellComponents =
    explicitComponents ??
    (explicitLayout === undefined && explicitPanels === undefined
      ? [...DEFAULT_SHELL_COMPONENTS]
      : undefined);
  const shellCustomDir = options.shell?.customDir ?? manifest?.shellCustomDir;
  const transpile: TranspileFn =
    options.shell?.transpile ??
    (async (source) =>
      (await transform(source, { loader: "ts", format: "esm", target: "es2022" })).code);

  const shellHandler = createShellHandler({
    prefix: "/shell",
    ...(explicitLayout !== undefined ? { layout: explicitLayout } : {}),
    ...(explicitPanels !== undefined ? { panels: explicitPanels } : {}),
    ...(shellComponents !== undefined ? { builtInComponents: shellComponents } : {}),
    ...(options.shell?.componentsDir ? { componentsDir: options.shell.componentsDir } : {}),
    customComponentsDir: shellCustomDir,
    extraEntries: options.shell?.extraEntries,
    ...(options.shell?.theme !== undefined || manifest?.shell?.theme !== undefined
      ? { theme: options.shell?.theme ?? manifest?.shell?.theme }
      : {}),
    ...(options.shell?.designMd !== undefined ? { designMd: options.shell.designMd } : {}),
    ...(options.shell?.brand !== undefined ? { brand: options.shell.brand } : {}),
    ...(options.shell?.title !== undefined ? { title: options.shell.title } : {}),
    ...(options.shell?.faviconHref !== undefined ? { faviconHref: options.shell.faviconHref } : {}),
    ...(options.shell?.bodyClass !== undefined ? { bodyClass: options.shell.bodyClass } : {}),
    ...(options.shell?.activeClass !== undefined ? { activeClass: options.shell.activeClass } : {}),
    ...(options.shell?.zeroFlash !== undefined ? { zeroFlash: options.shell.zeroFlash } : {}),
    transpile,
    ...(options.shell?.transformEntries
      ? { transformEntries: options.shell.transformEntries }
      : {}),
    ...(options.shell?.transformHtml ? { transformHtml: options.shell.transformHtml } : {}),
  });

  // Optional managed companion app subprocess
  let managedApp: { child: ChildProcess; port: number; healthPath: string } | undefined;
  if (appSpec) {
    const appEnv = buildSandboxEnv({
      workspaceDir: workspaceDir ?? process.cwd(),
      dataDir,
      databasePath: dataDir ? join(dataDir, "agent.sqlite") : undefined,
      allowEnvKeys: Array.from(
        new Set([
          ...(options.sandboxAllowEnvKeys ?? []),
          "HABITAT_ID",
          "HABITAT_NAME",
          "HABITAT_PUBLIC_URL",
          "HABITAT_PUBLIC_PORT",
        ]),
      ),
      extraEnv: publicFrontendEnv,
    });
    managedApp = await spawnAppSubprocess(appSpec, workspaceDir, appEnv);
  }
  const effectivePublicPort = managedApp?.port ?? allocatedPublicPort;
  const terminalPublicEnv: Record<string, string> = {
    ...publicFrontendEnv,
    ...(effectivePublicPort ? { HABITAT_PUBLIC_PORT: String(effectivePublicPort) } : {}),
  };

  const allowLoopback =
    options.allowUnauthenticatedLoopback ?? (options.bearerToken ? false : true);

  let terminalWs: TerminalWebSocketHandler | undefined;
  const terminalCfg = options.terminal;
  if (terminalCfg !== false && (workspaceDir || (typeof terminalCfg === "object" && terminalCfg.cwd))) {
    const termOpts = typeof terminalCfg === "object" ? terminalCfg : {};
    terminalWs = attachTerminalWebSocket({
      ...termOpts,
      cwd: termOpts.cwd ?? workspaceDir ?? process.cwd(),
      env: { ...terminalPublicEnv, ...termOpts.env },
      allowEnvKeys: Array.from(
        new Set([
          ...(termOpts.allowEnvKeys ?? []),
          "HABITAT_ID",
          "HABITAT_NAME",
          "HABITAT_PUBLIC_URL",
          "HABITAT_PUBLIC_PORT",
        ]),
      ),
    });
  }

  let mcpSurface: AgentMcpSurface | undefined;
  if (options.mcpServer !== false) {
    try {
      const mcpOpts = typeof options.mcpServer === "object" ? options.mcpServer : undefined;
      mcpSurface = await createAgentMcpHandler({
        getAgent: () => agent,
        tools: options.tools ?? {},
        skillsDirs: manifest?.skillsDirs,
        bearerToken: options.bearerToken,
        allowUnauthenticatedLoopback: allowLoopback,
        defaultName: agentName,
        defaultInstructions,
        options: mcpOpts,
      });
    } catch (err) {
      terminalWs?.close();
      throw err;
    }
  }

  let publicBaseOrigin = options.publicOrigin?.replace(/\/$/, "") ?? "";
  let a2aHandler: ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) | undefined;
  const readOnlyWorkspace = Boolean(options.readOnlyWorkspace);

  const httpServer: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = url.pathname;

    try {
      // 1. Health & Readiness
      if (req.method === "GET" && pathname === "/health") {
        return sendJson(res, 200, {
          status: "ok",
          id: agent!.id,
          name: agent!.name,
        });
      }
      if (req.method === "GET" && pathname === "/readyz") {
        if (closing) return sendJson(res, 503, { ready: false, reason: "closing" });
        if (managedApp && managedApp.child.exitCode !== null) {
          return sendJson(res, 503, { ready: false, reason: "app_exited", exitCode: managedApp.child.exitCode });
        }
        return sendJson(res, 200, {
          ready: true,
          id: agent!.id,
          ...(managedApp ? { appPort: managedApp.port } : {}),
        });
      }

      // 2. Programmatic /ask endpoint (Bearer SHA-256 or explicit loopback)
      if (req.method === "POST" && pathname === "/ask") {
        if (!isAuthorized(req, { bearerToken: options.bearerToken, allowUnauthenticatedLoopback: allowLoopback })) {
          return sendJson(res, 401, { error: "Authentication required." });
        }
        const body = await readJsonBody(req, MAX_CHAT_BODY_BYTES);
        const prompt =
          typeof body.prompt === "string"
            ? body.prompt
            : typeof body.message === "string"
              ? body.message
              : typeof body.text === "string"
                ? body.text
                : "";
        const attachmentInputs = parseChatAttachmentInputs(body.attachments);
        if (!prompt.trim() && attachmentInputs.length === 0) {
          return sendJson(res, 400, { error: "prompt or attachments is required" });
        }
        const ingestedAttachments =
          attachmentInputs.length > 0
            ? await ingestChatAttachments({
                inputs: attachmentInputs,
                store: attachmentStore,
                urlPrefix: "/api/attachments",
              })
            : [];
        const attachmentViews: ChatAttachmentView[] = ingestedAttachments.map((a) => ({
          id: a.id,
          kind: a.kind,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          url: a.url,
          ...(a.durationSec !== undefined ? { durationSec: a.durationSec } : {}),
          ...(a.transcript ? { transcript: a.transcript } : {}),
        }));
        const userContent = buildMultimodalUserInput({
          text: prompt,
          attachments: ingestedAttachments,
          includeDiskPaths: true,
        });
        const turnPrompt = summarizeTurnPrompt(prompt, attachmentViews);
        const rawTitle =
          typeof body.threadTitle === "string"
            ? body.threadTitle
            : typeof body.title === "string"
              ? body.title
              : undefined;
        const { conv, createdNew, meta } = await resolveOrCreateThread({
          conversationId: body.conversationId,
          threadKey: typeof body.threadKey === "string" ? body.threadKey : undefined,
          title: rawTitle,
          source: typeof body.source === "string" ? body.source : undefined,
          externalUrl: typeof body.externalUrl === "string" ? body.externalUrl : undefined,
          author: typeof body.author === "string" ? body.author : undefined,
        });
        if (body.select === true) {
          currentConv = conv;
        }
        const runState = getRunState(conv.id);
        if (runState.inFlight === 0) {
          runState.turn = { beatsBefore: (await beatLens.beats(conv)).length, prompt: turnPrompt };
        }
        runState.inFlight += 1;
        runState.lastError = undefined;

        if (body.async === true) {
          const sub = await conv.submit(
            {
              type: "input",
              content: userContent,
              whenBusy: "followUp",
              ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
            },
            ctx,
          );
          void sub
            .wait(ctx)
            .then(() => conv.waitForIdle(ctx))
            .catch((error: unknown) => {
              runState.lastError = error instanceof Error ? error.message : String(error);
            })
            .finally(() => {
              runState.inFlight = Math.max(0, runState.inFlight - 1);
              if (runState.inFlight === 0) {
                runState.turn = undefined;
              }
            });
          return sendJson(res, 202, {
            ok: true,
            queued: true,
            createdThread: createdNew,
            conversationId: conv.id,
            ...(attachmentViews.length > 0 ? { attachments: attachmentViews } : {}),
            ...(meta?.threadKey ? { threadKey: meta.threadKey } : {}),
            ...(meta?.title ? { title: meta.title } : {}),
          });
        }

        try {
          const result = await agent!.ask(userContent, {
            conversation: conv,
            ...(typeof body.requestId === "string" ? { requestId: body.requestId } : {}),
          });
          return sendJson(res, 200, {
            text: result.text,
            answerEntryId: result.answerEntryId,
            createdThread: createdNew,
            conversationId: conv.id,
            ...(attachmentViews.length > 0 ? { attachments: attachmentViews } : {}),
            ...(meta?.threadKey ? { threadKey: meta.threadKey } : {}),
            ...(meta?.title ? { title: meta.title } : {}),
          });
        } catch (error) {
          runState.lastError = error instanceof Error ? error.message : String(error);
          throw error;
        } finally {
          runState.inFlight = Math.max(0, runState.inFlight - 1);
          if (runState.inFlight === 0) {
            runState.turn = undefined;
          }
        }
      }

      // 3. Umwelten Shell (/shell/*)
      if (await shellHandler(req, res)) {
        return;
      }

      // 4. Host API (/api/*)
      if (pathname.startsWith("/api/")) {
        if (req.method === "GET" && pathname === "/api/state") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const runState = convRuns.get(conv.id);
          const [messages, srvState, conversations] = await Promise.all([
            transcript(conv),
            buildServersSnapshot(conv.id, { filterPendingByConversation: true }),
            Promise.all([...knownConversations.values()].map((c) => conversationSummary(c, conv.id))),
          ]);
          let beats: BeatView[] = [];
          let session: SessionIntrospectionView | undefined;
          let beatsError: string | undefined;
          try {
            const activeTurn = runState?.turn;
            beats = await beatLens.beats(conv, activeTurn);
            session = await beatLens.session(conv, activeTurn);
          } catch (error) {
            beatsError = error instanceof Error ? error.message : String(error);
          }
          return sendJson(res, 200, {
            agent: {
              id: agent!.id,
              name: agent!.name,
              description: agent!.description,
              url: publicBaseOrigin,
              agentCard: `${publicBaseOrigin}/.well-known/agent-card.json`,
            },
            model: modelRef ? `${modelRef.provider}/${modelRef.modelId}` : "default",
            conversationId: conv.id,
            conversations,
            busy: isConvBusy(conv.id),
            error: runState?.lastError,
            ...srvState,
            messages,
            ui: { beats: { lenses: beatLens.lenses, sessionLenses: beatLens.sessionLenses } },
            beats,
            session,
            beatsError,
          });
        }

        if (req.method === "POST" && pathname === "/api/chat") {
          const body = await readJsonBody(req, MAX_CHAT_BODY_BYTES);
          const text =
            typeof body.text === "string"
              ? body.text
              : typeof body.prompt === "string"
                ? body.prompt
                : typeof body.message === "string"
                  ? body.message
                  : "";
          const attachmentInputs = parseChatAttachmentInputs(body.attachments);
          if (!text.trim() && attachmentInputs.length === 0) {
            return sendJson(res, 400, { error: "text or attachments is required" });
          }
          const ingestedAttachments =
            attachmentInputs.length > 0
              ? await ingestChatAttachments({
                  inputs: attachmentInputs,
                  store: attachmentStore,
                  urlPrefix: "/api/attachments",
                })
              : [];
          const attachmentViews: ChatAttachmentView[] = ingestedAttachments.map((a) => ({
            id: a.id,
            kind: a.kind,
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            url: a.url,
            ...(a.durationSec !== undefined ? { durationSec: a.durationSec } : {}),
            ...(a.transcript ? { transcript: a.transcript } : {}),
          }));
          const userContent = buildMultimodalUserInput({
            text,
            attachments: ingestedAttachments,
            includeDiskPaths: true,
          });
          const turnPrompt = summarizeTurnPrompt(text, attachmentViews);
          const rawTitle =
            typeof body.threadTitle === "string"
              ? body.threadTitle
              : typeof body.title === "string"
                ? body.title
                : undefined;
          const rawTitleSource = body.titleSource;
          const parsedTitleSource: ThreadTitleSource | undefined =
            rawTitleSource === "auto" || rawTitleSource === "user" || rawTitleSource === "agent"
              ? rawTitleSource
              : undefined;
          const { conv, createdNew, meta } = await resolveOrCreateThread({
            conversationId: body.conversationId,
            threadKey: typeof body.threadKey === "string" ? body.threadKey : undefined,
            title: rawTitle,
            titleSource: parsedTitleSource,
            source: typeof body.source === "string" ? body.source : undefined,
            externalUrl: typeof body.externalUrl === "string" ? body.externalUrl : undefined,
            author: typeof body.author === "string" ? body.author : undefined,
          });
          if (body.select !== false) currentConv = conv;
          const runState = getRunState(conv.id);
          if (runState.inFlight === 0) {
            runState.turn = { beatsBefore: (await beatLens.beats(conv)).length, prompt: turnPrompt };
          }
          runState.inFlight += 1;
          runState.lastError = undefined;
          const sub = await conv.submit(
            { type: "input", content: userContent, whenBusy: "followUp" },
            ctx,
          );
          void sub
            .wait(ctx)
            .then(() => conv.waitForIdle(ctx))
            .catch((error: unknown) => {
              runState.lastError = error instanceof Error ? error.message : String(error);
            })
            .finally(() => {
              runState.inFlight = Math.max(0, runState.inFlight - 1);
              if (runState.inFlight === 0) {
                runState.turn = undefined;
                void classifierBeatsHandler.classifyConversation(conv.id).catch(() => {});
              }
            });
          return sendJson(res, 202, {
            ok: true,
            createdThread: createdNew,
            conversationId: conv.id,
            ...(attachmentViews.length > 0 ? { attachments: attachmentViews } : {}),
            ...(meta?.threadKey ? { threadKey: meta.threadKey } : {}),
            ...(meta?.title ? { title: meta.title } : {}),
          });
        }

        if (req.method === "POST" && pathname === "/api/chat/new") {
          const body = await readJsonBody(req);
          const created = await agent!.harness.createConversation(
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
          if (body.select !== false) currentConv = created;
          const rawNewTitle = typeof body.title === "string" ? body.title : undefined;
          const rawNewTitleSource = body.titleSource;
          const newTitleSource: ThreadTitleSource | undefined =
            rawNewTitleSource === "user" || rawNewTitleSource === "agent" || rawNewTitleSource === "auto"
              ? rawNewTitleSource
              : rawNewTitle
                ? "auto"
                : undefined;
          await recordThreadMetadata(created.id, {
            threadKey: typeof body.threadKey === "string" ? body.threadKey : undefined,
            title: rawNewTitle,
            ...(newTitleSource ? { titleSource: newTitleSource } : {}),
            source: typeof body.source === "string" ? body.source : undefined,
            externalUrl: typeof body.externalUrl === "string" ? body.externalUrl : undefined,
            author: typeof body.author === "string" ? body.author : undefined,
          });
          return sendJson(res, 200, { conversationId: created.id });
        }

        if (req.method === "POST" && pathname === "/api/chat/abort") {
          const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}));
          const conv = await resolveConversation(body.conversationId);
          const runState = getRunState(conv.id);
          await conv.abort(ctx, { background: body.background === true });
          runState.inFlight = 0;
          runState.turn = undefined;
          return sendJson(res, 200, {
            ok: true,
            conversationId: conv.id,
            aborted: true,
          });
        }

        if (req.method === "GET" && pathname === "/api/feedback") {
          const threads = [...threadMetaById.values()]
            .filter((t) => Boolean(t.threadKey || t.source))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .map((t) => ({
              ...t,
              busy: isConvBusy(t.conversationId as ConversationId),
            }));
          return sendJson(res, 200, { threads });
        }

        if (req.method === "POST" && pathname === "/api/feedback") {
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
          const source = typeof body.source === "string" && body.source.trim() ? body.source.trim() : "feedback";
          const threadKey =
            typeof body.threadKey === "string" && body.threadKey.trim()
              ? body.threadKey.trim()
              : `${source}:${Date.now().toString(36)}`;
          const rawTitle =
            typeof body.threadTitle === "string"
              ? body.threadTitle
              : typeof body.title === "string"
                ? body.title
                : undefined;
          const { conv, createdNew, meta } = await resolveOrCreateThread({
            threadKey,
            title: rawTitle,
            source,
            externalUrl: typeof body.externalUrl === "string" ? body.externalUrl : undefined,
            author: typeof body.author === "string" ? body.author : undefined,
          });
          if (body.select === true) {
            currentConv = conv;
          }
          const runState = getRunState(conv.id);
          if (runState.inFlight === 0) {
            runState.turn = { beatsBefore: (await beatLens.beats(conv)).length, prompt: text };
          }
          runState.inFlight += 1;
          runState.lastError = undefined;
          if (body.async === false) {
            try {
              const result = await agent!.ask(text, { conversation: conv });
              return sendJson(res, 200, {
                ok: true,
                text: result.text,
                createdThread: createdNew,
                conversationId: conv.id,
                threadKey,
                ...(meta?.title ? { title: meta.title } : {}),
              });
            } catch (error) {
              runState.lastError = error instanceof Error ? error.message : String(error);
              throw error;
            } finally {
              runState.inFlight = Math.max(0, runState.inFlight - 1);
              if (runState.inFlight === 0) {
                runState.turn = undefined;
                void classifierBeatsHandler.classifyConversation(conv.id).catch(() => {});
              }
            }
          }
          const sub = await conv.submit({ type: "input", content: text, whenBusy: "followUp" }, ctx);
          void sub
            .wait(ctx)
            .then(() => conv.waitForIdle(ctx))
            .catch((error: unknown) => {
              runState.lastError = error instanceof Error ? error.message : String(error);
            })
            .finally(() => {
              runState.inFlight = Math.max(0, runState.inFlight - 1);
              if (runState.inFlight === 0) {
                runState.turn = undefined;
                void classifierBeatsHandler.classifyConversation(conv.id).catch(() => {});
              }
            });
          return sendJson(res, 202, {
            ok: true,
            queued: true,
            createdThread: createdNew,
            conversationId: conv.id,
            threadKey,
            ...(meta?.title ? { title: meta.title } : {}),
          });
        }

        if (req.method === "POST" && pathname === "/api/chat/select") {
          const body = await readJsonBody(req);
          const conv = await resolveConversation(body.conversationId);
          if (body.select !== false) currentConv = conv;
          return sendJson(res, 200, { conversationId: conv.id });
        }

        const threadPatchMatch = req.method === "PATCH" ? pathname.match(/^\/api\/threads\/([^/]+)$/) : null;
        if (threadPatchMatch) {
          const body = await readJsonBody(req);
          const rawTitle = typeof body.title === "string" ? body.title : "";
          const rawSource = body.source;
          const titleSource: ThreadTitleSource =
            rawSource === "auto" || rawSource === "agent" || rawSource === "user"
              ? rawSource
              : "user";
          try {
            const updated = await setThreadTitle(
              decodeURIComponent(threadPatchMatch[1]!),
              rawTitle,
              { source: titleSource },
            );
            return sendJson(res, 200, updated);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return sendJson(res, msg.includes("not found") ? 404 : 400, { error: msg });
          }
        }

        if (req.method === "GET" && pathname === "/api/chat/stream") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          });
          res.flushHeaders?.();

          const sendEvent = (event: string, data: unknown) => {
            if (res.writableEnded || res.destroyed) return;
            res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          };

          sendEvent("ready", { conversationId: conv.id });

          let closed = false;
          let keepalive: ReturnType<typeof setInterval> | undefined;
          let detachSub: (() => void) | undefined;

          const cleanup = () => {
            if (closed) return;
            closed = true;
            sseClosers.delete(cleanup);
            if (keepalive) clearInterval(keepalive);
            detachSub?.();
            if (!res.writableEnded) {
              res.end();
            }
          };

          sseClosers.add(cleanup);
          req.on("close", cleanup);

          try {
            const sub = await observeLiveGeneration(
              agent!.harness,
              conv.id,
              {
                onRunStart(taskId) {
                  sendEvent("run_start", { conversationId: conv.id, taskId });
                },
                onThinkingDelta(delta, fullThinking, taskId) {
                  sendEvent("thinking", {
                    conversationId: conv.id,
                    taskId,
                    delta,
                    fullThinking,
                  });
                },
                onTextDelta(delta, fullText, taskId) {
                  sendEvent("delta", {
                    conversationId: conv.id,
                    taskId,
                    delta,
                    fullText,
                  });
                },
                onTools(tools, taskId) {
                  sendEvent("tools", {
                    conversationId: conv.id,
                    taskId,
                    tools: tools.map((t) => ({
                      callId: t.callId,
                      name: t.name,
                      status: t.status,
                    })),
                  });
                },
                onCommittedEntry(entry) {
                  sendEvent("committed", { conversationId: conv.id, ...entry });
                },
                onRunEnd(taskId) {
                  sendEvent("run_end", { conversationId: conv.id, taskId });
                },
              },
              ctx,
            );
            detachSub = sub.detach;
            if (closed) {
              sub.detach();
              return;
            }
            keepalive = setInterval(() => {
              if (!res.writableEnded && !res.destroyed) {
                res.write(": keepalive\n\n");
              }
            }, 15_000);
            keepalive.unref?.();
          } catch (err) {
            sendEvent("stream_error", {
              error: err instanceof Error ? err.message : String(err),
            });
            cleanup();
          }
          return;
        }

        if (req.method === "GET" && pathname === "/api/beats") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const activeTurn = convRuns.get(conv.id)?.turn;
          const [beats, session] = await Promise.all([
            beatLens.beats(conv, activeTurn),
            beatLens.session(conv, activeTurn),
          ]);
          return sendJson(res, 200, {
            conversationId: conv.id,
            lenses: beatLens.lenses,
            sessionLenses: beatLens.sessionLenses,
            beats,
            session,
          });
        }

        if (req.method === "POST" && pathname === "/api/beats/ask") {
          const body = await readJsonBody(req);
          const conv = await resolveConversation(body.conversationId);
          const { forkId } = await beatLens.ask(
            conv,
            convRuns.get(conv.id)?.turn,
            String(body.answerEntryId ?? ""),
            {
              ...(typeof body.lens === "string" ? { lens: body.lens } : {}),
              ...(typeof body.question === "string" ? { question: body.question } : {}),
            },
          );
          return sendJson(res, 202, { forkId });
        }

        if (req.method === "POST" && pathname === "/api/beats/session/ask") {
          const body = await readJsonBody(req);
          const conv = await resolveConversation(body.conversationId);
          const result = await beatLens.askSession(
            conv,
            convRuns.get(conv.id)?.turn,
            {
              ...(typeof body.lens === "string" ? { lens: body.lens } : {}),
              ...(typeof body.question === "string" ? { question: body.question } : {}),
              ...(typeof body.refresh === "boolean" ? { refresh: body.refresh } : {}),
            },
          );
          return sendJson(res, 202, result);
        }

        if (req.method === "GET" && pathname === "/api/ui-resources") {
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const resources = (await findUiResources(conv)).map((r) => ({
            uri: r.uri,
            mimeType: r.mimeType,
            toolName: r.toolName,
            callId: r.callId,
            viewUrl: `/api/ui-resources/view?uri=${encodeURIComponent(r.uri)}&conversationId=${conv.id}`,
          }));
          return sendJson(res, 200, { conversationId: conv.id, resources });
        }

        if (req.method === "GET" && pathname === "/api/ui-resources/view") {
          const uri = (url.searchParams.get("uri") ?? "").trim();
          if (!uri) return sendJson(res, 400, { error: "uri query parameter is required" });
          const conv = await resolveConversation(url.searchParams.get("conversationId") ?? undefined);
          const match = [...(await findUiResources(conv))].reverse().find((r) => r.uri === uri);
          if (!match) return sendJson(res, 404, { error: `UI resource not found: ${uri}` });
          const bodyText = decodeUiResourceBody(match);
          if (match.mimeType.startsWith("text/uri-list")) {
            const target = bodyText
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => /^https?:\/\//i.test(l));
            if (target) {
              res.writeHead(302, { Location: target, "Cache-Control": "no-store" });
              res.end();
              return;
            }
          }
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            "content-security-policy":
              "sandbox allow-scripts allow-forms allow-popups allow-same-origin",
          });
          res.end(bodyText);
          return;
        }

        if (req.method === "POST" && pathname === "/api/ui-resources/promote") {
          const body = await readJsonBody(req);
          const uri = typeof body.uri === "string" ? body.uri.trim() : "";
          if (!uri) return sendJson(res, 400, { error: "uri is required" });
          const conv = await resolveConversation(body.conversationId);
          const match = [...(await findUiResources(conv))].reverse().find((r) => r.uri === uri);
          if (!match) return sendJson(res, 404, { error: `UI resource not found: ${uri}` });

          const rawSlug = (typeof body.title === "string" && body.title.trim()
            ? body.title
            : uri.replace(/^ui:\/\//, ""))
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 64) || "artifact";
          const datePrefix = new Date().toISOString().slice(0, 10);
          const filename = `${datePrefix}-${rawSlug}.html`;
          await mkdir(artifactsDir, { recursive: true });
          const filePath = join(artifactsDir, filename);
          await writeFile(filePath, decodeUiResourceBody(match), "utf8");
          const localUrl = `/api/artifacts/${encodeURIComponent(filename)}`;

          let publishedUrl: string | undefined;
          let publishError: string | undefined;
          if (body.publish === true) {
            try {
              const { stdout, stderr } = await execFileAsync(
                "npx",
                ["--yes", "@the-focus-ai/artifacts", "publish", filePath],
                { timeout: 20_000, env: process.env },
              );
              const outText = `${stdout}\n${stderr}`;
              const m = outText.match(/https:\/\/artifacts\.thefocus\.ai\/a\/[A-Za-z0-9_-]+/);
              if (m) publishedUrl = m[0];
              else publishError = outText.trim() || "Publish completed without returning a URL";
            } catch (err) {
              const msg =
                err && typeof err === "object" && "stderr" in err && String(err.stderr).trim()
                  ? String(err.stderr).trim()
                  : err instanceof Error
                    ? err.message
                    : String(err);
              publishError = msg;
            }
          }

          return sendJson(res, 200, {
            ok: true,
            uri,
            filename,
            localUrl,
            ...(publishedUrl ? { publishedUrl } : {}),
            ...(publishError ? { publishError } : {}),
          });
        }

        if (req.method === "GET" && pathname === "/api/artifacts") {
          const files = existsSync(artifactsDir)
            ? (await readdir(artifactsDir))
                .filter((f) => /^[a-zA-Z0-9._-]+\.(html|md)$/.test(f))
                .sort()
                .reverse()
            : [];
          return sendJson(res, 200, {
            artifacts: files.map((filename) => ({
              filename,
              url: `/api/artifacts/${encodeURIComponent(filename)}`,
            })),
          });
        }

        const attachmentMatch = pathname.match(/^\/api\/attachments\/([^/]+)$/);
        if (attachmentMatch && (req.method === "GET" || req.method === "HEAD")) {
          if (await attachmentStore.serve(req, res, attachmentMatch[1]!)) {
            return;
          }
        }

        const artifactMatch = pathname.match(/^\/api\/artifacts\/([^/]+)$/);
        if (artifactMatch && req.method === "GET") {
          const rawName = decodeURIComponent(artifactMatch[1]!);
          if (!/^[a-zA-Z0-9._-]+\.(html|md)$/.test(rawName)) {
            return sendJson(res, 403, { error: "Invalid artifact filename" });
          }
          const filePath = join(artifactsDir, rawName);
          if (!existsSync(filePath)) return sendJson(res, 404, { error: "Artifact not found" });
          const content = await readFile(filePath, "utf8");
          res.writeHead(200, {
            "content-type": rawName.endsWith(".md")
              ? "text/markdown; charset=utf-8"
              : "text/html; charset=utf-8",
            "cache-control": "no-store",
          });
          res.end(content);
          return;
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
              agent!.registry.install(e.extension);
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
            const result = await answerMcpSkillApproval(agent!.harness, ask, allow, ctx);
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
              const result = await answerMcpSkillApproval(agent!.harness, matchingPending, allow, ctx);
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
          const result = await answerMcpSkillApproval(agent!.harness, ask, body.allow === true, ctx);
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
          return sendJson(res, 200, {
            ...(await inspectWorkspace(workspaceDir)),
            readOnly: readOnlyWorkspace,
          });
        }

        if (req.method === "GET" && pathname === "/api/workspace/files") {
          return sendJson(res, 200, await listWorkspaceFiles(workspaceDir));
        }

        if (req.method === "GET" && pathname === "/api/workspace/file") {
          const relPath = url.searchParams.get("path") ?? "";
          return sendJson(res, 200, await readWorkspaceFile(workspaceDir, relPath));
        }

        if (req.method === "PUT" && pathname === "/api/workspace/file") {
          const body = await readJsonBody(req);
          if (typeof body.path !== "string" || typeof body.content !== "string") {
            return sendJson(res, 400, { error: "path and content strings are required" });
          }
          return sendJson(
            res,
            200,
            await writeWorkspaceFile(workspaceDir, body.path, body.content, readOnlyWorkspace),
          );
        }

        if (req.method === "GET" && pathname === "/api/workspace/git/diff") {
          return sendJson(res, 200, await getWorkspaceGitDiff(workspaceDir));
        }

        if (req.method === "POST" && pathname === "/api/workspace/git/commit") {
          const body = await readJsonBody(req);
          const message = typeof body.message === "string" ? body.message : undefined;
          return sendJson(
            res,
            200,
            await commitWorkspaceGit(workspaceDir, message, readOnlyWorkspace),
          );
        }

        if (req.method === "POST" && pathname === "/api/workspace/git/push") {
          return sendJson(res, 200, await pushWorkspaceGit(workspaceDir, readOnlyWorkspace));
        }

        if (req.method === "POST" && pathname === "/api/workspace/git/pull") {
          return sendJson(res, 200, await pullWorkspaceGit(workspaceDir, readOnlyWorkspace));
        }

        if (req.method === "POST" && pathname === "/api/workspace/git/promote") {
          const body = await readJsonBody(req);
          return sendJson(
            res,
            200,
            await promoteWorkspaceGit(
              workspaceDir,
              {
                branch: typeof body.branch === "string" ? body.branch : undefined,
                message: typeof body.message === "string" ? body.message : undefined,
                createPr: body.createPr === true,
                title: typeof body.title === "string" ? body.title : undefined,
                body: typeof body.body === "string" ? body.body : undefined,
                base: typeof body.base === "string" ? body.base : undefined,
              },
              readOnlyWorkspace,
            ),
          );
        }

        if (options.extraApiHandler && (await options.extraApiHandler(req, res, pathname, url))) {
          return;
        }

        if (await classifierBeatsHandler(req, res, pathname, url)) {
          return;
        }

        return sendJson(res, 404, { error: "Not found" });
      }

      // 5. A2A 1.0 (/.well-known/agent-card.json, /a2a, /a2a/ui/*)
      if (a2aHandler && (await a2aHandler(req, res))) {
        return;
      }

      // 5b. Outbound MCP server (/mcp) & extra top-level routes
      if (mcpSurface && (await mcpSurface.handle(req, res, pathname, url))) {
        return;
      }
      if (options.extraHandler && (await options.extraHandler(req, res, pathname, url))) {
        return;
      }

      // 6. Root & Public Port / App Proxy
      if (managedApp) {
        return proxyToApp(req, res, managedApp.port);
      }
      const fallbackRoot = () => {
        if (req.method === "GET" && pathname === "/") {
          res.writeHead(302, { Location: "/shell/" });
          res.end();
          return;
        }
        sendJson(res, 404, { error: "Not found" });
      };
      if (allocatedPublicPort) {
        return proxyToPublicPortOrFallback(req, res, allocatedPublicPort, fallbackRoot);
      }
      fallbackRoot();
    } catch (error) {
      if (!res.headersSent) {
        const status = error instanceof HttpError ? error.status : 400;
        sendJson(res, status, {
          error: error instanceof Error ? error.message : String(error),
          ...(error instanceof HttpError && error.code ? { code: error.code } : {}),
        });
      }
    }
  });

  if (terminalWs || options.onUpgrade) {
    const onUpgrade = options.onUpgrade;
    httpServer.on("upgrade", (req, socket, head) => {
      void (async () => {
        if (terminalWs && (await terminalWs.handleUpgrade(req, socket, head))) {
          return true;
        }
        if (onUpgrade) {
          return await onUpgrade(req, socket, head);
        }
        return false;
      })()
        .then((handled) => {
          if (!handled && !socket.destroyed) {
            socket.destroy();
          }
        })
        .catch(() => {
          if (!socket.destroyed) socket.destroy();
        });
    });
  }

  const bindHost = options.hostname ?? "127.0.0.1";
  const bindPort = options.port ?? 0;
  try {
    await new Promise<void>((resolveListen, rejectListen) => {
      httpServer.once("error", rejectListen);
      httpServer.listen(bindPort, bindHost, () => {
        httpServer.off("error", rejectListen);
        resolveListen();
      });
    });
  } catch (err) {
    await mcpSurface?.close().catch(() => {});
    terminalWs?.close();
    throw err;
  }

  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : bindPort;
  const localUrl = `http://${bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost}:${actualPort}`;
  if (!publicBaseOrigin) publicBaseOrigin = localUrl;

  const surface = agent.createA2ASurface({
    endpointUrl: `${publicBaseOrigin}/a2a`,
    uiResources: options.uiResources ?? true,
    bearerToken: options.bearerToken,
    allowUnauthenticatedLoopback: allowLoopback,
  });
  a2aHandler = surface.httpHandler;

  return {
    url: localUrl,
    port: actualPort,
    ...(effectivePublicPort ? { publicPort: effectivePublicPort } : {}),
    ...(mcpSurface ? { mcpUrl: `${localUrl}${mcpSurface.path}` } : {}),
    agent,
    host,
    beatLens,
    manifest,
    ...(modelRef ? { model: modelRef } : {}),
    httpServer,
    server: httpServer,
    setThreadTitle,
    connect,
    disconnect,
    async close() {
      closing = true;
      for (const closeSse of [...sseClosers]) {
        closeSse();
      }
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
      await mcpSurface?.close().catch(() => {});
      terminalWs?.close();
      await surface.adapter.close();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
      await agent!.close();
    },
  };
}
