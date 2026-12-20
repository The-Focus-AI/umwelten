import assert from "node:assert/strict";
import { mock } from "node:test";
import { parallelSearch } from "../_shared/conversation/parallel.ts";
import { createRouter } from "../_shared/conversation/router.ts";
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
const platform = { question: "Which platform at Union Station?", source: 1 };
train.beat = { openQuestions: [platform] };
assert.deepEqual(recall(state, "plat")[0].questions, [platform]);
assert.deepEqual(recall(state, "plat", "clock")[0].questions, []);
state.turns[2].beat = { openQuestions: [] };
assert.ok(
  recall(state, "plat").every((e) => !e.questions.length && !e.matches.length),
);
assert.deepEqual(recall(state, "plat", "travel", train)[0].questions, [
  platform,
]);
console.log(
  "PASS attention timeout, subject change, focus, recall, archive and fork boundaries",
);

const today = new Date().toISOString().slice(0, 10);
const history = {
  topics: [
    { id: "ski", title: "Skiing" },
    { id: "flight", title: "Atlanta flight" },
  ],
  turns: ["ski", "flight"].map((topic, i) => ({
    topic,
    id: i + 1,
    status: "done",
    text: "Any news?",
    sentAt: today,
    beat: {
      openQuestions: [],
      situation: {
        goal: topic,
        known: "Unconfirmed",
        waitingFor: i ? "Gate assignments" : "Weather and lift reports",
        through: i ? "2000-01-01" : today,
      },
    },
  })),
};
const router = createRouter(
  null,
  async (_, topics, previous) => ({ topics, previous }),
  history,
  () => {},
  undefined,
  () => {},
);
const weather = await router.preview({
  text: "any update from the recent weather",
});
assert.deepEqual(Object.keys(weather.topics), ["ski"]);
assert.equal(weather.previous.thread, "ski");
assert.match(weather.topics.ski, /Weather and lift reports/);
assert.ok((await router.preview({ text: "My Atlanta flight?" })).topics.flight);
const snapshot = router.state();
assert.deepEqual(
  snapshot.topics.map((t) => t.attention),
  ["Waiting", "Past"],
);
assert.deepEqual(
  recall(snapshot, "weather").map((e) => e.turn.topic),
  ["ski"],
);
assert.equal(recall(snapshot, "gate", "flight")[0].turn.topic, "flight");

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
