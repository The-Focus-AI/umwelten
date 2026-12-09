import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type VoicePanelId = "cascaded" | "byo-edge" | "dual-brain";

const VALID_PANELS: ReadonlySet<string> = new Set<VoicePanelId>([
  "cascaded",
  "byo-edge",
  "dual-brain",
]);

/**
 * Resolve the `@umwelten/voice` `components/` directory across both workspace
 * (`packages/voice/components`) and bundled `umwelten` dist (`dist/voice/components`).
 */
export function voiceComponentsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(here, "voice", "components"))) {
    return join(here, "voice", "components");
  }
  if (existsSync(join(here, "..", "voice", "components"))) {
    return resolve(here, "..", "voice", "components");
  }
  return resolve(here, "..", "components");
}

/**
 * Resolve the leaf directory for a single `@umwelten/voice` Shell panel so
 * Substrate's `scanCustomComponents()` mounts ONLY that panel.
 */
export function voicePanelDir(panel: VoicePanelId): string {
  if (!VALID_PANELS.has(panel)) {
    throw new Error(`Unknown voice panel "${String(panel)}"`);
  }
  return join(voiceComponentsDir(), panel);
}

/**
 * Serve the shared browser AudioWorklet helper (`components/lib/audio-worklets.js`)
 * at `/api/voice/audio-worklets.js` (or a custom `expectedPath`).
 */
export async function serveVoiceAudioWorklets(
  req: IncomingMessage,
  res: ServerResponse,
  pathname?: string,
  expectedPath = "/api/voice/audio-worklets.js",
): Promise<boolean> {
  const resolvedPath =
    pathname ?? new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  if (
    (req.method !== "GET" && req.method !== "HEAD") ||
    resolvedPath !== expectedPath
  ) {
    return false;
  }

  const filePath = join(voiceComponentsDir(), "lib", "audio-worklets.js");
  const code = await readFile(filePath, "utf8");
  res.writeHead(200, {
    "content-type": "application/javascript; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(req.method === "HEAD" ? undefined : code);
  return true;
}
