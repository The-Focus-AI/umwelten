import { resolve } from "node:path";
import { Command } from "commander";
import { loadHabitatManifest, serveHabitat } from "@umwelten/habitat";
import { sessionsCommand } from "@umwelten/sessions";

export const habitatCommand = new Command("habitat").description(
  "Run and manage self-contained DurableHabitats",
);

habitatCommand
  .command("up")
  .description("Load habitat.json and start the self-contained Habitat runtime and Umwelten Shell")
  .option("-d, --dir <path>", "Workspace directory or path to habitat.json", process.cwd())
  .option("-p, --port <n>", "HTTP port to listen on (0 for ephemeral)", "7460")
  .option("-m, --model <provider:model>", "Override model (e.g. mycel:default)")
  .action(async (opts: { dir: string; port: string; model?: string }) => {
    const port = Number.parseInt(opts.port, 10);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`Invalid port: ${opts.port}`);
    }

    const manifest = await loadHabitatManifest(resolve(opts.dir));
    const server = await serveHabitat({
      workspaceDir: manifest.rootDir,
      manifest,
      port,
      ...(opts.model ? { model: opts.model } : {}),
    });

    console.log(`Habitat "${server.habitat.id}" listening at ${server.url}`);
    console.log(`  Shell: ${server.url}/shell/`);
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

export const program = new Command("umwelten")
  .version("0.7.1")
  .description(
    "Model evaluations, cross-harness session sensemaking, self-contained DurableHabitats, and the Umwelten Shell — built on Pi and Pi Durable",
  );

program.addCommand(sessionsCommand);
program.addCommand(habitatCommand);
