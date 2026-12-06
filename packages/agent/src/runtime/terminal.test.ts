import { createServer, type Server } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { attachTerminalWebSocket, type TerminalWebSocketHandler } from "./terminal.js";

interface ReadyFrame {
  type: "ready";
  pty: boolean;
  supportsResize: boolean;
  cols: number;
  rows: number;
  shell: string;
}

interface TermSession {
  ws: WebSocket;
  chunks: string[];
  ready: Promise<ReadyFrame>;
  waitFor(needle: string, timeoutMs?: number): Promise<string>;
  sendInput(data: string): void;
  sendResize(cols: number, rows: number): void;
  waitForExit(timeoutMs?: number): Promise<{ code?: number | null; signal?: string | null }>;
}

async function openTermSession(
  port: number,
  query = "",
): Promise<TermSession> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/terminal${query}`);
  const chunks: string[] = [];
  let resolveReady!: (frame: ReadyFrame) => void;
  const ready = new Promise<ReadyFrame>((r) => {
    resolveReady = r;
  });
  let exitFrame: { code?: number | null; signal?: string | null } | undefined;
  let resolveExit: ((frame: { code?: number | null; signal?: string | null }) => void) | undefined;

  ws.on("message", (raw) => {
    const frame = JSON.parse(raw.toString("utf8")) as {
      type: string;
      data?: string;
      code?: number | null;
      signal?: string | null;
      pty?: boolean;
      supportsResize?: boolean;
      cols?: number;
      rows?: number;
      shell?: string;
    };
    if (frame.type === "ready") {
      resolveReady(frame as ReadyFrame);
    } else if (frame.type === "output" && typeof frame.data === "string") {
      chunks.push(frame.data);
    } else if (frame.type === "exit") {
      exitFrame = { code: frame.code, signal: frame.signal };
      resolveExit?.(exitFrame);
    }
  });

  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.once("open", () => resolveOpen());
    ws.once("error", rejectOpen);
  });

  return {
    ws,
    chunks,
    ready,
    async waitFor(needle: string, timeoutMs = 5000): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const joined = chunks.join("");
        if (joined.includes(needle)) return joined;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(
        `Timed out waiting for ${JSON.stringify(needle)} in terminal output:\n${chunks.join("")}`,
      );
    },
    sendInput(data: string) {
      ws.send(JSON.stringify({ type: "input", data }));
    },
    sendResize(cols: number, rows: number) {
      ws.send(JSON.stringify({ type: "resize", cols, rows }));
    },
    async waitForExit(timeoutMs = 5000) {
      if (exitFrame) return exitFrame;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Timed out waiting for exit frame")), timeoutMs);
        resolveExit = (frame) => {
          clearTimeout(timer);
          resolve(frame);
        };
      });
    },
  };
}

describe("attachTerminalWebSocket PTY runtime", () => {
  let rootDir: string;
  const openSockets: WebSocket[] = [];
  const servers: Server[] = [];
  const handlers: TerminalWebSocketHandler[] = [];

  beforeAll(async () => {
    rootDir = await mkdtemp(join(tmpdir(), "umw-terminal-test-"));
  });

  afterEach(async () => {
    for (const ws of openSockets.splice(0)) {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.terminate();
      }
    }
    for (const h of handlers.splice(0)) {
      h.close();
    }
    for (const srv of servers.splice(0)) {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  afterAll(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  async function startServer(envOverrides?: Record<string, string>) {
    const handler = attachTerminalWebSocket({
      cwd: rootDir,
      shell: "/bin/sh",
      env: envOverrides,
    });
    handlers.push(handler);
    const srv = createServer((_req, res) => res.writeHead(404).end());
    srv.on("upgrade", (req, socket, head) => {
      if (!handler.handleUpgrade(req, socket, head)) {
        socket.destroy();
      }
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    servers.push(srv);
    const port = (srv.address() as { port: number }).port;
    return { port, handler };
  }

  it("allocates a real TTY and applies initial query-string dimensions", async () => {
    const { port } = await startServer();
    const session = await openTermSession(port, "?cols=111&rows=37");
    openSockets.push(session.ws);

    const ready = await session.ready;
    expect(ready.pty).toBe(true);
    expect(ready.supportsResize).toBe(true);
    expect(ready.cols).toBe(111);
    expect(ready.rows).toBe(37);

    session.sendInput(
      'test -t 0 && test -t 1 && printf "IS_%s\\n" "TTY_OK"; tty; printf "SIZE_%s=%s\\n" "VAL" "$(stty size)"\n',
    );

    const out = await session.waitFor("SIZE_VAL=37 111");
    expect(out).toContain("IS_TTY_OK");
    expect(out).toMatch(/\/dev\/(ttys|pts\/)/);
  });

  it("applies dynamic resize (TIOCSWINSZ + SIGWINCH) to running processes", async () => {
    const { port } = await startServer();
    const session = await openTermSession(port, "?cols=80&rows=24");
    openSockets.push(session.ws);
    await session.ready;

    session.sendInput('printf "BEFORE_%s=%s\\n" "SZ" "$(stty size)"\n');
    await session.waitFor("BEFORE_SZ=24 80");

    session.sendInput(
      'sleep 0.25; printf "AFTER_%s=%s\\n" "SZ" "$(stty size)"\n',
    );
    await new Promise((r) => setTimeout(r, 80));
    session.sendResize(140, 45);

    const out = await session.waitFor("AFTER_SZ=45 140");
    expect(out).toContain("AFTER_SZ=45 140");
  });

  it("preserves raw ANSI truecolor, alternate screen escapes, and multi-byte UTF-8", async () => {
    const { port } = await startServer();
    const session = await openTermSession(port);
    openSockets.push(session.ws);
    await session.ready;

    session.sendInput(
      'printf "\\033[?1049h\\033[38;2;255;128;0mANSI_%s\\033[0m\\033[?1049l\\n" "TRUECOLOR_DONE"\n',
    );
    const out1 = await session.waitFor("ANSI_TRUECOLOR_DONE");
    expect(out1).toContain("\x1b[?1049h");
    expect(out1).toContain("\x1b[38;2;255;128;0m");
    expect(out1).toContain("\x1b[?1049l");

    session.sendInput('printf "BOX=╭─╮│╰─╯ SPIN=⠋⠙⠹ %s\\n" "UTF8_OK"\n');
    const out2 = await session.waitFor("⠋⠙⠹ UTF8_OK");
    expect(out2).toContain("BOX=╭─╮│╰─╯ SPIN=⠋⠙⠹ UTF8_OK");
    expect(out2).not.toContain("\uFFFD");
  });

  it("interrupts foreground commands with Ctrl+C without killing the shell session", async () => {
    const { port } = await startServer();
    const session = await openTermSession(port);
    openSockets.push(session.ws);
    await session.ready;

    session.sendInput("sleep 30\n");
    await new Promise((r) => setTimeout(r, 100));
    session.sendInput("\x03");
    await new Promise((r) => setTimeout(r, 80));
    session.sendInput('printf "AFTER_%s_ALIVE\\n" "SIGINT"\n');

    const out = await session.waitFor("AFTER_SIGINT_ALIVE");
    expect(out).toContain("AFTER_SIGINT_ALIVE");
  });

  it("sanitizes host secrets while preserving proxy vars, exits cleanly, and cleans up on disconnect", async () => {
    const prevSecret = process.env.UMW_TERM_TEST_SECRET;
    process.env.UMW_TERM_TEST_SECRET = "super-secret-value";
    try {
      const { port } = await startServer({
        HTTPS_PROXY: "http://127.0.0.1:7453",
      });
      const session1 = await openTermSession(port);
      openSockets.push(session1.ws);
      await session1.ready;

      session1.sendInput(
        'printf "SEC=%s PROXY=%s %s\\n" "${UMW_TERM_TEST_SECRET:-UNSET}" "$HTTPS_PROXY" "ENV_OK"\n',
      );
      const out = await session1.waitFor("PROXY=http://127.0.0.1:7453 ENV_OK");
      expect(out).toContain("SEC=UNSET");
      expect(out).not.toContain("super-secret-value");

      const closePromise = new Promise<void>((r) => session1.ws.once("close", () => r()));
      session1.sendInput("exit 0\n");
      const exitFrame = await session1.waitForExit();
      await closePromise;
      expect(exitFrame.code).toBe(0);

      // Disconnect cleanup: closing WS terminates a running session without hanging
      const session2 = await openTermSession(port);
      openSockets.push(session2.ws);
      await session2.ready;
      session2.sendInput("sleep 30\n");
      await new Promise((r) => setTimeout(r, 80));
      session2.ws.close();
      await new Promise((r) => setTimeout(r, 150));
      expect(session2.ws.readyState).toBe(WebSocket.CLOSED);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.UMW_TERM_TEST_SECRET;
      } else {
        process.env.UMW_TERM_TEST_SECRET = prevSecret;
      }
    }
  });
});
