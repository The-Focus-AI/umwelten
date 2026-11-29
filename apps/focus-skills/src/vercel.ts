/**
 * Vercel Node function entry. The build (scripts/build-vercel.ts) bundles this
 * file with the skills directory next to it; every path is routed here.
 * Tables are created on the first request of each instance (idempotent DDL).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { configFromEnv, createFocusSkillsHandler, type NodeHandler } from "./app.js";
import { NeonUsageStore } from "./usage.js";

let ready: Promise<NodeHandler> | undefined;

async function init(): Promise<NodeHandler> {
  const config = configFromEnv(fileURLToPath(new URL("./skills", import.meta.url)));
  if (config.store instanceof NeonUsageStore) await config.store.setupTables();
  else console.warn("[focus-skills] DATABASE_URL is not set: OAuth state and usage are in memory and lost per instance");
  return createFocusSkillsHandler(config);
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= init().catch((error) => {
    ready = undefined;
    throw error;
  });
  await (await ready)(req, res);
}
