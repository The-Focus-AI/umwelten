import assert from "node:assert/strict";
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
