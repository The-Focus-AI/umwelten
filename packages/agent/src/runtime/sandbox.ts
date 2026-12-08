import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

/**
 * Env vars permitted inside a sandboxed agent shell.
 * Vendor secrets (OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, GITHUB_TOKEN, …)
 * are deliberately excluded — credentials travel only via an auth proxy.
 */
const DEFAULT_SANDBOX_ENV_KEYS = [
  "PATH",
  "LANG",
  "LC_ALL",
  "TERM",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "GIT_CONFIG_SYSTEM",
  "GIT_TERMINAL_PROMPT",
  "GH_CONFIG_DIR",
  "DATABASE_PATH",
] as const;

export interface SandboxOptions {
  /** Owned read/write workspace directory (also `chdir`). */
  workspaceDir: string;
  /** Optional persistent data directory mounted read/write (e.g. `data/`). */
  dataDir?: string;
  /** Paths mounted read-only inside the sandbox (applied after `workspaceDir`). */
  readOnlyDirs?: string[];
  /** Additional read/write paths beyond `workspaceDir` and `dataDir`. */
  extraWritableDirs?: string[];
  /** Agent state store dir (e.g. `store/`) hidden from the sandbox via `--tmpfs`. */
  storeDir?: string;
  /** Path to `agent.sqlite` hidden from the sandbox (`--ro-bind /dev/null ...` + WAL/SHM). */
  agentSqlitePath?: string;
  /** Real `$HOME` directory to obscure with an empty tmpfs (defaults to `env.HOME`). */
  homeDir?: string;
  /** Explicit `DATABASE_PATH` value exposed in the allow-listed env. */
  databasePath?: string;
  /** Additional env var names to copy from `inheritEnv` if present. */
  allowEnvKeys?: string[];
  /** Explicit key/value env vars injected into the allow-listed env. */
  extraEnv?: Record<string, string>;
  /** Source environment for allow-listed lookups (defaults to `process.env`). */
  inheritEnv?: NodeJS.ProcessEnv;
  /** Inner shell binary inside the sandbox (default `/bin/sh`). */
  shell?: string;
  /** Force bwrap arg assembly even on non-Linux hosts (for testing). */
  forceBwrap?: boolean;
}

export interface SandboxShellArgs {
  command: string;
  args: string[];
  env: Record<string, string>;
  sandboxed: boolean;
}

let cachedBwrapProbe: { available: boolean; reason?: string } | undefined;

/**
 * Probe whether bubblewrap (`bwrap`) can actually create a user/mount namespace
 * on this Linux host (`--unshare-all` rather than `--version`, which succeeds
 * even when unprivileged user namespaces are blocked by AppArmor/sysctl).
 */
export function probeBwrap(): { available: boolean; reason?: string } {
  if (cachedBwrapProbe) return cachedBwrapProbe;
  if (process.platform !== "linux") {
    cachedBwrapProbe = { available: false, reason: `non-linux platform (${process.platform})` };
    return cachedBwrapProbe;
  }
  const trueCmd = existsSync("/bin/true") ? "/bin/true" : "true";
  const res = spawnSync("bwrap", ["--ro-bind", "/", "/", "--unshare-all", "--", trueCmd], {
    encoding: "utf8",
    timeout: 3000,
  });
  if (res.status === 0) {
    cachedBwrapProbe = { available: true };
  } else {
    const reason = (res.stderr || res.error?.message || `bwrap exited ${res.status ?? "unknown"}`).trim();
    cachedBwrapProbe = { available: false, reason };
  }
  return cachedBwrapProbe;
}

/** Check whether bubblewrap (`bwrap`) is available on this Linux host. */
export function isBwrapAvailable(): boolean {
  return probeBwrap().available;
}

function isWithin(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.startsWith(`${parent}${sep}`);
}

/**
 * Build the allow-listed environment for a sandboxed agent shell.
 * Replaces `HOME` with `/tmp/agent-home` and sets `TMPDIR=/tmp` so the real
 * `$HOME` is never exposed.
 */
export function buildSandboxEnv(options: SandboxOptions): Record<string, string> {
  const source = options.inheritEnv ?? process.env;
  const out: Record<string, string> = {
    PATH: source.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp/agent-home",
    TMPDIR: "/tmp",
    LANG: source.LANG || "C.UTF-8",
    TERM: source.TERM || "xterm-256color",
  };

  for (const key of DEFAULT_SANDBOX_ENV_KEYS) {
    if (key === "PATH" || key === "LANG" || key === "TERM") continue;
    const val = source[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = val;
    }
  }

  for (const key of options.allowEnvKeys ?? []) {
    const val = source[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = val;
    }
  }

  if (options.databasePath) {
    out.DATABASE_PATH = options.databasePath;
  }

  if (options.extraEnv) {
    for (const [k, v] of Object.entries(options.extraEnv)) {
      out[k] = v;
    }
  }

  return out;
}

/**
 * Build bubblewrap (`bwrap`) arguments implementing the agent isolation contract:
 * - read-only `/` root
 * - isolated `/dev`, `/proc`, and rw `/tmp`
 * - hidden `$HOME` (mounted before workspace so workspace inside `$HOME` still binds)
 * - read-write `workspaceDir`, `dataDir`, and `extraWritableDirs`
 * - read-only `readOnlyDirs` overlays
 * - hidden `store/` and `agent.sqlite` (`-wal`, `-shm`)
 * - PID namespace + die-with-parent + new-session hygiene + `--clearenv` + allow-listed env
 */
