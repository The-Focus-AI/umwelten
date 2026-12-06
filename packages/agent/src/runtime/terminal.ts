import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";

export interface AttachTerminalWebSocketOptions {
  cwd: string;
  shell?: string;
  env?: Record<string, string | undefined>;
  piBin?: string;
  allowEnvKeys?: readonly string[];
  envFilter?: (key: string) => boolean;
}

export interface TerminalWebSocketHandler {
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): boolean | Promise<boolean>;
  close(): void;
}

const SAFE_ENV_KEYS = [
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "USER",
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
  "DATABASE_PATH",
] as const;

const DEFAULT_SENSITIVE_ENV_RE =
  /(?:^|_)(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|CREDENTIAL)$/i;

function defaultEnvFilter(key: string): boolean {
  return !DEFAULT_SENSITIVE_ENV_RE.test(key);
}

const ALLOWED_SIGNALS = new Set<NodeJS.Signals>([
  "SIGINT",
  "SIGTERM",
  "SIGHUP",
  "SIGKILL",
  "SIGQUIT",
]);

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function findExecutableOnPath(name: string, pathValue: string): string | undefined {
  for (const dir of pathValue.split(delimiter).filter(Boolean)) {
    const candidate = join(dir, name);
    if (existsSync(candidate) && isExecutable(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function resolvePiBinDir(
  cwd: string,
  pathValue: string,
  explicitPiBin?: string,
): string | undefined {
  if (explicitPiBin) {
    const resolved = resolve(explicitPiBin);
    if (existsSync(resolved)) {
      return dirname(resolved);
    }
  }
  const onPath = findExecutableOnPath("pi", pathValue);
  if (onPath) return dirname(onPath);

  const candidates = [
    join(cwd, "node_modules", ".bin", "pi"),
    join(homedir(), ".local", "bin", "pi"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && isExecutable(candidate)) {
      return dirname(candidate);
    }
  }
  return undefined;
}

function buildTerminalEnv(options: AttachTerminalWebSocketOptions): Record<string, string> {
  const cwd = resolve(options.cwd);
  const rawPath = process.env.PATH || "/usr/local/bin:/usr/bin:/bin";
  const piBinDir = resolvePiBinDir(cwd, rawPath, options.piBin);
  const pathParts = rawPath.split(delimiter).filter(Boolean);
  if (piBinDir && !pathParts.includes(piBinDir)) {
    pathParts.unshift(piBinDir);
  }

  const out: Record<string, string> = {
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    HOME: process.env.HOME || "/tmp/agent-home",
    PATH: pathParts.join(delimiter),
    BASH_SILENCE_DEPRECATION_WARNING: "1",
  };

  const envFilter = options.envFilter ?? defaultEnvFilter;
  const candidateKeys = new Set<string>([
    ...SAFE_ENV_KEYS,
    ...(options.allowEnvKeys ?? []),
  ]);

  for (const key of candidateKeys) {
    if (!envFilter(key)) continue;
    const val = process.env[key];
    if (typeof val === "string" && val.length > 0) {
      out[key] = val;
    }
  }

  if (options.env) {
    for (const [k, v] of Object.entries(options.env)) {
      if (v !== undefined) {
        out[k] = v;
      }
    }
  }

  return out;
}

let cachedScriptSupport: boolean | undefined;

function canUseScriptPty(): boolean {
  if (cachedScriptSupport !== undefined) return cachedScriptSupport;
  if (process.platform === "linux") {
    const res = spawnSync("script", ["-qfc", "true", "/dev/null"], {
      input: "",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 1000,
    });
    cachedScriptSupport = res.status === 0;
    return cachedScriptSupport;
  }
  if (process.platform === "darwin") {
    const res = spawnSync("script", ["-q", "/dev/null", "/bin/sh", "-c", "true"], {
      input: "",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 1000,
    });
    cachedScriptSupport = res.status === 0;
    return cachedScriptSupport;
  }
  cachedScriptSupport = false;
  return false;
}

function resolveInteractiveShell(preferred?: string): string {
  if (preferred) return preferred;
  const bashCandidates = ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"];
  for (const candidate of bashCandidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "/bin/sh";
}

function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function spawnTerminalProcess(
  cwd: string,
  env: Record<string, string>,
  preferredShell?: string,
): { child: ChildProcess; pty: boolean } {
  const shellBin = resolveInteractiveShell(preferredShell);
  if (canUseScriptPty()) {
    if (process.platform === "linux") {
      const cmd = `${posixQuote(shellBin)} -i`;
      return {
        child: spawn("script", ["-qfc", cmd, "/dev/null"], {
          cwd,
          env,
          stdio: ["pipe", "pipe", "pipe"],
        }),
        pty: true,
      };
    }
    return {
      child: spawn("script", ["-q", "/dev/null", shellBin, "-i"], {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      }),
      pty: true,
    };
  }

  return {
    child: spawn(shellBin, ["-i"], {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    }),
    pty: false,
  };
}

function sendFrame(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function killChildCleanly(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (child.stdin && !child.stdin.destroyed) {
      child.stdin.end();
    }
  } catch {
    // ignore
  }
  try {
    // Interactive shells ignore SIGTERM per POSIX; SIGHUP cleanly terminates them.
    child.kill("SIGHUP");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited
      }
    }
  }, 500);
  timer.unref?.();
}

/**
 * Create a standalone WebSocket upgrade handler for `/api/terminal` that spawns
 * an interactive shell in `options.cwd` with sanitized proxy/CA environment.
 */
export function attachTerminalWebSocket(
  options: AttachTerminalWebSocketOptions,
): TerminalWebSocketHandler {
  const cwd = resolve(options.cwd);
  const wss = new WebSocketServer({ noServer: true });
  const activeSessions = new Set<{ ws: WebSocket; child: ChildProcess }>();

  wss.on("connection", (ws: WebSocket) => {
    const env = buildTerminalEnv(options);
    const { child, pty } = spawnTerminalProcess(cwd, env, options.shell);
    const session = { ws, child };
    activeSessions.add(session);

    const onData = (chunk: Buffer) => {
      sendFrame(ws, { type: "output", data: chunk.toString("utf8") });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);

    child.on("error", (err) => {
      sendFrame(ws, { type: "error", message: err.message });
    });

    child.on("exit", (code, signal) => {
      activeSessions.delete(session);
      sendFrame(ws, { type: "exit", code, signal });
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000, "shell exited");
      }
    });

    ws.on("message", (raw, isBinary) => {
      const text = isBinary
        ? Buffer.isBuffer(raw)
          ? raw.toString("utf8")
          : Buffer.concat(
              Array.isArray(raw) ? raw : [Buffer.from(raw as ArrayBuffer)],
            ).toString("utf8")
        : typeof raw === "string"
          ? raw
          : raw.toString("utf8");

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(text);
        }
        return;
      }

      if (!parsed || typeof parsed !== "object") {
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(text);
        }
        return;
      }

      const frame = parsed as {
        type?: unknown;
        data?: unknown;
        cols?: unknown;
        rows?: unknown;
        signal?: unknown;
      };

      if (frame.type === "input" && typeof frame.data === "string") {
        if (!pty && frame.data === "\x03") {
          try {
            child.kill("SIGINT");
          } catch {
            // ignore
          }
          return;
        }
        if (child.stdin && !child.stdin.destroyed) {
          child.stdin.write(frame.data);
        }
        return;
      }

      if (frame.type === "signal" && typeof frame.signal === "string") {
        const sig = frame.signal as NodeJS.Signals;
        if (ALLOWED_SIGNALS.has(sig)) {
          try {
            child.kill(sig);
          } catch {
            // ignore
          }
        }
        return;
      }

      if (frame.type === "resize") {
        // Resize dimensions are tracked by the browser viewport; pipe-mode shells ignore TIOCSWINSZ.
        return;
      }
    });

    ws.on("close", () => {
      activeSessions.delete(session);
      killChildCleanly(child);
    });

    ws.on("error", () => {
      activeSessions.delete(session);
      killChildCleanly(child);
    });
  });

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (pathname !== "/api/terminal" && !pathname.endsWith("/api/terminal")) {
        return false;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return true;
    },
    close(): void {
      for (const session of [...activeSessions]) {
        activeSessions.delete(session);
        killChildCleanly(session.child);
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.terminate();
        }
      }
      wss.close();
    },
  };
}
