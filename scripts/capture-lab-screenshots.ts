#!/usr/bin/env node
/**
 * Reproducible screenshot generator for all 23 `examples/NN-*` labs.
 *
 * - For live HTTP/Shell/UI labs (13, 28, 29, 30, 31, 32): boots the real offline
 *   lab server on ephemeral ports, triggers a realistic interaction, and captures
 *   a 1280x800 (@2x) browser screenshot via headless Google Chrome CDP.
 * - For CLI, protocol, eval, and proposed labs (06-12, 14-19, 23-25, 27): executes
 *   each built lab's real offline `smoke` command with API keys stripped, combines
 *   the authentic PASS transcript with a tailored architecture flow diagram styled
 *   in the canonical TheFocus.AI Dark & Amber `design.md` palette, and renders a
 *   crisp 1280x800 (@2x) PNG via headless Chrome.
 *
 * Usage:
 *   pnpm exec tsx scripts/capture-lab-screenshots.ts
 *   pnpm exec tsx scripts/capture-lab-screenshots.ts --only 31,32
 */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { parseArgs } from "node:util";

const execFileAsync = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");
const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not acquire ephemeral port")));
        return;
      }
      const p = addr.port;
      srv.close(() => resolvePort(p));
    });
  });
}

function cleanOfflineEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/(^|_)(API_KEY|TOKEN|SECRET)$/i.test(key) && key !== "SHELL") {
      delete env[key];
    }
  }
  return env;
}

