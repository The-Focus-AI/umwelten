import { execFile } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Command } from "commander";
import {
  GALLERY_CATALOG,
  loadAgentManifest,
  serveAgent,
  startSubstrateGallery,
} from "@umwelten/agent";
import { sessionsCommand } from "@umwelten/sessions";

const execFileAsync = promisify(execFile);
const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface InitAgentWorkspaceOptions {
  dir: string;
  id?: string;
  name?: string;
  model?: string;
  initGit?: boolean;
  tagV0?: boolean;
  umweltenRoot?: string;
}

export interface InitAgentWorkspaceResult {
  dir: string;
  id: string;
  name: string;
  agentScript: string;
  packageJsonPath: string;
  gitInitialized: boolean;
  taggedV0: boolean;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function sanitizeWorkspaceId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
  const sliced = cleaned.slice(0, 128);
  return AGENT_ID_RE.test(sliced) ? sliced : "durable-workspace";
}

function defaultUmweltenRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
}

function buildAgentScript(
  projectDir: string,
  umweltenRoot: string,
  model?: string,
): string {
  const relUmwelten = relative(projectDir, umweltenRoot) || ".";
  const modelFlag = model ? ` --model ${JSON.stringify(model)}` : "";
  return `NODE_OPTIONS=--no-deprecation pnpm --dir "\${UMWELTEN_DIR:-${relUmwelten}}" exec tsx packages/cli/src/entry.ts agent up --dir "$PWD"${modelFlag}`;
}

export async function initAgentWorkspace(
  options: InitAgentWorkspaceOptions,
): Promise<InitAgentWorkspaceResult> {
  const dir = resolve(options.dir);
  const id = sanitizeWorkspaceId(options.id ?? basename(dir));
  const name = options.name?.trim() || id;
  const umweltenRoot = resolve(options.umweltenRoot ?? defaultUmweltenRoot());

  await mkdir(dir, { recursive: true });

  const gitignorePath = join(dir, ".gitignore");
  if (!(await fileExists(gitignorePath))) {
    await writeFile(
      gitignorePath,
      ["node_modules/", "dist/", ".DS_Store", "store/", ""].join("\n"),
      "utf8",
    );
  }

  const agentScript = buildAgentScript(dir, umweltenRoot, options.model);
  const pkgPath = join(dir, "package.json");
  if (await fileExists(pkgPath)) {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8")) as {
      scripts?: Record<string, string>;
      [k: string]: unknown;
    };
    pkg.scripts = { ...(pkg.scripts ?? {}) };
    if (!pkg.scripts.agent) {
      pkg.scripts.agent = agentScript;
      await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
    }
  } else {
    const pkg = {
      name: id,
      version: "0.1.0",
      private: true,
      type: "module",
      scripts: {
        agent: agentScript,
      },
    };
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }

  let gitInitialized = false;
  let taggedV0 = false;
  const shouldInitGit = options.initGit !== false;
  if (shouldInitGit && !(await fileExists(join(dir, ".git")))) {
    await execFileAsync("git", ["-C", dir, "init", "--initial-branch=main"]);
    try {
      await execFileAsync("git", ["-C", dir, "config", "user.name"]);
    } catch {
      await execFileAsync("git", ["-C", dir, "config", "user.name", "Workspace Author"]);
    }
    try {
      await execFileAsync("git", ["-C", dir, "config", "user.email"]);
    } catch {
      await execFileAsync("git", ["-C", dir, "config", "user.email", "author@local"]);
    }
    await execFileAsync("git", ["-C", dir, "add", "-A"]);
    await execFileAsync("git", ["-C", dir, "commit", "-m", "chore: initialize v0 workspace"]);
    gitInitialized = true;
    if (options.tagV0 !== false) {
      await execFileAsync("git", ["-C", dir, "tag", "v0"]);
      taggedV0 = true;
    }
  }

  return {
    dir,
    id,
    name,
    agentScript,
    packageJsonPath: pkgPath,
    gitInitialized,
    taggedV0,
  };
}

export const agentCommand = new Command("agent").description(
  "Run and manage self-contained DurableAgents",
);

agentCommand
  .command("init [dir]")
  .description(
    "Initialize a minimal, project-local DurableAgent workspace (.gitignore + package.json + git v0 tag)",
  )
  .option("-d, --dir <path>", "Target project directory")
  .option("--id <slug>", "Agent ID (defaults to sanitized directory name)")
  .option("--name <title>", "Human-readable agent name")
  .option(
    "-m, --model <provider:model>",
    "Default model (e.g. mycel:deepseek/deepseek-v4.1-flash)",
  )
  .option("--no-git", "Skip git init and initial v0 commit/tag")
  .option("--no-tag-v0", "Skip creating the v0 git tag")
  .option("--up", "Launch the agent server immediately after initialization")
  .option("-p, --port <n>", "HTTP port when --up is passed", "7460")
  .action(
    async (
      dirArg: string | undefined,
      opts: {
        dir?: string;
        id?: string;
        name?: string;
        model?: string;
        git?: boolean;
        tagV0?: boolean;
        up?: boolean;
        port: string;
      },
    ) => {
      const targetDir = opts.dir ?? dirArg ?? process.cwd();
      const res = await initAgentWorkspace({
        dir: targetDir,
        id: opts.id,
        name: opts.name,
        model: opts.model,
        initGit: opts.git,
        tagV0: opts.tagV0,
      });

      console.log(`Initialized DurableAgent workspace "${res.id}" at ${res.dir}`);
      console.log(`  Package: ${res.packageJsonPath}`);
      if (res.gitInitialized) {
        console.log(`  Git:     initialized${res.taggedV0 ? " (tagged v0)" : ""}`);
      }
      console.log(`  Start:   cd ${res.dir} && pnpm run agent`);

      if (opts.up) {
        const port = Number.parseInt(opts.port, 10);
        if (!Number.isInteger(port) || port < 0 || port > 65535) {
          throw new Error(`Invalid port: ${opts.port}`);
        }
        const server = await serveAgent({
          workspaceDir: res.dir,
          id: res.id,
          name: res.name,
          port,
          ...(opts.model ? { model: opts.model } : {}),
        });
        console.log(`Agent "${server.agent.id}" listening at ${server.url}`);
        console.log(`  Shell: ${server.url}/shell/`);
        await new Promise<void>((resolveStop) => {
          const stop = async () => {
            await server.close();
            resolveStop();
          };
          process.once("SIGINT", () => void stop());
          process.once("SIGTERM", () => void stop());
        });
      }
    },
  );

