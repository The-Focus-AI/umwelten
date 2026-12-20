import { run } from "../_shared/conversation/run.js";

await run(40, () => import("./smoke.js"));
