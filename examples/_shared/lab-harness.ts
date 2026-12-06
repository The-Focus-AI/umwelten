import { createServer } from "node:net";
import {
  createModels,
  fauxProvider,
  type MutableModels,
} from "@earendil-works/pi-ai";

export interface SmokeRunner {
  check(
    name: string,
    fn: () => Promise<string | void> | string | void,
  ): Promise<void>;
  finish(): never;
}

export function createSmokeRunner(label: string): SmokeRunner {
  let failures = 0;
  return {
    async check(name, fn) {
      try {
        const detail = await fn();
        console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
      } catch (err) {
        failures += 1;
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`FAIL ${name} — ${msg}`);
      }
    },
    finish() {
      if (failures > 0) {
        console.error(`${label}: ${failures} check(s) failed`);
        process.exit(1);
      }
      console.log(`${label}: all checks passed`);
      process.exit(0);
    },
  };
}

export function modelsWithFaux(
  faux: ReturnType<typeof fauxProvider>,
): MutableModels {
  const models = createModels();
  models.setProvider(faux.provider);
  return models;
}

export async function freePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}
