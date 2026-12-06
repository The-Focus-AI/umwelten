import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import type { Duplex, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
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
  "LC_CTYPE",
  "LOGNAME",
  "EDITOR",
  "VISUAL",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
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

const POSIX_COMPAT_SHELLS = new Set(["zsh", "bash", "sh"]);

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

function resolveInteractiveShell(preferred?: string): string {
  if (preferred) return preferred;
  const envShell = process.env.SHELL;
  if (
    envShell &&
    existsSync(envShell) &&
    isExecutable(envShell) &&
    POSIX_COMPAT_SHELLS.has(basename(envShell))
  ) {
    return envShell;
  }
  const candidates =
    process.platform === "darwin"
      ? ["/bin/zsh", "/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"]
      : ["/bin/bash", "/usr/bin/bash", "/opt/homebrew/bin/bash"];
  for (const candidate of candidates) {
    if (existsSync(candidate) && isExecutable(candidate)) return candidate;
  }
  return "/bin/sh";
}

function buildTerminalEnv(
  options: AttachTerminalWebSocketOptions,
  shellBin: string,
): Record<string, string> {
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
    TERM_PROGRAM: "xterm.js",
    SHELL: shellBin,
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

  if (!out.LANG && envFilter("LANG")) {
    out.LANG = process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8";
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

const PY_PTY_BRIDGE = `
import errno, fcntl, json, os, pty, select, signal, struct, sys, termios, time

def clamp(v, lo, hi, default):
    try:
        n = int(v)
        return max(lo, min(hi, n))
    except Exception:
        return default

def exit_code_from_status(status):
    if os.WIFEXITED(status):
        return os.WEXITSTATUS(status)
    if os.WIFSIGNALED(status):
        return 128 + os.WTERMSIG(status)
    return 1

shell_bin = sys.argv[1]
cols = clamp(sys.argv[2] if len(sys.argv) > 2 else 80, 2, 500, 80)
rows = clamp(sys.argv[3] if len(sys.argv) > 3 else 24, 1, 200, 24)

master_fd, slave_fd = pty.openpty()
fcntl.ioctl(slave_fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

pid = os.fork()
if pid == 0:
    os.close(master_fd)
    try:
        os.close(3)
    except OSError:
        pass
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except OSError:
        pass
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    if slave_fd > 2:
        os.close(slave_fd)
    os.execv(shell_bin, [shell_bin, "-i"])
    os._exit(127)

os.close(slave_fd)

ctrl_fd = 3
try:
    os.set_blocking(ctrl_fd, False)
    ctrl_open = True
except OSError:
    ctrl_open = False

for fd in (master_fd, 0, 1):
    try:
        os.set_blocking(fd, False)
    except OSError:
        pass

def send_fg_signal(sig):
    try:
        pg = os.tcgetpgrp(master_fd)
        if pg > 0 and pg != os.getpgrp():
            os.killpg(pg, sig)
            return
    except OSError:
        pass
    try:
        if pid > 0:
            os.killpg(pid, sig)
            return
    except OSError:
        pass
    try:
        if pid > 0:
            os.kill(pid, sig)
    except OSError:
        pass

def on_term_signal(_signum, _frame):
    send_fg_signal(signal.SIGHUP)

signal.signal(signal.SIGHUP, on_term_signal)
signal.signal(signal.SIGTERM, on_term_signal)

SIGNAL_MAP = {
    "SIGINT": signal.SIGINT,
    "SIGTERM": signal.SIGTERM,
    "SIGHUP": signal.SIGHUP,
    "SIGKILL": signal.SIGKILL,
    "SIGQUIT": signal.SIGQUIT,
}

pending_pty = bytearray()
pending_out = bytearray()
ctrl_buf = bytearray()
stdin_open = True
master_open = True
child_status = None
MAX_BUF = 262144

def handle_ctrl_line(line_bytes):
    if not line_bytes:
        return
    try:
        msg = json.loads(line_bytes.decode("utf-8", errors="replace"))
    except Exception:
        return
    if not isinstance(msg, dict):
        return
    kind = msg.get("type")
    if kind == "resize":
        c = clamp(msg.get("cols"), 2, 500, cols)
        r = clamp(msg.get("rows"), 1, 200, rows)
        try:
            fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
        except OSError:
            pass
        send_fg_signal(signal.SIGWINCH)
    elif kind == "signal":
        sig = SIGNAL_MAP.get(msg.get("signal"))
        if sig is not None:
            send_fg_signal(sig)

while True:
    rlist = []
    wlist = []
    if master_open and len(pending_out) < MAX_BUF:
        rlist.append(master_fd)
    if stdin_open and len(pending_pty) < MAX_BUF:
        rlist.append(0)
    if ctrl_open:
        rlist.append(ctrl_fd)
    if master_open and pending_pty:
        wlist.append(master_fd)
    if pending_out:
        wlist.append(1)

    try:
        readable, writable, _ = select.select(rlist, wlist, [], 0.05)
    except InterruptedError:
        continue

    if master_fd in readable:
        try:
            data = os.read(master_fd, 16384)
            if not data:
                master_open = False
            else:
                pending_out.extend(data)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                pass
            elif exc.errno == errno.EIO:
                master_open = False
            else:
                master_open = False

    if 0 in readable:
        try:
            data = os.read(0, 16384)
            if not data:
                stdin_open = False
                if not ctrl_open:
                    send_fg_signal(signal.SIGHUP)
            else:
                pending_pty.extend(data)
        except OSError as exc:
            if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                stdin_open = False
                if not ctrl_open:
                    send_fg_signal(signal.SIGHUP)

    if ctrl_open and ctrl_fd in readable:
        try:
            data = os.read(ctrl_fd, 4096)
            if not data:
                ctrl_open = False
                try:
                    os.close(ctrl_fd)
                except OSError:
                    pass
                if not stdin_open:
                    send_fg_signal(signal.SIGHUP)
            else:
                ctrl_buf.extend(data)
                while True:
                    nl = ctrl_buf.find(b"\\n")
                    if nl == -1:
                        break
                    line = bytes(ctrl_buf[:nl])
                    del ctrl_buf[:nl + 1]
                    handle_ctrl_line(line)
        except OSError as exc:
            if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                ctrl_open = False

    if master_fd in writable and pending_pty:
        try:
            written = os.write(master_fd, pending_pty)
            if written > 0:
                del pending_pty[:written]
        except OSError as exc:
            if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                master_open = False

    if 1 in writable and pending_out:
        try:
            written = os.write(1, pending_out)
            if written > 0:
                del pending_out[:written]
        except OSError as exc:
            if exc.errno not in (errno.EAGAIN, errno.EWOULDBLOCK):
                break

    if child_status is None:
        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                child_status = status
        except ChildProcessError:
            child_status = 0

    if child_status is not None or not master_open:
        if master_open:
            deadline = time.monotonic() + 0.1
            while master_open and time.monotonic() < deadline:
                try:
                    r_drain, _, _ = select.select([master_fd], [], [], 0.02)
                except InterruptedError:
                    continue
                if not r_drain:
                    break
                try:
                    data = os.read(master_fd, 16384)
                    if not data:
                        master_open = False
                    else:
                        pending_out.extend(data)
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        break
                    master_open = False
        break

while pending_out:
    try:
        _, w_flush, _ = select.select([], [1], [], 0.5)
    except InterruptedError:
        continue
    if not w_flush:
        break
    try:
        written = os.write(1, pending_out)
        if written <= 0:
            break
        del pending_out[:written]
    except OSError as exc:
        if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
            continue
        break

if child_status is None:
    try:
        _, child_status = os.waitpid(pid, 0)
    except ChildProcessError:
        child_status = 0

try:
    os.close(master_fd)
except OSError:
    pass

sys.exit(exit_code_from_status(child_status))
`;

let cachedPythonPtySupport: boolean | undefined;

function canUsePythonPty(): boolean {
  if (cachedPythonPtySupport !== undefined) return cachedPythonPtySupport;
  const res = spawnSync(
    "python3",
    [
      "-c",
      "import errno, fcntl, json, os, pty, select, signal, struct, sys, termios; m, s = pty.openpty(); os.close(m); os.close(s)",
    ],
    {
      input: "",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 1500,
    },
  );
  cachedPythonPtySupport = res.status === 0;
  return cachedPythonPtySupport;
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

function posixQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function clampDim(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === "number" ? val : typeof val === "string" ? Number(val) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

interface TerminalSessionProcess {
  child: ChildProcess;
  pty: boolean;
  supportsResize: boolean;
  shell: string;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  signal(sig: NodeJS.Signals): void;
  kill(): void;
}

function killChildCleanly(child: ChildProcess, ctrlPipe?: Writable | null): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (ctrlPipe && !ctrlPipe.destroyed) {
      ctrlPipe.end();
    }
  } catch {
    // ignore
  }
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

function spawnTerminalProcess(
  cwd: string,
  env: Record<string, string>,
  shellBin: string,
  cols: number,
  rows: number,
): TerminalSessionProcess {
  if (canUsePythonPty()) {
    const child = spawn(
      "python3",
      ["-u", "-c", PY_PTY_BRIDGE, shellBin, String(cols), String(rows)],
      {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      },
    );
    const ctrlPipe = (child.stdio[3] as Writable | undefined) ?? null;
    ctrlPipe?.on("error", () => {
      // Ignore EPIPE on shutdown
    });
    child.stdin?.on("error", () => {
      // Ignore EPIPE on shutdown
    });

    const sendCtrl = (payload: Record<string, unknown>) => {
      if (ctrlPipe && !ctrlPipe.destroyed && ctrlPipe.writable) {
        try {
          ctrlPipe.write(`${JSON.stringify(payload)}\n`);
        } catch {
          // ignore
        }
      }
    };

    return {
      child,
      pty: true,
      supportsResize: true,
      shell: shellBin,
      write(data: string) {
        if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(data);
        }
      },
      resize(nextCols: number, nextRows: number) {
        sendCtrl({ type: "resize", cols: nextCols, rows: nextRows });
      },
      signal(sig: NodeJS.Signals) {
        if (ctrlPipe && !ctrlPipe.destroyed && ctrlPipe.writable) {
          sendCtrl({ type: "signal", signal: sig });
          return;
        }
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      },
      kill() {
        killChildCleanly(child, ctrlPipe);
      },
    };
  }

  if (canUseScriptPty()) {
    const child =
      process.platform === "linux"
        ? spawn("script", ["-qfc", `${posixQuote(shellBin)} -i`, "/dev/null"], {
            cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
          })
        : spawn("script", ["-q", "/dev/null", shellBin, "-i"], {
            cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
          });
    return {
      child,
      pty: true,
      supportsResize: false,
      shell: shellBin,
      write(data: string) {
        if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
          child.stdin.write(data);
        }
      },
      resize() {
        // script(1) does not expose a side-channel for TIOCSWINSZ.
      },
      signal(sig: NodeJS.Signals) {
        try {
          child.kill(sig);
        } catch {
          // ignore
        }
      },
      kill() {
        killChildCleanly(child);
      },
    };
  }

  const child = spawn(shellBin, ["-i"], {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  return {
    child,
    pty: false,
    supportsResize: false,
    shell: shellBin,
    write(data: string) {
      if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(data);
      }
    },
    resize() {
      // Pipe-mode shells have no PTY to resize.
    },
    signal(sig: NodeJS.Signals) {
      try {
        child.kill(sig);
      } catch {
        // ignore
      }
    },
    kill() {
      killChildCleanly(child);
    },
  };
}

function sendFrame(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

/**
 * Create a standalone WebSocket upgrade handler for `/api/terminal` that spawns
 * an interactive PTY shell in `options.cwd` with sanitized proxy/CA environment.
 */
export function attachTerminalWebSocket(
  options: AttachTerminalWebSocketOptions,
): TerminalWebSocketHandler {
  const cwd = resolve(options.cwd);
  const wss = new WebSocketServer({ noServer: true });
  const activeSessions = new Set<{
    ws: WebSocket;
    proc: TerminalSessionProcess;
    clearTimers: () => void;
  }>();

  wss.on("connection", (ws: WebSocket, req?: IncomingMessage) => {
    const reqUrl = new URL(req?.url ?? "/", "http://localhost");
    const initialCols = clampDim(reqUrl.searchParams.get("cols"), 2, 500, 80);
    const initialRows = clampDim(reqUrl.searchParams.get("rows"), 1, 200, 24);

    const shellBin = resolveInteractiveShell(options.shell);
    const env = buildTerminalEnv(options, shellBin);
    const proc = spawnTerminalProcess(cwd, env, shellBin, initialCols, initialRows);
    const decoder = new StringDecoder("utf8");

    let drainTimer: ReturnType<typeof setInterval> | undefined;
    const clearTimers = () => {
      if (drainTimer) {
        clearInterval(drainTimer);
        drainTimer = undefined;
      }
    };

    const session = { ws, proc, clearTimers };
    activeSessions.add(session);

    sendFrame(ws, {
      type: "ready",
      pty: proc.pty,
      supportsResize: proc.supportsResize,
      cols: initialCols,
      rows: initialRows,
      shell: proc.shell,
    });

    const scheduleDrainResume = () => {
      if (drainTimer) return;
      drainTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount < 262_144) {
          clearTimers();
          if (proc.child.stdout?.isPaused()) proc.child.stdout.resume();
          if (proc.child.stderr?.isPaused()) proc.child.stderr.resume();
        }
      }, 20);
      drainTimer.unref?.();
    };

    const onData = (chunk: Buffer) => {
      const text = decoder.write(chunk);
      if (text) {
        sendFrame(ws, { type: "output", data: text });
      }
      if (ws.bufferedAmount > 1_048_576) {
        proc.child.stdout?.pause();
        proc.child.stderr?.pause();
        scheduleDrainResume();
      }
    };
    proc.child.stdout?.on("data", onData);
    proc.child.stderr?.on("data", onData);

    proc.child.on("error", (err) => {
      sendFrame(ws, { type: "error", message: err.message });
    });

    proc.child.on("exit", (code, signal) => {
      clearTimers();
      activeSessions.delete(session);
      const tail = decoder.end();
      if (tail) {
        sendFrame(ws, { type: "output", data: tail });
      }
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
        proc.write(text);
        return;
      }

      if (!parsed || typeof parsed !== "object") {
        proc.write(text);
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
        if (!proc.pty && frame.data === "\x03") {
          proc.signal("SIGINT");
          return;
        }
        proc.write(frame.data);
        return;
      }

      if (frame.type === "signal" && typeof frame.signal === "string") {
        const sig = frame.signal as NodeJS.Signals;
        if (ALLOWED_SIGNALS.has(sig)) {
          proc.signal(sig);
        }
        return;
      }

      if (frame.type === "resize") {
        const cols = clampDim(frame.cols, 2, 500, initialCols);
        const rows = clampDim(frame.rows, 1, 200, initialRows);
        proc.resize(cols, rows);
        return;
      }
    });

    ws.on("close", () => {
      clearTimers();
      activeSessions.delete(session);
      proc.kill();
    });

    ws.on("error", () => {
      clearTimers();
      activeSessions.delete(session);
      proc.kill();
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
        session.clearTimers();
        activeSessions.delete(session);
        session.proc.kill();
        if (session.ws.readyState === WebSocket.OPEN) {
          session.ws.terminate();
        }
      }
      wss.close();
    },
  };
}
