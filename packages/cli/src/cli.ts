import { resolve } from "node:path";
import { Command } from "commander";
import {
  GALLERY_CATALOG,
  loadAgentManifest,
  serveAgent,
  startSubstrateGallery,
} from "@umwelten/agent";
import { sessionsCommand } from "@umwelten/sessions";

export const agentCommand = new Command("agent").description(
  "Run and manage self-contained DurableAgents",
);

agentCommand
  .command("up")
  .description("Load agent.json and start the self-contained DurableAgent runtime and Umwelten Shell")
  .option("-d, --dir <path>", "Workspace directory or path to agent.json", process.cwd())
  .option("-p, --port <n>", "HTTP port to listen on (0 for ephemeral)", "7460")
  .option(
    "-m, --model <provider:model>",
    "Override model (e.g. local:qwen4-35b-a3b-llamacpp, ollama:inkling-2-mini:latest, mycel:default)",
  )
  .action(async (opts: { dir: string; port: string; model?: string }) => {
    const port = Number.parseInt(opts.port, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${opts.port}`);
    }

    const manifest = await loadAgentManifest(resolve(opts.dir));
    const server = await serveAgent({
      workspaceDir: manifest.rootDir,
      manifest,
      port,
      ...(opts.model ? { model: opts.model } : {}),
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