agentCommand
  .command("up")
  .description("Start the self-contained DurableAgent runtime and Umwelten Shell for a directory (agent.json optional)")
  .option("-d, --dir <path>", "Workspace directory or path to agent.json", process.cwd())
  .option("-p, --port <n>", "HTTP port to listen on (0 for ephemeral)", "7460")
  .option(
    "-m, --model <provider:model>",
    "Override model (e.g. local:qwen4-35b-a3b-llamacpp, ollama:inkling-2-mini:latest, mycel:default)",
  )
  .option(
    "--classifier-model <provider:model>",
    "Override System 1 classifier model for Classifier Beats",
  )
  .action(async (opts: { dir: string; port: string; model?: string; classifierModel?: string }) => {
    const port = Number.parseInt(opts.port, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${opts.port}`);
    }

    const target = resolve(opts.dir);
    const hasManifest =
      target.endsWith(".json") || (await fileExists(join(target, "agent.json")));
    const manifest = hasManifest ? await loadAgentManifest(target) : undefined;
    const workspaceDir = manifest ? manifest.rootDir : target;

    const server = await serveAgent({
      workspaceDir,
      ...(manifest
        ? { manifest }
        : { id: sanitizeWorkspaceId(basename(workspaceDir)) }),
      port,
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.classifierModel ? { decisionModel: opts.classifierModel } : {}),
    });

    console.log(`Agent "${server.agent.id}" listening at ${server.url}`);
    console.log(
      `  Model: ${
        server.model
          ? `${server.model.provider}:${server.model.modelId}`
          : "none (start local-model-labs-m4-max with `mise run serve -- start`, start Ollama, or set UMWELTEN_MODEL / MYCEL_API_KEY)"
      }`,
    );
    console.log(`  Shell: ${server.url}/shell/`);
    if (server.mcpUrl) console.log(`  MCP:   ${server.mcpUrl}`);
    console.log(`  A2A:   ${server.url}/.well-known/agent-card.json`);

    await new Promise<void>((resolveStop) => {
      const stop = async () => {
        await server.close();
        resolveStop();
      };
      process.once("SIGINT", () => {
        void stop();
      });
      process.once("SIGTERM", () => {
        void stop();
      });
    });
  });

export const substrateCommand = new Command("substrate").description(
  "Inspect and preview @umwelten/substrate components and themes",
);

substrateCommand
  .command("gallery")
  .description("Launch the interactive Substrate Component & Design Language Gallery")
  .option("-p, --port <n>", "HTTP port to listen on (0 for ephemeral)", "7491")
  .option("-H, --host <host>", "Bind host", "127.0.0.1")
  .option("--smoke", "Run offline gallery verification and exit cleanly")
  .action(async (opts: { port: string; host: string; smoke?: boolean }) => {
    const port = opts.smoke ? 0 : Number.parseInt(opts.port, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${opts.port}`);
    }
    const server = await startSubstrateGallery({ port, host: opts.host });
    if (opts.smoke) {
      try {
        const res = await fetch(`${server.url}/api/catalog`);
        if (!res.ok) throw new Error(`GET /api/catalog failed: ${res.status}`);
        const catalog = (await res.json()) as {
          items: Array<{ id: string; kind: string }>;
          validations: Record<string, { ok: boolean; errors: string[] }>;
        };
        const failed = Object.entries(catalog.validations).filter(([, v]) => !v.ok);
        if (failed.length > 0) {
          throw new Error(
            `Contract validation failed: ${failed.map(([k, v]) => `${k}: ${v.errors.join("; ")}`).join(" | ")}`,
          );
        }
        console.log(
          `PASS Substrate Gallery smoke (${catalog.items.length} entries, ${Object.keys(catalog.validations).length} validated components)`,
        );
      } finally {
        await server.close();
      }
      return;
    }

    console.log(`Substrate Gallery listening at ${server.url} (${GALLERY_CATALOG.length} entries)`);
    await new Promise<void>((resolveStop) => {
      const stop = async () => {
        await server.close();
        resolveStop();
      };
      process.once("SIGINT", () => void stop());
      process.once("SIGTERM", () => void stop());
    });
  });

export const program = new Command("umwelten")
  .version("0.7.1")
  .description(
    "Model evaluations, cross-harness session sensemaking, DurableAgents, and the Umwelten Shell — built on Pi and Pi Durable",
  );

program.addCommand(sessionsCommand);
program.addCommand(agentCommand);
program.addCommand(substrateCommand);
