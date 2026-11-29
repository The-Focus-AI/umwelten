/**
 * Run the Focus skills server with node:http (local dev, or any Node host).
 *
 *   GITHUB_CLIENT_ID=… GITHUB_CLIENT_SECRET=… [DATABASE_URL=…] pnpm --filter @umwelten/focus-skills dev
 *
 * Without DATABASE_URL it uses the in-memory store.
 */

import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { configFromEnv, createFocusSkillsHandler } from "./app.js";
import { NeonUsageStore } from "./usage.js";

const config = configFromEnv(process.env.SKILLS_DIR ?? fileURLToPath(new URL("../skills", import.meta.url)));
if (config.store instanceof NeonUsageStore) await config.store.setupTables();
const handler = await createFocusSkillsHandler(config);
const port = Number(process.env.PORT ?? 7710);
createServer((req, res) => void handler(req, res)).listen(port, "127.0.0.1", () => {
  console.log(`focus-skills on http://127.0.0.1:${port}/mcp (${process.env.DATABASE_URL ? "Neon" : "memory"} store)`);
});