export function buildBwrapArgs(options: SandboxOptions): string[] {
  const workspaceDir = resolve(options.workspaceDir);
  const dataDir = options.dataDir ? resolve(options.dataDir) : undefined;
  const sourceEnv = options.inheritEnv ?? process.env;
  const realHome = options.homeDir
    ? resolve(options.homeDir)
    : sourceEnv.HOME
      ? resolve(sourceEnv.HOME)
      : undefined;

  const env = buildSandboxEnv(options);
  const args: string[] = [
    "--unshare-pid",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
  ];

  // Hide real $HOME before binding workspaceDir/dataDir (in case workspace lives under $HOME).
  if (realHome && realHome !== "/" && realHome !== workspaceDir && (!dataDir || realHome !== dataDir)) {
    args.push("--tmpfs", realHome);
  }

  args.push("--bind", workspaceDir, workspaceDir);

  if (dataDir && dataDir !== workspaceDir) {
    args.push("--bind", dataDir, dataDir);
  }

  for (const dir of options.extraWritableDirs ?? []) {
    const abs = resolve(dir);
    if (abs !== workspaceDir && abs !== dataDir) {
      args.push("--bind", abs, abs);
    }
  }

  for (const ro of options.readOnlyDirs ?? []) {
    const abs = resolve(ro);
    args.push("--ro-bind", abs, abs);
  }

  // Hide store/ and agent.sqlite last so they cannot be read even if inside workspaceDir.
  const sqlitePath = options.agentSqlitePath ? resolve(options.agentSqlitePath) : undefined;
  const storeDir = options.storeDir
    ? resolve(options.storeDir)
    : sqlitePath && isWithin(sqlitePath, workspaceDir)
      ? dirname(sqlitePath)
      : undefined;

  if (storeDir && storeDir !== workspaceDir && storeDir !== dataDir) {
    args.push("--tmpfs", storeDir);
  }

  if (sqlitePath) {
    for (const candidate of [sqlitePath, `${sqlitePath}-wal`, `${sqlitePath}-shm`]) {
      if (existsSync(candidate)) {
        args.push("--ro-bind", "/dev/null", candidate);
      }
    }
  }

  for (const [k, v] of Object.entries(env)) {
    args.push("--setenv", k, v);
  }

  args.push("--chdir", workspaceDir);
  return args;
}

/**
 * Build command + args + env for executing a shell command under the agent
 * sandbox contract. Uses `bwrap` + `env -i` on Linux when available, and falls
 * back cleanly on non-Linux dev hosts with allow-listed env hygiene (paired
 * with `createRepoScopeExtension` in `DurableAgent`).
 */
export function buildSandboxShellArgs(
  shellCommand: string,
  options: SandboxOptions,
): SandboxShellArgs {
  const env = buildSandboxEnv(options);
  const innerShell = options.shell ?? "/bin/sh";
  const useBwrap = options.forceBwrap === true || isBwrapAvailable();

  if (!useBwrap) {
    return {
      command: innerShell,
      args: ["-c", shellCommand],
      env,
      sandboxed: false,
    };
  }

  const bwrapArgs = buildBwrapArgs(options);
  const envPairs = Object.entries(env).map(([k, v]) => `${k}=${v}`);
  return {
    command: "bwrap",
    args: [...bwrapArgs, "env", "-i", ...envPairs, innerShell, "-c", shellCommand],
    env,
    sandboxed: true,
  };
}

function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Generate a POSIX `/bin/sh` wrapper script suitable for `NodeExecutionEnv({ shellPath })`.
 * Accepts both `<script> -c <command>` and `<script> <command>`, invokes `bwrap`
 * with `env -i` on Linux when available, and falls back cleanly on non-Linux dev hosts.
 */
export function createSandboxedShellScript(options: SandboxOptions): string {
  const workspaceDir = resolve(options.workspaceDir);
  const innerShell = options.shell ?? "/bin/sh";
  const env = buildSandboxEnv(options);
  const bwrapArgs = buildBwrapArgs(options);
  const envPairs = Object.entries(env).map(([k, v]) => posixQuote(`${k}=${v}`));
  const quotedBwrap = bwrapArgs.map(posixQuote).join(" \\\n  ");

  return [
    "#!/bin/sh",
    "set -eu",
    'if [ "${1:-}" = "-c" ]; then',
    "  shift",
    "fi",
    'CMD="${1:-}"',
    'if [ "$(uname -s)" = "Linux" ] && command -v bwrap >/dev/null 2>&1; then',
    "  exec bwrap \\",
    `    ${quotedBwrap} \\`,
    `    env -i ${envPairs.join(" ")} ${posixQuote(innerShell)} -c "$CMD"`,
    "fi",
    `cd ${posixQuote(workspaceDir)}`,
    `exec env -i ${envPairs.join(" ")} ${posixQuote(innerShell)} -c "$CMD"`,
    "",
  ].join("\n");
}
