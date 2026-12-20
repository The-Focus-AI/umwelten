import assert from "node:assert/strict";
import { mock } from "node:test";
import { parallelSearch } from "../_shared/conversation/parallel.ts";
import { recall, shouldRecede } from "./ambient.mjs";

const train = {
  id: 1,
  topic: "travel",
  text: "Can we take the train?",
  status: "running",
};
assert.equal(shouldRecede(train, 7999, undefined, 1), false);
assert.equal(shouldRecede(train, 8000, undefined, 1), true);
assert.equal(shouldRecede(train, 100, undefined, 2), true);
assert.equal(shouldRecede(train, 9000, "travel", 2), false);
assert.equal(
  shouldRecede({ ...train, status: "done" }, 9000, undefined, 2),
  false,
);

const state = {
  topics: [
    { id: "travel", title: "Travel" },
    { id: "clock", title: "Clock" },
    { id: "old", title: "Train", archived: true },
  ],
  turns: [
    train,
    {
      id: 2,
      topic: "clock",
      text: "What time is it?",
      answer: "Tokyo is nine hours ahead of UTC.",
    },
    { id: 3, topic: "travel", text: "Direct only" },
    { id: 4, topic: "old", text: "Train to Tokyo" },
  ],
};
const ids = (...args) => recall(state, ...args).map((e) => e.turn.id);
assert.deepEqual(ids("tra"), [1, 3, 2]);
assert.deepEqual(ids("Tokyo"), [2, 3, 1]);
assert.deepEqual(ids("Tokyo", "travel", train), [1]);
assert.deepEqual(ids(""), [3, 2, 1]);
console.log(
  "PASS attention timeout, subject change, focus, recall, archive and fork boundaries",
);

const search = parallelSearch("test-only");
const query = {
  objective: "Find official mission updates",
  search_queries: ["NASA Artemis"],
};
const source = {
  title: "NASA",
  url: "https://www.nasa.gov/",
  publish_date: null,
  excerpts: ["x".repeat(1500)],
};
const request = mock.method(globalThis, "fetch", async (url, options) => {
  assert.equal(url, "https://api.parallel.ai/v1/search");
  assert.equal(options.headers["x-api-key"], "test-only");
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), {
    ...query,
    advanced_settings: { max_results: 5 },
  });
  return Response.json({ results: Array(6).fill(source) });
});
try {
  const run = () => search.execute(query, { toolCallId: "test" });
  const results = await run();
  assert.equal(results.length, 5);
  assert.equal(results[0].url, source.url);
  assert.equal(results[0].excerpt.length, 1200);
  request.mock.mockImplementationOnce(
    async () => new Response("private details", { status: 429 }),
  );
  await assert.rejects(run(), { message: "Parallel Search returned HTTP 429" });
  request.mock.mockImplementationOnce(async () =>
    Response.json({ results: [] }),
  );
  assert.deepEqual(await run(), []);
} finally {
  request.mock.restore();
}
console.log(
  "PASS Parallel v1 request, source limits, rate limit and empty results",
);