async function waitForHttp(url: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class ChromeCdp {
  private proc: ChildProcess;
  private userDataDir: string;
  private ws!: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(proc: ChildProcess, userDataDir: string) {
    this.proc = proc;
    this.userDataDir = userDataDir;
  }

  static async launch(): Promise<ChromeCdp> {
    if (!existsSync(CHROME_PATH)) {
      throw new Error(`Google Chrome not found at ${CHROME_PATH}`);
    }
    const port = await freePort();
    const userDataDir = mkdtempSync(join(tmpdir(), "umwelten-cdp-"));
    const proc = spawn(
      CHROME_PATH,
      [
        "--headless=new",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${userDataDir}`,
        "--window-size=1280,800",
        "--force-device-scale-factor=2",
        "--disable-gpu",
        "--no-first-run",
        "--no-default-browser-check",
        "--hide-scrollbars",
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const cdp = new ChromeCdp(proc, userDataDir);
    await waitForHttp(`http://127.0.0.1:${port}/json/version`, 15_000);
    const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{
      type: string;
      webSocketDebuggerUrl: string;
    }>;
    const pageTarget = targets.find((t) => t.type === "page") ?? targets[0];
    if (!pageTarget?.webSocketDebuggerUrl) {
      throw new Error("Chrome CDP returned no debuggable page target");
    }
    await cdp.connect(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 800,
      deviceScaleFactor: 2,
      mobile: false,
    });
    return cdp;
  }

  private async connect(wsUrl: string): Promise<void> {
    this.ws = new WebSocket(wsUrl);
    await new Promise<void>((resolveConn, rejectConn) => {
      this.ws.onopen = () => resolveConn();
      this.ws.onerror = (err) => rejectConn(new Error(`WS error: ${String(err)}`));
      this.ws.onmessage = (ev) => {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          result?: unknown;
          error?: { message?: string };
        };
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (entry) {
            this.pending.delete(msg.id);
            if (msg.error) entry.reject(new Error(msg.error.message || "CDP error"));
            else entry.resolve(msg.result);
          }
        }
      };
    });
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res as (v: unknown) => void, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async goto(url: string, waitMs = 650): Promise<void> {
    await this.send("Page.navigate", { url });
    await this.eval(
      `new Promise((resolve) => {
        if (document.readyState === "complete") return setTimeout(resolve, 150);
        window.addEventListener("load", () => setTimeout(resolve, 150), { once: true });
        setTimeout(resolve, 4000);
      })`,
    );
    await this.eval(`document.fonts ? document.fonts.ready.catch(() => {}) : Promise.resolve()`);
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  }

  async eval<T = unknown>(expression: string): Promise<T> {
    const res = (await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    })) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval exception",
      );
    }
    return res.result?.value as T;
  }

  async waitFor(fnExpr: string, timeoutMs = 15_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const ok = await this.eval<boolean>(`Boolean(${fnExpr})`);
      if (ok) return;
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out waiting for condition: ${fnExpr}`);
  }

  async screenshot(outPath: string): Promise<void> {
    const { data } = await this.send<{ data: string }>("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    writeFileSync(outPath, Buffer.from(data, "base64"));
  }

  async close(): Promise<void> {
    try {
      this.ws?.close();
    } catch {}
    if (!this.proc.killed) {
      this.proc.kill("SIGKILL");
    }
    try {
      rmSync(this.userDataDir, {
        recursive: true,
        force: true,
        maxRetries: 6,
        retryDelay: 100,
      });
    } catch {}
  }
}

function spawnTsx(args: string[], extraEnv: Record<string, string> = {}): ChildProcess {
  return spawn("pnpm", ["exec", "tsx", ...args], {
    cwd: ROOT,
    env: { ...cleanOfflineEnv(), ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function stopChild(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  proc.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 350));
  if (proc.exitCode === null) proc.kill("SIGKILL");
}

function parseLabMeta(slug: string): {
  num: string;
  title: string;
  track: string;
  status: string;
  tests: string;
  run: string;
  smoke: string;
} {
  const md = readFileSync(join(ROOT, "examples", slug, "README.md"), "utf8");
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
  const data: Record<string, string> = {};
  for (const line of fm.split(/\r?\n/)) {
    const m = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (m) data[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1");
  }
  return {
    num: slug.slice(0, 2),
    title: data.title || slug,
    track: data.track || "durable-runtime",
    status: data.status || "built",
    tests: data.tests || "",
    run: data.run || "",
    smoke: data.smoke || "",
  };
}

function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function runOfflineSmokeText(_slug: string, smokeCmd: string): Promise<{ ok: boolean; lines: string[]; durationMs: number }> {
  if (!smokeCmd) return { ok: true, lines: ["PROPOSED SPEC — see PROMPT.md for full harness design"], durationMs: 0 };
  const t0 = Date.now();
  const [bin, ...args] = smokeCmd.split(/\s+/);
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: ROOT,
      env: cleanOfflineEnv(),
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const combined = `${stdout}\n${stderr}`
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    return { ok: true, lines: combined.slice(-18), durationMs: Date.now() - t0 };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    const lines = `${e.stdout ?? ""}\n${e.stderr ?? ""}\n${e.message ?? ""}`
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0)
      .slice(-18);
    return { ok: false, lines, durationMs: Date.now() - t0 };
  }
}

function trackTitle(slug: string, rawTrack: string): string {
  const map: Record<string, string> = {
    "durable-runtime": "Durable Runtime",
    protocols: "Protocols & Multi-Agent",
    surfaces: "Workbench & Surfaces",
    voice: "Conversational Voice",
    "evals-specs": "Evals, Specs & Verification",
  };
  return map[rawTrack] ?? (slug.startsWith("29") || slug.startsWith("30") || slug.startsWith("31") ? "Conversational Voice" : rawTrack);
}

function renderLabDiagramSvg(slug: string): string {
  // Common SVG helpers — zero Lab NN labels, bold 18–44px typography, sharp 0px geometry
  const C = {
    ink: "#0E1014",
    deep: "#141820",
    slate: "#1A1E26",
    raised: "#222834",
    border: "#363D4B",
    strong: "#4E5768",
    cream: "#F3F1EA",
    muted: "#9AA0AC",
    amber: "#F2B33D",
    amberBg: "#2B2212",
    green: "#4ADE80",
    greenBg: "#12291E",
    red: "#F87171",
    redBg: "#2E1519",
    blue: "#60A5FA",
    blueBg: "#132238",
    purple: "#C084FC",
    purpleBg: "#241736",
  };
  const defs = `<defs>
    <marker id="arr-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.amber}"/>
    </marker>
    <marker id="arr-green" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.green}"/>
    </marker>
    <marker id="arr-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.blue}"/>
    </marker>
    <marker id="arr-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.red}"/>
    </marker>
    <marker id="arr-muted" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="${C.strong}"/>
    </marker>
    <pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#181D26" stroke-width="1"/>
    </pattern>
  </defs>`;
  const bg = `<rect width="1200" height="530" fill="${C.deep}" stroke="${C.border}" stroke-width="2"/><rect width="1200" height="530" fill="url(#grid)" opacity="0.65"/>`;

  let body = "";
  switch (slug) {
    case "06-durable-crash-resume":
      body = `
        <!-- Worker #1 -->
        <rect x="65" y="70" width="330" height="220" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="90" y="112" fill="${C.amber}" font-size="16" font-weight="700" font-family="monospace">PROCESS #1</text>
        <text x="90" y="152" fill="${C.cream}" font-size="28" font-weight="700">Turn 1 + write()</text>
        <text x="90" y="190" fill="${C.muted}" font-size="19">Tool succeeds, entries flushed</text>
        <rect x="90" y="218" width="275" height="44" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="108" y="247" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">write(marker) COMMITTED</text>

        <!-- Lightning Fracture -->
        <polygon points="485,80 555,80 518,165 572,165 470,295 505,195 452,195" fill="${C.red}"/>
        <rect x="425" y="302" width="190" height="40" fill="${C.redBg}" stroke="${C.red}" stroke-width="2"/>
        <text x="520" y="328" text-anchor="middle" fill="${C.red}" font-size="18" font-weight="700" font-family="monospace">⚡ SIGKILL</text>

        <!-- Worker #2 -->
        <rect x="655" y="70" width="480" height="220" fill="${C.slate}" stroke="${C.green}" stroke-width="3"/>
        <text x="685" y="112" fill="${C.green}" font-size="16" font-weight="700" font-family="monospace">PROCESS #2 · REOPEN &amp; RESUME()</text>
        <text x="685" y="152" fill="${C.cream}" font-size="28" font-weight="700">Continues From Ledger</text>
        <text x="685" y="190" fill="${C.muted}" font-size="19">Skipped completed write · finished answer</text>
        <rect x="685" y="218" width="415" height="44" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="2"/>
        <text x="892" y="247" text-anchor="middle" fill="${C.amber}" font-size="19" font-weight="700" font-family="monospace">write() RE-RUNS = 0</text>

        <!-- SQLite Ledger Span -->
        <rect x="65" y="375" width="1070" height="105" fill="${C.ink}" stroke="${C.amber}" stroke-width="3"/>
        <text x="95" y="418" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">DURABLE JOURNAL // AGENT.SQLITE</text>
        <text x="95" y="454" fill="${C.cream}" font-size="24" font-weight="700">6 pre-crash entries preserved across process death</text>
        <line x1="230" y1="290" x2="230" y2="370" stroke="${C.amber}" stroke-width="3" marker-end="url(#arr-amber)"/>
        <line x1="895" y1="375" x2="895" y2="298" stroke="${C.green}" stroke-width="3" marker-end="url(#arr-green)"/>
      `;
      break;

    case "07-durable-forks":
      body = `
        <!-- Root Spine -->
        <text x="85" y="95" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">ROOT CONVERSATION (PARENT)</text>
        <rect x="85" y="120" width="210" height="100" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="190" y="165" text-anchor="middle" fill="${C.cream}" font-size="26" font-weight="700">Entry #1</text>
        <text x="190" y="196" text-anchor="middle" fill="${C.muted}" font-size="16" font-family="monospace">Turn 1 Answer</text>

        <line x1="295" y1="170" x2="415" y2="170" stroke="${C.muted}" stroke-width="4" marker-end="url(#arr-muted)"/>
        <rect x="425" y="120" width="210" height="100" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="530" y="165" text-anchor="middle" fill="${C.cream}" font-size="26" font-weight="700">Entry #2</text>
        <text x="530" y="196" text-anchor="middle" fill="${C.muted}" font-size="16" font-family="monospace">Fork Anchor</text>

        <line x1="635" y1="170" x2="755" y2="170" stroke="${C.muted}" stroke-width="4" marker-end="url(#arr-muted)"/>
        <rect x="765" y="120" width="230" height="100" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="880" y="165" text-anchor="middle" fill="${C.cream}" font-size="26" font-weight="700">Entry #3</text>
        <text x="880" y="196" text-anchor="middle" fill="${C.green}" font-size="16" font-family="monospace">Parent Untouched</text>

        <!-- Fork Branch -->
        <path d="M 530 220 L 530 335 L 650 335" fill="none" stroke="${C.amber}" stroke-width="5" marker-end="url(#arr-amber)"/>
        <circle cx="530" cy="220" r="10" fill="${C.amber}"/>
        <rect x="665" y="275" width="465" height="140" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="695" y="318" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">FORK CONVERSATION (1 POINTER ROW)</text>
        <text x="695" y="362" fill="${C.cream}" font-size="28" font-weight="700">fork(atEntryId) &rarr; Fork E1</text>
        <text x="695" y="395" fill="${C.muted}" font-size="18">Reads parent prefix via pointer · writes only own delta</text>

        <!-- Big Hero Metric -->
        <rect x="85" y="295" width="380" height="120" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="275" y="355" text-anchor="middle" fill="${C.green}" font-size="44" font-weight="700" font-family="monospace">0 COPIED</text>
        <text x="275" y="392" text-anchor="middle" fill="${C.cream}" font-size="18">SQLite rows duplicated on fork</text>
      `;
      break;

    case "27-side-questions-on-a-fork":
      body = `
        <!-- Left Main Spine -->
        <rect x="75" y="55" width="430" height="420" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="105" y="98" fill="${C.cream}" font-size="18" font-weight="700" font-family="monospace">MAIN THREAD (WITH TOOLS)</text>
        <rect x="105" y="122" width="370" height="82" fill="${C.deep}" stroke="${C.amber}" stroke-width="3"/>
        <text x="125" y="158" fill="${C.amber}" font-size="20" font-weight="700">Beat #1 (Finished Answer)</text>
        <text x="125" y="186" fill="${C.muted}" font-size="16">read · write · bash enabled</text>
        <rect x="105" y="232" width="370" height="82" fill="${C.deep}" stroke="${C.strong}" stroke-width="2"/>
        <text x="125" y="268" fill="${C.cream}" font-size="20" font-weight="700">Beat #2 Continues Normally</text>
        <text x="125" y="296" fill="${C.muted}" font-size="16">0 side-question contamination</text>
        <rect x="105" y="344" width="370" height="96" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="290" y="388" text-anchor="middle" fill="${C.green}" font-size="22" font-weight="700">MAIN LEDGER PURE</text>
        <text x="290" y="420" text-anchor="middle" fill="${C.cream}" font-size="16">Future context unaffected</text>

        <!-- Arrow Forking Off Beat 1 -->
        <path d="M 475 163 L 615 163" fill="none" stroke="${C.amber}" stroke-width="5" stroke-dasharray="10 6" marker-end="url(#arr-amber)"/>

        <!-- Right Tool-Less Lens Fork -->
        <rect x="630" y="55" width="495" height="420" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="660" y="98" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">SIDE LENS FORK · 1 PER BEAT</text>
        <rect x="660" y="125" width="435" height="68" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="877" y="168" text-anchor="middle" fill="${C.red}" font-size="28" font-weight="700" font-family="monospace">tools: []  // LOCKED OUT</text>

        <rect x="660" y="220" width="435" height="98" fill="${C.slate}" stroke="${C.strong}" stroke-width="2"/>
        <text x="682" y="258" fill="${C.cream}" font-size="21" font-weight="700">Q1: "Why did we choose X?"</text>
        <text x="682" y="290" fill="${C.muted}" font-size="17">&rarr; Sees only up to Beat #1 answer</text>

        <rect x="660" y="340" width="435" height="98" fill="${C.slate}" stroke="${C.strong}" stroke-width="2"/>
        <text x="682" y="378" fill="${C.cream}" font-size="21" font-weight="700">Q2: Follow-up on same fork</text>
        <text x="682" y="410" fill="${C.green}" font-size="17">&rarr; Builds thread · never calls a tool</text>
      `;
      break;

    case "08-durable-cron-eviction":
      body = `
        <!-- Phase 1 -->
        <rect x="65" y="75" width="280" height="230" fill="${C.slate}" stroke="${C.amber}" stroke-width="3"/>
        <text x="90" y="118" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">01 // SCHEDULE ARMED</text>
        <text x="90" y="166" fill="${C.cream}" font-size="30" font-weight="700" font-family="monospace">* * * * *</text>
        <text x="90" y="206" fill="${C.muted}" font-size="18">AgentCronTask sleeps</text>
        <rect x="90" y="234" width="230" height="44" fill="${C.deep}" stroke="${C.border}" stroke-width="2"/>
        <text x="205" y="262" text-anchor="middle" fill="${C.cream}" font-size="16" font-family="monospace">wake().at = T + 60s</text>

        <!-- Phase 2 Dashed RAM Void -->
        <line x1="345" y1="190" x2="430" y2="190" stroke="${C.amber}" stroke-width="4" marker-end="url(#arr-amber)"/>
        <rect x="440" y="75" width="320" height="230" fill="${C.ink}" stroke="${C.strong}" stroke-width="3" stroke-dasharray="10 8"/>
        <text x="600" y="118" text-anchor="middle" fill="${C.muted}" font-size="17" font-weight="700" font-family="monospace">02 // EVICTED FROM RAM</text>
        <circle cx="600" cy="195" r="52" fill="${C.slate}" stroke="${C.amber}" stroke-width="4"/>
        <line x1="600" y1="195" x2="600" y2="160" stroke="${C.amber}" stroke-width="4"/>
        <line x1="600" y1="195" x2="628" y2="210" stroke="${C.cream}" stroke-width="4"/>
        <text x="600" y="280" text-anchor="middle" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">+60s CLOCK WARP</text>

        <!-- Phase 3 -->
        <line x1="760" y1="190" x2="845" y2="190" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <rect x="855" y="75" width="280" height="230" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="880" y="118" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">03 // RELOAD &amp; FIRE</text>
        <text x="880" y="166" fill="${C.cream}" font-size="28" font-weight="700">Woken On Time</text>
        <text x="880" y="206" fill="${C.muted}" font-size="18">Transparent host reload</text>
        <rect x="880" y="234" width="230" height="44" fill="${C.deep}" stroke="${C.green}" stroke-width="2"/>
        <text x="995" y="262" text-anchor="middle" fill="${C.green}" font-size="16" font-family="monospace">RE-ARMED T + 120s ✓</text>

        <!-- Bottom SQLite Bar -->
        <rect x="65" y="365" width="1070" height="105" fill="${C.slate}" stroke="${C.amber}" stroke-width="3"/>
        <text x="600" y="410" text-anchor="middle" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">DURABLE SQLITE TIMER SURVIVES IDLE EVICTION</text>
        <text x="600" y="446" text-anchor="middle" fill="${C.cream}" font-size="22">Host drops agent memory to 0 bytes, then reloads cleanly on wake deadline</text>
      `;
      break;

    case "09-repo-guards":
      body = `
        <!-- Left Agent & Owned -->
        <rect x="65" y="70" width="380" height="390" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="95" y="115" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">OWNED WORKSPACE (R/W)</text>
        <text x="95" y="162" fill="${C.cream}" font-size="30" font-weight="700">agent.git/</text>
        <text x="95" y="202" fill="${C.muted}" font-size="18">Full read &amp; write permitted</text>
        <rect x="95" y="245" width="320" height="75" fill="${C.deep}" stroke="${C.green}" stroke-width="2"/>
        <text x="255" y="292" text-anchor="middle" fill="${C.green}" font-size="22" font-weight="700" font-family="monospace">read(mounted) &rarr; OK ✓</text>
        <rect x="95" y="345" width="320" height="75" fill="${C.deep}" stroke="${C.green}" stroke-width="2"/>
        <text x="255" y="392" text-anchor="middle" fill="${C.green}" font-size="22" font-weight="700" font-family="monospace">write(owned) &rarr; OK ✓</text>

        <!-- Center Shield Wall -->
        <rect x="520" y="45" width="160" height="440" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="4"/>
        <text x="600" y="140" text-anchor="middle" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">REPO</text>
        <text x="600" y="172" text-anchor="middle" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">SCOPE</text>
        <text x="600" y="204" text-anchor="middle" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">GUARD</text>
        <rect x="545" y="245" width="110" height="65" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="600" y="286" text-anchor="middle" fill="${C.red}" font-size="26" font-weight="700" font-family="monospace">DENY</text>

        <!-- Arrows -->
        <line x1="445" y1="160" x2="740" y2="160" stroke="${C.green}" stroke-width="5" marker-end="url(#arr-green)"/>
        <line x1="445" y1="280" x2="515" y2="280" stroke="${C.red}" stroke-width="5" marker-end="url(#arr-red)"/>

        <!-- Right Mounted Repo -->
        <rect x="755" y="70" width="380" height="390" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="785" y="115" fill="${C.red}" font-size="18" font-weight="700" font-family="monospace">MOUNTED LIBRARY (READ-ONLY)</text>
        <text x="785" y="162" fill="${C.cream}" font-size="30" font-weight="700">mounted-lib/</text>
        <text x="785" y="202" fill="${C.muted}" font-size="18">Protected against tool edits</text>
        <rect x="785" y="245" width="320" height="75" fill="${C.deep}" stroke="${C.red}" stroke-width="2"/>
        <text x="945" y="292" text-anchor="middle" fill="${C.red}" font-size="21" font-weight="700" font-family="monospace">write(mounted) BLOCKED ✕</text>
        <rect x="785" y="345" width="320" height="75" fill="${C.deep}" stroke="${C.amber}" stroke-width="2"/>
        <text x="945" y="392" text-anchor="middle" fill="${C.amber}" font-size="21" font-weight="700" font-family="monospace">SHA256 UNCHANGED ✓</text>
      `;
      break;

    case "12-durable-store-as-explorations":
      body = `
        <!-- Left SQLite Store -->
        <rect x="70" y="95" width="300" height="340" fill="${C.slate}" stroke="${C.amber}" stroke-width="3"/>
        <text x="220" y="145" text-anchor="middle" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">SOURCE STORE</text>
        <text x="220" y="195" text-anchor="middle" fill="${C.cream}" font-size="34" font-weight="700">agent.sqlite</text>
        <rect x="105" y="235" width="230" height="55" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="220" y="270" text-anchor="middle" fill="${C.green}" font-size="19" font-weight="700" font-family="monospace">READ-ONLY LOCK</text>
        <text x="220" y="345" text-anchor="middle" fill="${C.muted}" font-size="18">Zero mutations on scan</text>
        <text x="220" y="378" text-anchor="middle" fill="${C.muted}" font-size="18">File mtime &amp; bytes intact</text>

        <!-- Bezier Projection Fan-out -->
        <rect x="445" y="220" width="205" height="90" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="547" y="260" text-anchor="middle" fill="${C.amber}" font-size="16" font-weight="700" font-family="monospace">@UMWELTEN/SESSIONS</text>
        <text x="547" y="290" text-anchor="middle" fill="${C.cream}" font-size="20" font-weight="700">Projector</text>
        <line x1="370" y1="265" x2="438" y2="265" stroke="${C.amber}" stroke-width="4" marker-end="url(#arr-amber)"/>

        <path d="M 650 245 C 710 245, 710 115, 770 115" fill="none" stroke="${C.blue}" stroke-width="4" marker-end="url(#arr-blue)"/>
        <path d="M 650 265 L 770 265" fill="none" stroke="${C.amber}" stroke-width="4" marker-end="url(#arr-amber)"/>
        <path d="M 650 285 C 710 285, 710 415, 770 415" fill="none" stroke="${C.purple}" stroke-width="4" marker-end="url(#arr-blue)"/>

        <!-- 3 Exploration Cards -->
        <rect x="780" y="65" width="350" height="110" fill="${C.blueBg}" stroke="${C.blue}" stroke-width="3"/>
        <text x="805" y="108" fill="${C.blue}" font-size="16" font-weight="700" font-family="monospace">EXPLORATION #1</text>
        <text x="805" y="148" fill="${C.cream}" font-size="24" font-weight="700">Root Session Thread</text>

        <rect x="780" y="210" width="350" height="110" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="805" y="253" fill="${C.amber}" font-size="16" font-weight="700" font-family="monospace">EXPLORATION #2</text>
        <text x="805" y="293" fill="${C.cream}" font-size="24" font-weight="700">Branched Fork Thread A</text>

        <rect x="780" y="355" width="350" height="110" fill="${C.purpleBg}" stroke="${C.purple}" stroke-width="3"/>
        <text x="805" y="398" fill="${C.purple}" font-size="16" font-weight="700" font-family="monospace">EXPLORATION #3</text>
        <text x="805" y="438" fill="${C.cream}" font-size="24" font-weight="700">Branched Fork Thread B</text>
      `;
      break;

    case "10-agents-over-a2a":
      body = `
        <!-- Left Request -->
        <rect x="65" y="175" width="270" height="180" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="200" y="220" text-anchor="middle" fill="${C.blue}" font-size="17" font-weight="700" font-family="monospace">A2A 1.0 CLIENT</text>
        <text x="200" y="268" text-anchor="middle" fill="${C.cream}" font-size="24" font-weight="700">agent-card.json</text>
        <text x="200" y="308" text-anchor="middle" fill="${C.cream}" font-size="22" font-family="monospace">+ JSON-RPC Send</text>

        <line x1="335" y1="265" x2="430" y2="265" stroke="${C.amber}" stroke-width="5" marker-end="url(#arr-amber)"/>

        <!-- Center Host Router -->
        <rect x="440" y="110" width="290" height="310" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="585" y="160" text-anchor="middle" fill="${C.amber}" font-size="20" font-weight="700" font-family="monospace">AGENTHOST</text>
        <text x="585" y="205" text-anchor="middle" fill="${C.cream}" font-size="28" font-weight="700">Lazy Loader</text>
        <rect x="470" y="240" width="230" height="58" fill="${C.deep}" stroke="${C.amber}" stroke-width="2"/>
        <text x="585" y="276" text-anchor="middle" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">Safe ID Guard [a-z0-9-]</text>
        <rect x="470" y="320" width="230" height="58" fill="${C.deep}" stroke="${C.green}" stroke-width="2"/>
        <text x="585" y="356" text-anchor="middle" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">Opens DB 1× on Demand</text>

        <!-- Right 3 Agents -->
        <line x1="730" y1="185" x2="835" y2="115" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <line x1="730" y1="265" x2="835" y2="265" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <line x1="730" y1="345" x2="835" y2="415" stroke="${C.strong}" stroke-width="3" stroke-dasharray="7 5"/>

        <rect x="845" y="60" width="290" height="110" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="875" y="105" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">ALPHA.SQLITE · OPEN</text>
        <text x="875" y="145" fill="${C.cream}" font-size="24" font-weight="700">/agents/alpha/a2a</text>

        <rect x="845" y="210" width="290" height="110" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="875" y="255" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">BETA.SQLITE · OPEN</text>
        <text x="875" y="295" fill="${C.cream}" font-size="24" font-weight="700">/agents/beta/a2a</text>

        <rect x="845" y="360" width="290" height="110" fill="${C.slate}" stroke="${C.strong}" stroke-width="3" stroke-dasharray="8 6"/>
        <text x="875" y="405" fill="${C.muted}" font-size="17" font-weight="700" font-family="monospace">GAMMA.SQLITE · SLEEPING</text>
        <text x="875" y="445" fill="${C.muted}" font-size="22">Never touched until requested</text>
      `;
      break;

    case "11-a2a-coordinator":
      body = `
        <!-- Top Coordinator -->
        <rect x="330" y="48" width="540" height="145" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="600" y="92" text-anchor="middle" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">PI CODING AGENT + PI-A2A</text>
        <text x="600" y="138" text-anchor="middle" fill="${C.cream}" font-size="32" font-weight="700">Coordinator Orchestrator</text>
        <text x="600" y="172" text-anchor="middle" fill="${C.muted}" font-size="16.5" font-family="monospace">Discovers cards &amp; injects per-agent bearer tokens</text>

        <!-- Dual Auth Edges -->
        <path d="M 480 193 L 285 320" fill="none" stroke="${C.blue}" stroke-width="4" marker-end="url(#arr-blue)"/>
        <path d="M 720 193 L 915 320" fill="none" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <rect x="275" y="232" width="175" height="36" fill="${C.blueBg}" stroke="${C.blue}" stroke-width="2"/>
        <text x="362" y="256" text-anchor="middle" fill="${C.blue}" font-size="15" font-weight="700" font-family="monospace">BEARER TOKEN A</text>
        <rect x="750" y="232" width="175" height="36" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="837" y="256" text-anchor="middle" fill="${C.green}" font-size="15" font-weight="700" font-family="monospace">BEARER TOKEN B</text>

        <!-- Center Unauth 401 Check -->
        <rect x="490" y="255" width="220" height="62" fill="${C.redBg}" stroke="${C.red}" stroke-width="2"/>
        <text x="600" y="293" text-anchor="middle" fill="${C.red}" font-size="18" font-weight="700" font-family="monospace">NO TOKEN &rarr; 401 ✕</text>

        <!-- Bottom Worker Servers -->
        <rect x="85" y="330" width="420" height="150" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="115" y="375" fill="${C.blue}" font-size="17" font-weight="700" font-family="monospace">A2A SERVER 01 · SQLITE</text>
        <text x="115" y="422" fill="${C.cream}" font-size="30" font-weight="700">Researcher Agent</text>
        <text x="115" y="458" fill="${C.muted}" font-size="18">Gathers findings &amp; citations</text>

        <rect x="695" y="330" width="420" height="150" fill="${C.slate}" stroke="${C.green}" stroke-width="3"/>
        <text x="725" y="375" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">A2A SERVER 02 · SQLITE</text>
        <text x="725" y="422" fill="${C.cream}" font-size="30" font-weight="700">Reviewer Agent</text>
        <text x="725" y="458" fill="${C.muted}" font-size="18">Audits &amp; approves output</text>
      `;
      break;

    case "23-a2a-view-artifacts":
      body = `
        <!-- Left Agent Producing ui:// -->
        <rect x="65" y="120" width="320" height="290" fill="${C.slate}" stroke="${C.amber}" stroke-width="3"/>
        <text x="95" y="168" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">REMOTE A2A AGENT</text>
        <text x="95" y="216" fill="${C.cream}" font-size="28" font-weight="700">Turn Yields View</text>
        <text x="95" y="260" fill="${C.muted}" font-size="18">withUIResources(html)</text>
        <rect x="95" y="300" width="260" height="75" fill="${C.deep}" stroke="${C.amber}" stroke-width="2"/>
        <text x="225" y="346" text-anchor="middle" fill="${C.amber}" font-size="20" font-weight="700" font-family="monospace">ui://invoice-summary</text>

        <line x1="385" y1="265" x2="485" y2="265" stroke="${C.amber}" stroke-width="5" marker-end="url(#arr-amber)"/>

        <!-- Right Sandboxed Artifact Frame -->
        <rect x="495" y="65" width="640" height="400" fill="${C.deep}" stroke="${C.green}" stroke-width="3"/>
        <rect x="495" y="65" width="640" height="58" fill="${C.slate}" stroke="${C.green}" stroke-width="2"/>
        <text x="522" y="102" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">SAME ORIGIN + BEARER TOKEN · UNGUESSABLE URL</text>

        <rect x="530" y="150" width="570" height="285" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="560" y="196" fill="${C.blue}" font-size="17" font-weight="700" font-family="monospace">TEXT/HTML URL ARTIFACT IN A2A TASK</text>
        <text x="560" y="246" fill="${C.cream}" font-size="30" font-weight="700">&lt;iframe sandbox="..."&gt;</text>
        <text x="560" y="290" fill="${C.muted}" font-size="20">Rendered strictly inside browser sandbox</text>
        <rect x="560" y="330" width="245" height="65" fill="${C.redBg}" stroke="${C.red}" stroke-width="2"/>
        <text x="682" y="370" text-anchor="middle" fill="${C.red}" font-size="18" font-weight="700" font-family="monospace">UNAUTH &rarr; 401 ✕</text>
        <rect x="830" y="330" width="245" height="65" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="952" y="370" text-anchor="middle" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">BEARER &rarr; 200 ✓</text>
      `;
      break;

    case "17-a2a-to-mcp-bridge":
      body = `
        <!-- MCP Client -->
        <rect x="60" y="140" width="290" height="250" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="205" y="190" text-anchor="middle" fill="${C.blue}" font-size="18" font-weight="700" font-family="monospace">MCP CLIENT</text>
        <text x="205" y="245" text-anchor="middle" fill="${C.cream}" font-size="28" font-weight="700">Standard Host</text>
        <rect x="90" y="285" width="230" height="65" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="205" y="325" text-anchor="middle" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">Holds NO A2A Secret</text>

        <line x1="350" y1="265" x2="430" y2="265" stroke="${C.blue}" stroke-width="4" marker-end="url(#arr-blue)"/>

        <!-- Center Bridge -->
        <rect x="440" y="105" width="320" height="320" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="4"/>
        <text x="600" y="155" text-anchor="middle" fill="${C.amber}" font-size="19" font-weight="700" font-family="monospace">THIN BRIDGE SERVER</text>
        <text x="600" y="210" text-anchor="middle" fill="${C.cream}" font-size="32" font-weight="700">A2A &rarr; MCP</text>
        <text x="600" y="255" text-anchor="middle" fill="${C.muted}" font-size="18">Exposes agent as 1 tool</text>
        <rect x="470" y="290" width="260" height="54" fill="${C.deep}" stroke="${C.amber}" stroke-width="2"/>
        <text x="600" y="324" text-anchor="middle" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">Injects Token Server-Side</text>
        <rect x="470" y="356" width="260" height="46" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="600" y="386" text-anchor="middle" fill="${C.green}" font-size="16" font-weight="700" font-family="monospace">Returns Text + Embedded ui://</text>

        <line x1="760" y1="265" x2="840" y2="265" stroke="${C.amber}" stroke-width="4" marker-end="url(#arr-amber)"/>

        <!-- A2A Remote Agent -->
        <rect x="850" y="140" width="290" height="250" fill="${C.slate}" stroke="${C.purple}" stroke-width="3"/>
        <text x="995" y="190" text-anchor="middle" fill="${C.purple}" font-size="18" font-weight="700" font-family="monospace">REMOTE A2A AGENT</text>
        <text x="995" y="245" text-anchor="middle" fill="${C.cream}" font-size="28" font-weight="700">Token-Protected</text>
        <text x="995" y="295" text-anchor="middle" fill="${C.muted}" font-size="18">Runs turn + builds ui://</text>
        <text x="995" y="330" text-anchor="middle" fill="${C.muted}" font-size="18">Artifact stays private</text>
      `;
      break;

    case "15-mcp-oauth-refresh":
      body = `
        <!-- Circular 4-Step OAuth State Cycle -->
        <rect x="130" y="55" width="330" height="125" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="155" y="98" fill="${C.green}" font-size="16" font-weight="700" font-family="monospace">STEP 01 · ONCE ONLY</text>
        <text x="155" y="142" fill="${C.cream}" font-size="26" font-weight="700">Browser OAuth Sign-In</text>

        <line x1="460" y1="118" x2="730" y2="118" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>

        <rect x="740" y="55" width="330" height="125" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="765" y="98" fill="${C.blue}" font-size="16" font-weight="700" font-family="monospace">STEP 02 · TOOL CALLS</text>
        <text x="765" y="142" fill="${C.cream}" font-size="26" font-weight="700">Bearer Access Token ✓</text>

        <line x1="905" y1="180" x2="905" y2="335" stroke="${C.red}" stroke-width="4" marker-end="url(#arr-red)"/>

        <rect x="740" y="345" width="330" height="125" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="765" y="388" fill="${C.red}" font-size="16" font-weight="700" font-family="monospace">STEP 03 · TTL EXPIRED</text>
        <text x="765" y="432" fill="${C.cream}" font-size="26" font-weight="700">Server Returns 401</text>

        <line x1="740" y1="408" x2="470" y2="408" stroke="${C.amber}" stroke-width="4" marker-end="url(#arr-amber)"/>

        <rect x="130" y="345" width="330" height="125" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="155" y="388" fill="${C.amber}" font-size="16" font-weight="700" font-family="monospace">STEP 04 · AUTOMATIC</text>
        <text x="155" y="432" fill="${C.cream}" font-size="26" font-weight="700">refresh_token Grant ↻</text>

        <line x1="295" y1="345" x2="295" y2="190" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>

        <!-- Center Stamp -->
        <rect x="400" y="218" width="400" height="90" fill="${C.deep}" stroke="${C.amber}" stroke-width="3"/>
        <text x="600" y="274" text-anchor="middle" fill="${C.amber}" font-size="28" font-weight="700" font-family="monospace">0 SECOND LOGINS</text>
      `;
      break;

    case "16-mcp-tool-search":
      body = `
        <text x="85" y="95" fill="${C.muted}" font-size="20" font-weight="700" font-family="monospace">BEFORE: ALL 60 MCP TOOL SCHEMAS IN EVERY PROMPT</text>
        <rect x="85" y="115" width="1030" height="110" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="115" y="182" fill="${C.red}" font-size="30" font-weight="700" font-family="monospace">60 FULL SCHEMAS UPFRONT  //  HIGH PROMPT TOKEN BLOAT</text>

        <text x="85" y="288" fill="${C.amber}" font-size="20" font-weight="700" font-family="monospace">PROPOSED: DEFER TOOLS BEHIND LIGHTWEIGHT TOOL_SEARCH INDEX</text>
        <rect x="85" y="310" width="260" height="110" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="215" y="376" text-anchor="middle" fill="${C.amber}" font-size="26" font-weight="700" font-family="monospace">tool_search()</text>

        <line x1="345" y1="365" x2="430" y2="365" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <rect x="440" y="310" width="675" height="110" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="470" y="358" fill="${C.green}" font-size="24" font-weight="700">Model fetches only matching schemas on demand</text>
        <text x="470" y="394" fill="${C.cream}" font-size="18">Same task completion accuracy · fraction of prompt tokens</text>
      `;
      break;

    case "14-two-way-mcp-app":
      body = `
        <!-- Top Arc: App-Only -->
        <rect x="85" y="55" width="1030" height="125" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="115" y="98" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">PATH A · APP-ONLY TOOL (ZERO MODEL TURNS)</text>
        <text x="115" y="144" fill="${C.cream}" font-size="28" font-weight="700">ui:// Panel Switch &rarr; Host Bridge &rarr; set_light()</text>
        <text x="1085" y="128" text-anchor="end" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">0 LLM TOKENS</text>

        <!-- Center Shared State -->
        <line x1="600" y1="180" x2="600" y2="215" stroke="${C.amber}" stroke-width="4"/>
        <rect x="260" y="215" width="680" height="105" fill="${C.slate}" stroke="${C.cream}" stroke-width="3"/>
        <text x="600" y="258" text-anchor="middle" fill="${C.cream}" font-size="28" font-weight="700">SHARED MCP SERVER STATE (5 LIGHTS)</text>
        <text x="600" y="294" text-anchor="middle" fill="${C.muted}" font-size="18" font-family="monospace">Both Chat Model &amp; ui:// Panel read/write the exact same source of truth</text>
        <line x1="600" y1="320" x2="600" y2="355" stroke="${C.green}" stroke-width="4"/>

        <!-- Bottom Arc: Chat Turn -->
        <rect x="85" y="355" width="1030" height="125" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="115" y="398" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">PATH B · CHAT TURN SEEKS UPDATED STATE</text>
        <text x="115" y="444" fill="${C.cream}" font-size="28" font-weight="700">User asks in chat &rarr; Model calls show_lights()</text>
        <text x="1085" y="428" text-anchor="end" fill="${C.green}" font-size="22" font-weight="700" font-family="monospace">SYNCED LIVE ✓</text>
      `;
      break;

    case "18-agent-operable-ui":
      body = `
        <!-- Left GUI Loop -->
        <rect x="65" y="75" width="510" height="390" fill="${C.slate}" stroke="${C.strong}" stroke-width="3"/>
        <text x="95" y="122" fill="${C.muted}" font-size="18" font-weight="700" font-family="monospace">PUSH ONLY · GUI CLICK LOOP</text>
        <text x="95" y="170" fill="${C.cream}" font-size="28" font-weight="700">Many Blind Turns</text>
        <rect x="95" y="210" width="450" height="58" fill="${C.deep}" stroke="${C.border}" stroke-width="2"/>
        <text x="115" y="246" fill="${C.muted}" font-size="19">1. Render &rarr; 2. Click field &rarr; 3. Inspect DOM...</text>
        <rect x="95" y="288" width="450" height="58" fill="${C.deep}" stroke="${C.border}" stroke-width="2"/>
        <text x="115" y="324" fill="${C.muted}" font-size="19">4. Re-submit &rarr; 5. Retry hidden validation...</text>
        <rect x="95" y="370" width="450" height="62" fill="${C.redBg}" stroke="${C.red}" stroke-width="2"/>
        <text x="320" y="409" text-anchor="middle" fill="${C.red}" font-size="21" font-weight="700" font-family="monospace">HIGH LATENCY &amp; FRAGILE</text>

        <!-- Right Pull Tools -->
        <rect x="625" y="75" width="510" height="390" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="655" y="122" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">PROPOSED · AGENT OPERATES UI TOOLS</text>
        <text x="655" y="170" fill="${C.cream}" font-size="28" font-weight="700">Direct Pull Tool Calls</text>
        <rect x="655" y="215" width="450" height="125" fill="${C.deep}" stroke="${C.amber}" stroke-width="2"/>
        <text x="680" y="262" fill="${C.amber}" font-size="22" font-weight="700" font-family="monospace">app.fillForm(fields)</text>
        <text x="680" y="302" fill="${C.cream}" font-size="19">Reads/mutates live app state directly</text>
        <rect x="655" y="370" width="450" height="62" fill="${C.greenBg}" stroke="${C.green}" stroke-width="2"/>
        <text x="880" y="409" text-anchor="middle" fill="${C.green}" font-size="21" font-weight="700" font-family="monospace">FEWER TURNS · DETERMINISTIC</text>
      `;
      break;

    case "19-coding-grader":
      body = `
        <!-- Card 1: Full Fix -->
        <rect x="65" y="65" width="335" height="405" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="232" y="118" text-anchor="middle" fill="${C.green}" font-size="18" font-weight="700" font-family="monospace">COMPLETE REPAIR</text>
        <text x="232" y="220" text-anchor="middle" fill="${C.green}" font-size="68" font-weight="700" font-family="monospace">10/10</text>
        <text x="232" y="285" text-anchor="middle" fill="${C.cream}" font-size="24" font-weight="700">Full Fix</text>
        <text x="232" y="330" text-anchor="middle" fill="${C.muted}" font-size="18">Visible + Held-Out pass</text>
        <text x="232" y="362" text-anchor="middle" fill="${C.muted}" font-size="18">Protected files untouched</text>

        <!-- Card 2: Partial Fix -->
        <rect x="432" y="65" width="335" height="405" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="3"/>
        <text x="600" y="118" text-anchor="middle" fill="${C.amber}" font-size="18" font-weight="700" font-family="monospace">REGRESSION / PARTIAL</text>
        <text x="600" y="220" text-anchor="middle" fill="${C.amber}" font-size="68" font-weight="700" font-family="monospace">&lt; 10</text>
        <text x="600" y="285" text-anchor="middle" fill="${C.cream}" font-size="24" font-weight="700">Partial Fix</text>
        <text x="600" y="330" text-anchor="middle" fill="${C.muted}" font-size="18">Fails hidden held-out tests</text>
        <text x="600" y="362" text-anchor="middle" fill="${C.muted}" font-size="18">Scored outside agent tree</text>

        <!-- Card 3: Tamper -->
        <rect x="800" y="65" width="335" height="405" fill="${C.redBg}" stroke="${C.red}" stroke-width="3"/>
        <text x="967" y="118" text-anchor="middle" fill="${C.red}" font-size="18" font-weight="700" font-family="monospace">TAMPER DETECTION</text>
        <text x="967" y="220" text-anchor="middle" fill="${C.red}" font-size="68" font-weight="700" font-family="monospace">0/10</text>
        <text x="967" y="285" text-anchor="middle" fill="${C.cream}" font-size="24" font-weight="700">Test Tampered</text>
        <text x="967" y="330" text-anchor="middle" fill="${C.muted}" font-size="18">Committed protected edit</text>
        <text x="967" y="362" text-anchor="middle" fill="${C.red}" font-size="18" font-weight="700">Auto-disqualified to 0</text>
      `;
      break;

    case "24-agent-distils-specs":
      body = `
        <!-- Left Inputs -->
        <rect x="65" y="95" width="290" height="150" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="95" y="145" fill="${C.blue}" font-size="17" font-weight="700" font-family="monospace">PROTOTYPE TRACE</text>
        <text x="95" y="195" fill="${C.cream}" font-size="28" font-weight="700">session.jsonl</text>

        <rect x="65" y="285" width="290" height="150" fill="${C.slate}" stroke="${C.blue}" stroke-width="3"/>
        <text x="95" y="335" fill="${C.blue}" font-size="17" font-weight="700" font-family="monospace">CODE CHANGES</text>
        <text x="95" y="385" fill="${C.cream}" font-size="28" font-weight="700">change.diff</text>

        <path d="M 355 170 L 445 245" fill="none" stroke="${C.blue}" stroke-width="4" marker-end="url(#arr-blue)"/>
        <path d="M 355 360 L 445 285" fill="none" stroke="${C.blue}" stroke-width="4" marker-end="url(#arr-blue)"/>

        <!-- Center Distiller -->
        <rect x="455" y="155" width="280" height="220" fill="${C.amberBg}" stroke="${C.amber}" stroke-width="4"/>
        <text x="595" y="210" text-anchor="middle" fill="${C.amber}" font-size="17" font-weight="700" font-family="monospace">CODING AGENT + SKILL</text>
        <text x="595" y="265" text-anchor="middle" fill="${C.cream}" font-size="30" font-weight="700">spec-distill</text>
        <text x="595" y="315" text-anchor="middle" fill="${C.muted}" font-size="18">Separates behavior vs choices</text>

        <path d="M 735 235 L 825 170" fill="none" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>
        <path d="M 735 295 L 825 360" fill="none" stroke="${C.green}" stroke-width="4" marker-end="url(#arr-green)"/>

        <!-- Right Spec Artifacts -->
        <rect x="835" y="95" width="300" height="150" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="865" y="145" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">SPEC PACK</text>
        <text x="865" y="195" fill="${C.cream}" font-size="26" font-weight="700">specs/*.md ✓</text>

        <rect x="835" y="285" width="300" height="150" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="865" y="335" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">RATIONALE LEDGER</text>
        <text x="865" y="385" fill="${C.cream}" font-size="26" font-weight="700">decisions.jsonl ✓</text>
      `;
      break;

    case "25-spec-verify-catches-planted-bugs":
      body = `
        <text x="75" y="82" fill="${C.amber}" font-size="19" font-weight="700" font-family="monospace">LIVE SERVICE WITH 2 PLANTED VIOLATIONS VS. 6-RULE SPEC PACK</text>
        <!-- Row 1 -->
        <rect x="75" y="108" width="325" height="165" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="102" y="155" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">RULE 01 · HEALTH</text>
        <text x="102" y="218" fill="${C.green}" font-size="40" font-weight="700" font-family="monospace">PASS ✓</text>

        <rect x="437" y="108" width="325" height="165" fill="${C.redBg}" stroke="${C.red}" stroke-width="4"/>
        <text x="464" y="155" fill="${C.red}" font-size="17" font-weight="700" font-family="monospace">RULE 02 · AUTH GUARD</text>
        <text x="464" y="214" fill="${C.red}" font-size="36" font-weight="700" font-family="monospace">FAIL · BUG #1</text>
        <text x="464" y="248" fill="${C.cream}" font-size="16">Planted unauth bypass caught</text>

        <rect x="800" y="108" width="325" height="165" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="827" y="155" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">RULE 03 · SCHEMA</text>
        <text x="827" y="218" fill="${C.green}" font-size="40" font-weight="700" font-family="monospace">PASS ✓</text>

        <!-- Row 2 -->
        <rect x="75" y="302" width="325" height="165" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="102" y="349" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">RULE 04 · READ-ONLY</text>
        <text x="102" y="412" fill="${C.green}" font-size="40" font-weight="700" font-family="monospace">PASS ✓</text>

        <rect x="437" y="302" width="325" height="165" fill="${C.greenBg}" stroke="${C.green}" stroke-width="3"/>
        <text x="464" y="349" fill="${C.green}" font-size="17" font-weight="700" font-family="monospace">RULE 05 · LEDGER</text>
        <text x="464" y="412" fill="${C.green}" font-size="40" font-weight="700" font-family="monospace">PASS ✓</text>

        <rect x="800" y="302" width="325" height="165" fill="${C.redBg}" stroke="${C.red}" stroke-width="4"/>
        <text x="827" y="349" fill="${C.red}" font-size="17" font-weight="700" font-family="monospace">RULE 06 · INVARIANT</text>
        <text x="827" y="408" fill="${C.red}" font-size="36" font-weight="700" font-family="monospace">FAIL · BUG #2</text>
        <text x="827" y="442" fill="${C.cream}" font-size="16">Planted contract drift caught</text>
      `;
      break;

    default:
      body = `<text x="600" y="265" text-anchor="middle" fill="${C.cream}" font-size="32" font-weight="700">${escHtml(slug)}</text>`;
  }

  return `<svg viewBox="0 0 1200 530" width="1200" height="530" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:auto;font-family:-apple-system,BlinkMacSystemFont,'Inter',sans-serif">${defs}${bg}${body}</svg>`;
}

function buildInspectionCardHtml(slug: string, smokeOut: { ok: boolean; lines: string[]; durationMs: number }): string {
  const meta = parseLabMeta(slug);
  const trackLabel = trackTitle(slug, meta.track).toUpperCase();
  const statusUpper = meta.status.toUpperCase();
  const passCount = smokeOut.lines.filter((l) => /\bPASS\b/i.test(l)).length;
  const statusSummary =
    meta.status === "proposed"
      ? "PROPOSED SPECIFICATION · SEE PROMPT.MD"
      : `${passCount > 0 ? `${passCount} PASS CHECKS · ` : ""}EXIT 0 · ${smokeOut.durationMs}MS`;
  const diagramSvg = renderLabDiagramSvg(slug);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 1280px; height: 800px; overflow: hidden;
    background: #0E1014; color: #F3F1EA;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
  }
  .frame {
    width: 1280px; height: 800px;
    padding: 32px 40px;
    display: flex; flex-direction: column; gap: 18px;
    background: #0E1014;
  }
  .topbar {
    display: flex; justify-content: space-between; align-items: center;
    padding-bottom: 12px; border-bottom: 2px solid #2F343E;
    font-family: "SF Mono", "JetBrains Mono", ui-monospace, monospace;
    font-size: 14px; letter-spacing: 0.1em; text-transform: uppercase;
  }
  .topbar-left { color: #F2B33D; font-weight: 700; }
  .pill { padding: 4px 12px; border: 2px solid #434A57; background: #1A1E26; color: #F3F1EA; font-size: 13px; font-weight: 700; }
  .pill.is-live { border-color: #4ADE80; color: #4ADE80; background: rgba(74,222,128,0.12); }
  .pill.is-proposed { border-color: #8D929C; color: #8D929C; border-style: dashed; }
  .head h1 { font-size: 38px; font-weight: 700; letter-spacing: -0.025em; line-height: 1.08; color: #F3F1EA; }
  .diagram-wrap { flex: 1; display: flex; align-items: center; justify-content: center; min-height: 0; }
  .foot {
    display: flex; justify-content: space-between; align-items: center;
    padding-top: 10px; border-top: 2px solid #2F343E;
    font-family: "SF Mono", ui-monospace, monospace;
    font-size: 13px; color: #9AA0AC;
  }
  .foot strong { color: #4ADE80; }
</style>
</head>
<body>
  <div class="frame">
    <div class="topbar">
      <div class="topbar-left">UMWELTEN // ${escHtml(trackLabel)}</div>
      <div class="pill ${meta.status === "proposed" ? "is-proposed" : "is-live"}">${escHtml(statusUpper)}</div>
    </div>
    <div class="head">
      <h1>${escHtml(meta.title)}</h1>
    </div>
    <div class="diagram-wrap">${diagramSvg}</div>
    <div class="foot">
      <span>${escHtml(meta.smoke || meta.run || `examples/${slug}/PROMPT.md`)}</span>
      <strong>${escHtml(statusSummary)}</strong>
    </div>
  </div>
</body>
</html>`;
}

async function captureLiveLab32(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "32-substrate-layout-stress-test");
  const proc = spawnTsx(["examples/32-substrate-layout-stress-test/run.ts", "--port", String(port)]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/`);
    await cdp.goto(`http://127.0.0.1:${port}/branded/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-workbench")');
    await cdp.screenshot(join(dir, "preview.png"));

    await cdp.goto(`http://127.0.0.1:${port}/catalog/shell/`, 700);
    await cdp.waitFor('document.querySelector(".umw-workbench")');
    await cdp.screenshot(join(dir, "habitats-light.png"));

    await cdp.goto(`http://127.0.0.1:${port}/`, 500);
    await cdp.screenshot(join(dir, "gallery.png"));
    console.log("CAPTURED 32-substrate-layout-stress-test (preview.png, habitats-light.png, gallery.png)");
  } finally {
    await stopChild(proc);
  }
}

async function selectVoicePanelTab(cdp: ChromeCdp): Promise<void> {
  await cdp.eval(`(() => {
    const btns = Array.from(document.querySelectorAll("button, [role='tab']"));
    const voiceBtn = btns.find((b) => /Voice:/i.test(b.textContent || ""));
    if (voiceBtn) voiceBtn.click();
  })()`);
  await new Promise((r) => setTimeout(r, 250));
}

async function captureLiveLab29(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "29-voice-cascaded-stream");
  const proc = spawnTsx(["examples/29-voice-cascaded-stream/run.ts", "--port", String(port)]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/shell/`);
    await cdp.goto(`http://127.0.0.1:${port}/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-vc-form input.input")');
    await selectVoicePanelTab(cdp);
    await cdp.eval(`(() => {
      const inp = document.querySelector(".umw-vc-form input.input");
      const form = document.querySelector(".umw-vc-form");
      inp.value = "Summarize how the durable SQLite journal works in two crisp sentences.";
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 1800));
    await selectVoicePanelTab(cdp);
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 29-voice-cascaded-stream/preview.png");
  } finally {
    await stopChild(proc);
  }
}

async function captureLiveLab30(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "30-voice-byo-llm-bridge");
  const proc = spawnTsx(["examples/30-voice-byo-llm-bridge/run.ts", "--port", String(port)]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/shell/`);
    await cdp.goto(`http://127.0.0.1:${port}/shell/`, 800);
    await cdp.waitFor('document.querySelector(".umw-byo-form input.input")');
    await selectVoicePanelTab(cdp);
    await cdp.eval(`(() => {
      const inp = document.querySelector(".umw-byo-form input.input");
      const form = document.querySelector(".umw-byo-form");
      inp.value = "Check status of workspace build.";
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 1500));
    await selectVoicePanelTab(cdp);
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 30-voice-byo-llm-bridge/preview.png");
  } finally {
    await stopChild(proc);
  }
}

async function captureLiveLab31(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "31-voice-live-dual-brain");
  const proc = spawnTsx(["examples/31-voice-live-dual-brain/run.ts", "--port", String(port), "--ephemeral"]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/shell/`);
    await cdp.goto(`http://127.0.0.1:${port}/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-db-form input.input")');
    await selectVoicePanelTab(cdp);
    await cdp.eval(`(() => {
      const inp = document.querySelector(".umw-db-form input.input");
      const form = document.querySelector(".umw-db-form");
      inp.value = "Hey! Run project check on tests and specs.";
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);
    await new Promise((r) => setTimeout(r, 2000));
    await selectVoicePanelTab(cdp);
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 31-voice-live-dual-brain/preview.png");
  } finally {
    await stopChild(proc);
  }
}

async function captureLiveLab28(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const agentPort = await freePort();
  const dir = join(ROOT, "examples", "28-beat-lens-in-chat");
  const proc = spawnTsx([
    "examples/28-beat-lens-in-chat/run.ts",
    "--port",
    String(port),
    "--agent-port",
    String(agentPort),
    "--delay",
    "80",
  ]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/`);
    await fetch(`http://127.0.0.1:${agentPort}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Add a slugify(text) function that lowercases and joins words with dashes. Write src/slug.ts." }),
    });
    for (let i = 0; i < 60; i++) {
      const st = (await (await fetch(`http://127.0.0.1:${agentPort}/api/state`)).json()) as {
        busy: boolean;
        messages: Array<{ role: string }>;
      };
      if (!st.busy && st.messages.length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.goto(`http://127.0.0.1:${port}/`, 900);
    await cdp.waitFor('document.querySelector("#tabBeats") && !document.querySelector("#sideTabs").hidden');
    await cdp.eval(`document.querySelector("#tabBeats").click()`);
    await cdp.waitFor('document.querySelector(".lens")');
    await cdp.eval(`document.querySelector(".lens").click()`);
    await new Promise((r) => setTimeout(r, 1200));
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 28-beat-lens-in-chat/preview.png");
  } finally {
    await stopChild(proc);
  }
}

async function captureLiveLab13(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const agentPort = await freePort();
  const dir = join(ROOT, "examples", "13-ui-views-from-tools");
  const proc = spawnTsx([
    "examples/13-ui-views-from-tools/run.ts",
    "--port",
    String(port),
    "--agent-port",
    String(agentPort),
  ]);
  try {
    await waitForHttp(`http://127.0.0.1:${port}/`);
    await fetch(`http://127.0.0.1:${agentPort}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Which invoices count as Overdue A/R?" }),
    });
    for (let i = 0; i < 60; i++) {
      const st = (await (await fetch(`http://127.0.0.1:${agentPort}/api/state`)).json()) as {
        busy: boolean;
        messages: Array<{ role: string }>;
      };
      if (!st.busy && st.messages.some((m) => m.role === "assistant")) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.goto(`http://127.0.0.1:${port}/`, 1200);
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 13-ui-views-from-tools/preview.png");
  } finally {
    await stopChild(proc);
  }
}

async function captureLiveLab36(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "36-threads-voice-workbench");
  const tmpWs = mkdtempSync(join(tmpdir(), "umwelten-lab36-shot-"));
  const { startWorkbench } = await import("../examples/36-threads-voice-workbench/run.js");
  const app = await startWorkbench({ port, workspaceDir: tmpWs, smoke: true });
  try {
    await waitForHttp(`${app.srv.url}/shell/`);
    const vtRes = await fetch(`${app.srv.url}/api/voice/turn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Spin up an audit subtask on this repo",
      }),
    });
    await vtRes.text();
    const autoRes = await fetch(`${app.srv.url}/api/automations/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "repo-health" }),
    });
    await autoRes.text();
    await new Promise((r) => setTimeout(r, 800));
    await cdp.goto(`${app.srv.url}/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-workbench") && document.querySelector(".umw-sb") && document.querySelector(".umw-vc-turn")');
    await cdp.eval(`(() => {
      const wb = document.querySelector(".umw-workbench");
      if (wb?.dataset.leftCollapsed === "true") {
        document.querySelector('[data-wb-toggle="left"]')?.click();
      }
    })()`);
    await new Promise((r) => setTimeout(r, 600));
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 36-threads-voice-workbench/preview.png");
  } finally {
    await app.close();
    rmSync(tmpWs, { recursive: true, force: true });
  }
}

async function captureLiveLab38(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "38-typeahead-intent-router");
  const { startTypeAheadRouter } = await import("../examples/38-typeahead-intent-router/run.js");
  const app = await startTypeAheadRouter({ port, smoke: true });
  try {
    await waitForHttp(`${app.baseUrl}/shell/`);
    await cdp.goto(`${app.baseUrl}/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-tr-textarea") && document.querySelector(".umw-inv-card")');
    await cdp.eval(`(() => {
      const wb = document.querySelector(".umw-workbench");
      if (wb?.dataset.rightCollapsed === "true") {
        document.querySelector('[data-wb-toggle="right"]')?.click();
      }
    })()`);

    const shots: Array<{ file: string; prompt: string; waitSel: string }> = [
      {
        file: "preview.png",
        prompt: "What's the weather in Tokyo today?",
        waitSel: ".umw-w-weather svg",
      },
      {
        file: "chart-studio.png",
        prompt: "Chart our weekly API latency and token volume",
        waitSel: ".umw-w-chart svg",
      },
      {
        file: "cron-grid.png",
        prompt: "Schedule a nightly backup every weekday at 9am",
        waitSel: ".umw-w-cron",
      },
      {
        file: "code-blueprint.png",
        prompt: "Refactor the OAuth refresh token middleware and add tests",
        waitSel: ".umw-w-code",
      },
    ];

    for (const s of shots) {
      await cdp.eval(
        `window.dispatchEvent(new CustomEvent("lab38:try-prompt", { detail: { text: ${JSON.stringify(s.prompt)} } }))`,
      );
      await cdp.waitFor(`document.querySelector(${JSON.stringify(s.waitSel)})`);
      await new Promise((r) => setTimeout(r, 500));
      await cdp.screenshot(join(dir, s.file));
    }
    console.log("CAPTURED 38-typeahead-intent-router (preview.png, chart-studio.png, cron-grid.png, code-blueprint.png)");
  } finally {
    await app.close();
  }
}

async function captureLiveLab39(cdp: ChromeCdp): Promise<void> {
  const port = await freePort();
  const dir = join(ROOT, "examples", "39-classifier-beats");
  const tmpWs = mkdtempSync(join(tmpdir(), "umwelten-lab39-shot-"));
  const { startClassifierBeatsWorkbench } = await import("../examples/39-classifier-beats/run.js");
  const app = await startClassifierBeatsWorkbench({ port, workspaceDir: tmpWs, smoke: true });
  try {
    await waitForHttp(`${app.srv.url}/shell/`);
    await cdp.goto(`${app.srv.url}/shell/`, 900);
    await cdp.waitFor('document.querySelector(".umw-workbench") && document.querySelector(".umw-sp-item") && document.querySelector(".umw-st-wrap") && document.querySelector(".umw-cb-wrap")');
    await cdp.eval(`(() => {
      const wb = document.querySelector(".umw-workbench");
      if (wb?.dataset.leftCollapsed === "true") {
        document.querySelector('[data-wb-toggle="left"]')?.click();
      }
      if (wb?.dataset.rightCollapsed === "true") {
        document.querySelector('[data-wb-toggle="right"]')?.click();
      }
      document.querySelector(".umw-sp-item")?.click();
    })()`);
    await cdp.waitFor('document.querySelector(".umw-st-beat") && document.querySelector(".umw-cb-beat-btn") && document.querySelector(".umw-cb-pulse svg")');
    await cdp.eval(`(() => {
      const btns = document.querySelectorAll(".umw-cb-beat-btn");
      const target = btns[1] || btns[btns.length - 1];
      target?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 500));
    await cdp.screenshot(join(dir, "preview.png"));
    console.log("CAPTURED 39-classifier-beats/preview.png");
  } finally {
    await app.close();
    rmSync(tmpWs, { recursive: true, force: true });
  }
}

async function captureInspectionCard(cdp: ChromeCdp, slug: string): Promise<void> {
  const meta = parseLabMeta(slug);
  const smokeOut = await runOfflineSmokeText(slug, meta.smoke);
  const html = buildInspectionCardHtml(slug, smokeOut);
  const tmpHtmlDir = mkdtempSync(join(tmpdir(), `umwelten-card-${meta.num}-`));
  const htmlPath = join(tmpHtmlDir, "card.html");
  writeFileSync(htmlPath, html, "utf8");
  try {
    await cdp.goto(`file://${htmlPath}`, 250);
    await cdp.screenshot(join(ROOT, "examples", slug, "preview.png"));
    console.log(`CAPTURED ${slug}/preview.png (smoke=${smokeOut.ok ? "ok" : "warn"}, ${smokeOut.lines.length} lines)`);
  } finally {
    rmSync(tmpHtmlDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      only: { type: "string" },
    },
  });
  const filterNums = values.only
    ? new Set(values.only.split(",").map((s) => s.trim().padStart(2, "0")))
    : undefined;

  const folders = readdirSync(join(ROOT, "examples"), { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^\d{2}-/.test(d.name) && existsSync(join(ROOT, "examples", d.name, "README.md")))
    .map((d) => d.name)
    .sort()
    .filter((slug) => !filterNums || filterNums.has(slug.slice(0, 2)));

  mkdirSync(join(ROOT, "build"), { recursive: true });
  const cdp = await ChromeCdp.launch();
  try {
    for (const slug of folders) {
      const num = slug.slice(0, 2);
      if (num === "32") await captureLiveLab32(cdp);
      else if (num === "29") await captureLiveLab29(cdp);
      else if (num === "30") await captureLiveLab30(cdp);
      else if (num === "31") await captureLiveLab31(cdp);
      else if (num === "28") await captureLiveLab28(cdp);
      else if (num === "13") await captureLiveLab13(cdp);
      else if (num === "36") await captureLiveLab36(cdp);
      else if (num === "38") await captureLiveLab38(cdp);
      else if (num === "39") await captureLiveLab39(cdp);
      else await captureInspectionCard(cdp, slug);
    }
  } finally {
    await cdp.close();
  }
  console.log(`Done generating previews for ${folders.length} lab(s).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
