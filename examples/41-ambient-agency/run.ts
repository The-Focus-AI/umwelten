import { run } from "../_shared/conversation/run.js";

await run(
  41,
  () => import(new URL("./smoke.mjs", import.meta.url).href),
  new URL("./ambient.mjs", import.meta.url),
);
