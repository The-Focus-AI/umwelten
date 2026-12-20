import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseFactory,
} from "@earendil-works/pi-ai";
import { DurableAgent } from "@umwelten/agent";
import { createJevBackend } from "@umwelten/evaluation";
import { modelsWithFaux } from "../_shared/lab-harness.js";
import {
  createRouter,
  systemOne,
  tools,
} from "../_shared/conversation/router.js";

const faux = fauxProvider({
  provider: "faux-lab40",
  models: [{ id: "test" }],
  tokensPerSecond: 1000,
});
let release!: () => void;
const gate = new Promise<void>((resolve) => {
  release = resolve;
});
let started = 0;
const respond: FauxResponseFactory = async (context) => {
  const last = context.messages.at(-1);
  if (
    context.messages.some(
      (m) =>
        m.role === "user" && contentText(m.content) === "Time across zones",
    )
  ) {
    const results = context.messages.filter((m) => m.role === "toolResult");
    if (results.length >= 6)
      return fauxAssistantMessage(`Compared ${results.length} clocks`);
    return fauxAssistantMessage(
      [fauxToolCall("clock", { zone: "Europe/Lisbon" })],
      { stopReason: "toolUse" },
    );
  }
  if (last?.role === "toolResult")
    return fauxAssistantMessage(contentText(last.content));
  const requests = context.messages
    .filter((m) => m.role === "user")
    .map((m) => contentText(m.content));
  if (requests.at(-1) === "Verify Lisbon")
    return fauxAssistantMessage(
      'Checking… <｜DSML｜ calls><｜DSML｜ invoke name="web_search">',
    );
  if (requests.includes("Verify Lisbon"))
    return fauxAssistantMessage(
      [fauxToolCall("clock", { zone: "Europe/Lisbon" })],
      { stopReason: "toolUse" },
    );
  if (requests.at(-1)?.startsWith("Research")) {
    started++;
    await gate;
  }
  if (requests.at(-1) === "Time chart") {
    return fauxAssistantMessage(
      [
        fauxToolCall("publish_ui_resource", {
          uri: "ui://clock",
          html: "<b>Lisbon</b>",
        }),
      ],
      { stopReason: "toolUse" },
    );
  }
  if (requests.at(-1) === "Time in Lisbon?") {
    return fauxAssistantMessage(
      [fauxToolCall("clock", { zone: "Europe/Lisbon" })],
      { stopReason: "toolUse" },
    );
  }
  return fauxAssistantMessage(requests.join(" / "));
};
faux.setResponses(Array(24).fill(respond));
const agent = await DurableAgent.open({
  id: "lab40-smoke",
  models: modelsWithFaux(faux),
  model: { provider: "faux-lab40", modelId: "test" },
  tools,
});
let invalidResponses = 0;
const choose = systemOne(
  createJevBackend({
    apiKey: "offline",
    endUser: "smoke",
    async fetch(_, init) {
      if (invalidResponses > 0) {
        invalidResponses--;
        return Response.json({ model: "offline", answers: {} });
      }
      const { state, questions } = JSON.parse(String(init?.body));
      const options = Object.keys(questions.topic.criteria);
      const hotels = options.find((k) => state.topics[k]?.includes("hotels"));
      const follow = state.message.includes("night");
      if (follow) {
        assert.ok(hotels);
        assert.match(JSON.stringify(state.topics), /flights/);
      }
      const level = state.message.startsWith("Research")
        ? "delegate"
        : state.message.startsWith("Time")
          ? "think"
          : "quick";
      const choice = (keys: string[], selected: string) => ({
        type: "choice",
        choice: selected,
        probabilities: Object.fromEntries(
          keys.map((k) => [k, Number(k === selected)]),
        ),
      });
      const topic = choice(options, follow ? hotels! : "fresh");
      if (state.message === "no no lets go direct") {
        topic.choice = hotels!;
        topic.probabilities[hotels!] = 0.5612;
        topic.probabilities[state.previous.thread] = 0.3887;
        topic.probabilities.fresh = 0.0501;
      }
      if (state.message === "Change it") {
        topic.probabilities.fresh = 0.51;
        topic.probabilities[hotels!] = 0.49;
      }
      return Response.json({
        model: "offline",
        answers: {
          level: choice(Object.keys(questions.level.criteria), level),
          topic,
        },
      });
    },
  }),
);
const history = { topics: [], turns: [] };
const router = createRouter(agent, choose, history, () => {});
const { turns } = router.state();
async function until(condition: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await delay(10);
  }
  assert.fail(JSON.stringify(turns));
}
try {
  await Promise.all(
    ["Research hotels", "Research flights"].map((text) =>
      router.submit({ text, voice: false }),
    ),
  );
  await until(() => started === 2);
  const preview = await router.preview({
    text: "no no lets go direct",
    voice: false,
  });
  assert.equal(preview.request.state.previous?.thread, turns[1].topic);
  assert.equal(preview.answers?.topic.selected, turns[0].topic);
  assert.equal(preview.target, "unclear");
  assert.equal(turns.length, 2);
  invalidResponses = 1;
  await router.submit({ text: "Under $300 per night", voice: true });
  assert.equal(turns[2].routing?.attempts, 2);
  assert.deepEqual(
    turns[2].routing?.request.state.topics,
    preview.request.state.topics,
  );
  assert.equal(turns[2].topic, turns[0].topic);
  assert.equal(turns[2].status, "queued");
  await router.submit({ text: "Time in Lisbon?", voice: false });
  await until(() => turns[3].status === "done");
  assert.match(turns[3].answer!, /\d+:\d+/);
  assert.deepEqual(turns[3].tools, ["clock"]);
  assert.equal(turns[0].status, "running");
  assert.equal(turns[1].status, "running");
  await assert.rejects(
    router.submit({ text: "Too soon", voice: false, scope: { fork: 1 } }),
  );
  release();
  await until(() => turns.every((t) => t.status === "done"));
  assert.equal(turns[2].answer, "Research hotels / Under $300 per night");
  await router.submit({ text: "Change it", voice: false });
  assert.equal(turns[4].status, "clarify");
  await router.submit({ resolve: 5, topic: turns[1].topic! });
  await until(() => turns[4].status === "done");
  assert.equal(turns[4].answer, "Research flights / Change it");
  await assert.rejects(router.submit({ resolve: 5, topic: "fresh" }));
  const branch = await router.submit({
    text: "Try hostels",
    voice: true,
    scope: { fork: 1 },
  });
  assert.ok(branch && branch !== turns[0].topic);
  assert.equal(router.state().topics.find((t) => t.id === branch)?.forkFrom, 1);
  await router.submit({
    text: "Near transit",
    voice: false,
    scope: { focus: branch },
  });
  await router.submit({
    text: "With breakfast",
    voice: true,
    scope: { focus: turns[0].topic! },
  });
  await until(() => turns.every((t) => t.status === "done"));
  assert.equal(turns[6].answer, "Research hotels / Try hostels / Near transit");
  assert.equal(
    turns[7].answer,
    "Research hotels / Under $300 per night / With breakfast",
  );
  await assert.rejects(
    router.submit({ text: "Lost", voice: false, scope: { focus: "missing" } }),
  );
  await router.submit({ topic: branch, archived: true });
  const afterArchive = await router.preview({
    text: "Change it",
    voice: false,
  });
  assert.ok(!(branch in afterArchive.request.state.topics));
  await assert.rejects(
    router.submit({ text: "Lost", voice: false, scope: { focus: branch } }),
  );
  await router.submit({ text: "Change it", voice: false });
  assert.ok(!turns[8].choices?.some((choice) => choice.id === branch));
  await router.submit({ topic: branch, archived: false });
  await router.submit({
    text: "Quiet",
    voice: false,
    scope: { focus: branch },
  });
  await until(() => turns[9].status === "done");
  assert.equal(
    turns[9].answer,
    "Research hotels / Try hostels / Near transit / Quiet",
  );
  await router.submit({
    text: "Time chart",
    voice: false,
    scope: { focus: turns[3].topic! },
  });
  await until(() => turns[10].status === "done");
  assert.ok(turns[10].tools?.includes("publish_ui_resource"));
  assert.equal((await router.views(11))[0].text, "<b>Lisbon</b>");
  assert.deepEqual(await router.views(4), []);
  invalidResponses = 2;
  await router.submit({ text: "What about a train instead?", voice: false });
  assert.equal(turns[11].status, "clarify");
  assert.ok(turns[11].choices?.some((c) => c.id === turns[1].topic));
  assert.equal(turns.length, 12);
  await router.submit({ text: "Time across zones", voice: false });
  await until(() => ["done", "error"].includes(turns[12].status));
  assert.equal(turns[12].answer, "Compared 6 clocks");
  assert.deepEqual(await router.views(13), []);
  assert.equal(turns.length, 13);
  await router.submit({
    text: "Verify Lisbon",
    voice: false,
    scope: { focus: turns[3].topic! },
  });
  await until(() => ["done", "error"].includes(turns[13].status));
  assert.equal(turns[13].routing?.level, "quick");
  assert.equal(turns[13].level, "think");
  assert.equal(turns[13].topic, turns[3].topic);
  assert.deepEqual(turns[13].tools, ["clock"]);
  assert.match(turns[13].answer!, /\d+:\d+/);
  assert.deepEqual(await router.views(14), []);
  assert.equal(turns.length, 14);
  // Restart after the durable answer landed but before the timeline was saved.
  turns[12].status = "running";
  delete turns[12].answer;
  const verified = turns[13].answer;
  turns[13].status = "running";
  delete turns[13].answer;
  faux.setResponses([]);
  createRouter(agent, choose, history, () => {});
  await until(() => ["done", "error"].includes(turns[12].status));
  assert.equal(turns[12].answer, "Compared 6 clocks");
  await until(() => ["done", "error"].includes(turns[13].status));
  assert.equal(turns[13].answer, verified);
  console.log(
    "PASS final answer from saved tool rounds and restart without replay",
  );
  console.log(
    "PASS fork at earlier reply, isolated focused text and voice, invalid targets rejected",
  );
  console.log(
    "PASS concurrent agents, live clock, isolated voice follow-up, clarification and duplicate rejection",
  );
} finally {
  release();
  await agent.close();
}
