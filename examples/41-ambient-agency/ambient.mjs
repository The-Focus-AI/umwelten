const working = (turn) => ["queued", "running"].includes(turn.status);
export function shouldRecede(turn, elapsed, focused, latest) {
  return (
    working(turn) &&
    turn.topic !== focused &&
    (elapsed >= 8000 || turn.id !== latest || !!focused)
  );
}

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];
export function recall(state, text, focused, fork) {
  const topics = new Map(
    state.topics
      .filter(
        (t) =>
          !t.archived &&
          (t.attention !== "Past" || focused === t.id || fork?.topic === t.id),
      )
      .map((t) => [t.id, t.title]),
  );
  const terms = new Set(
    words(text).filter(
      (w) =>
        !/^(the|what|how|about|can|you|that|this|for|and|with|from|please|are|was|would|could|should)$/.test(
          w,
        ),
    ),
  );
  const visible = state.turns.filter(
    (t) =>
      topics.has(t.topic) &&
      t.status !== "error" &&
      (!focused || t.topic === focused) &&
      (!fork || t.id <= fork.id),
  );
  const latest = new Map(
    visible.filter((t) => t.beat?.openQuestions).map((t) => [t.topic, t]),
  );
  return visible
    .map((turn) => {
      const title = turn.beat?.intent ?? turn.text;
      const questions =
        latest.get(turn.topic) === turn ? turn.beat.openQuestions : [];
      const brief = latest.get(turn.topic) === turn && turn.beat?.situation;
      const tokens = words(
        `${title} ${turn.text} ${turn.answer?.slice(0, 1200) ?? ""} ${questions.map((q) => q.question).join(" ")} ${brief ? [brief.goal, brief.known, brief.waitingFor].join(" ") : ""}`,
      );
      const matches = [...terms].filter((term) =>
        tokens.some((w) => w.startsWith(term)),
      );
      return { turn, title, matches, questions };
    })
    .sort(
      (a, b) => b.matches.length - a.matches.length || b.turn.id - a.turn.id,
    );
}

export function mount({ $, add, input, selectTopic, render }) {
  document.body.classList.add("ambient");
  $("h1").textContent = "What’s on your mind?";
  $("#intro p").textContent =
    "Start anywhere. Slow replies move aside while you keep talking.";
  const activityList = add($("#sidebar"), "section", "");
  $("#stream").after(activityList);
  const world = add($("#dock"), "section", "");
  world.id = "world";
  world.setAttribute("aria-label", "Understanding");
  $("#dock").prepend(world);
  add(
    document.head,
    "style",
    `
    .ambient h1 { font-size:clamp(34px,4vw,52px) }
    .ambient .thread { border-top:1px solid #dfd7e5; padding-top:7px }
    .ambient .thread .topic { min-width:0; font-weight:650 }
    .thread .label small { display:block; color:#137569; font:600 11px/1.5 system-ui; margin:4px 0 }
    .thread .label small.past { color:var(--muted) }
    .thread .label .goal { display:block; color:#51445b; font:13px/1.4 system-ui }
    #world .finding { color:#382e41; font:14px/1.55 system-ui; overflow-wrap:anywhere }
    #world .window { color:#137569; font-weight:600 }
    #sidebar section { max-height:35dvh; overflow:auto; flex:none }
    #sidebar section button { padding:5px 10px; font-size:13px }
    #sidebar section h2 { color:#137569; margin:16px 10px 5px }
    #world { background:#fffdfa; font-size:14px; overflow:auto; padding:0 22px 20px; border-left:1px solid var(--line); text-align:left }
    #world h2 { font:22px Georgia,serif; height:70px; display:flex; align-items:center; gap:10px; border-bottom:1px solid var(--line); margin:0 }
    #world h2:before { content:''; width:8px; height:8px; border-radius:50%; background:#278577; box-shadow:0 0 0 4px #e0f1eb }
    #world h3 { font:600 11px system-ui; text-transform:uppercase; letter-spacing:.11em; margin:24px 0 8px; color:#137569 }
    #world strong { display:block; font:21px/1.24 Georgia,serif; margin:6px 0 }
    #world p { font-size:13px; margin:6px 0 }
    #world button { text-align:left; width:100%; border-radius:10px; margin:4px 0; padding:11px; background:#f7f3f9; border:1px solid transparent }
    #world button:hover { border-color:#ac96c3 }
    #world .unknown { background:#edf6f1; color:#19584e; border-left:3px solid #308575; line-height:1.45 }
    #world .unknown:hover { background:#dfefe7; border-color:#308575 }
    #world small { display:block; color:var(--muted); font:12px/1.5 system-ui; margin-top:5px }
    #world .notice { border-top:1px solid var(--line); padding-top:14px; margin-top:24px; font-size:12px }
    article.receded { background:transparent; box-shadow:none; padding:0; border:0 }
    .receded button { width:100%; text-align:left; padding:12px 18px; border-radius:12px; border-left:3px solid var(--tone) }
    @media(min-width:1051px) { body.ambient { padding-right:340px } #world { position:fixed; inset:0 0 0 auto; width:340px } }
    @media(max-width:1050px) { #world { max-height:22dvh; border:1px solid var(--line); border-radius:14px; margin-bottom:8px; padding:8px 14px } #world h2 { display:none } #world h3 { margin:6px 0 } #world strong { font:600 14px system-ui } #world .notice { margin-top:8px; padding-top:6px } body.debug #world { display:none } }
  `,
  );
  const away = new Set();
  const day = (iso) =>
    new Date(iso).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    });
  function describe(button, topic, messages) {
    const brief = messages.findLast((t) => t.beat?.situation)?.beat.situation;
    if (!brief) return;
    const label = button.querySelector(".label");
    const past = topic.attention === "Past";
    add(
      label,
      "small",
      topic.attention +
        (brief.through
          ? ` · ${past ? "Ended" : "Through"} ${day(brief.through)}`
          : ""),
      past ? "past" : "",
    );
    add(label, "span", brief.goal, "goal");
  }
  const started = new Map();
  let wake;
  function activity(turns, focused) {
    clearTimeout(wake);
    const now = Date.now();
    let delay = Infinity;
    activityList.replaceChildren();
    for (const turn of turns) {
      if (turn.topic === focused || turn.status === "error")
        away.delete(turn.id);
      if (!working(turn)) {
        started.delete(turn.id);
        continue;
      }
      if (!started.has(turn.id)) started.set(turn.id, now);
      const elapsed = now - started.get(turn.id);
      if (shouldRecede(turn, elapsed, focused, turns.at(-1).id))
        away.add(turn.id);
      else if (!focused) delay = Math.min(delay, 8000 - elapsed);
    }
    if (delay < Infinity) wake = setTimeout(render, delay);
    for (const [label, items] of [
      ["Needs you", turns.filter((t) => t.status === "clarify")],
      ["Working", turns.filter(working)],
      ["Ready", turns.filter((t) => t.status === "done" && away.has(t.id))],
    ]) {
      if (!items.length) continue;
      add(activityList, "h2", `${label} · ${items.length}`);
      for (const turn of items) {
        const button = add(activityList, "button", "");
        add(button, "span", turn.beat?.intent ?? turn.text, "label");
        button.onclick = () => selectTopic(turn.topic, undefined, turn.id);
      }
    }
  }
  function compact(article, turn, topic) {
    if (!away.has(turn.id)) return false;
    article.classList.add("receded");
    article.style.setProperty("--tone", topic.color);
    const label =
      turn.status === "done"
        ? "Ready"
        : turn.status === "queued"
          ? "Queued"
          : "Working in background";
    add(
      article,
      "button",
      `${label} · ${turn.beat?.intent ?? turn.text} ↗`,
      "label",
    ).onclick = () => selectTopic(topic.id, undefined, turn.id);
    return true;
  }
  function context(state, focused, fork, draft, status) {
    const text = input.value.trim();
    const predicted = state.topics.find((t) => t.id === draft?.target);
    const entries = recall(
      state,
      text,
      focused ?? (predicted?.attention === "Past" ? predicted.id : undefined),
      fork,
    );
    const localMatch = entries.find((e) => e.matches.length);
    const target =
      focused ??
      fork?.topic ??
      draft?.target ??
      (text ? localMatch : entries[0])?.turn.topic;
    const current = state.topics.find((t) => t.id === target && !t.archived);
    const snapshot = state.turns.findLast(
      (t) =>
        t.topic === current?.id &&
        (!fork || t.id <= fork.id) &&
        t.beat?.situation,
    );
    const brief = snapshot?.beat.situation;
    world.replaceChildren();
    add(world, "h2", "Understanding");
    const heading = (label) => add(world, "h3", label);
    heading(
      text ? "Draft · not sent" : focused ? "In focus" : "Current context",
    );
    const prediction =
      target === "fresh"
        ? "New conversation"
        : target === "unclear"
          ? "Which thread?"
          : current?.title;
    add(
      world,
      "strong",
      fork
        ? `Fork · ${fork.beat?.intent ?? fork.text}`
        : (prediction ??
            (text
              ? (localMatch?.title ?? "Checking context")
              : (entries[0]?.title ?? "Listening for context"))),
    );
    if (draft) {
      const mode = {
        quick: "Quick answer",
        think: "Reasoning with tools",
        delegate: "Background task",
      }[draft.level];
      add(
        world,
        "p",
        `${mode} · ${focused ? "Manual scope" : "Predicted route"}`,
      );
    } else if (status)
      add(
        world,
        "p",
        localMatch && !focused ? `Local match · ${status}` : status,
      );
    else if (!entries.length)
      add(
        world,
        "p",
        "As you type, related messages and a likely route will appear here.",
      );
    const past = current?.attention === "Past" && !fork;
    if (brief) {
      const timing = [fork ? `As of turn ${snapshot.id}` : current.attention];
      if (brief.through)
        timing.push(`${past ? "Ended" : "Through"} ${day(brief.through)}`);
      add(world, "small", timing.join(" · "), "window");
      heading("Your goal");
      add(world, "p", brief.goal, "finding");
      heading(
        snapshot.sentAt
          ? `What I understood · ${day(snapshot.sentAt)}`
          : "What I understood",
      );
      add(world, "p", brief.known, "finding");
      if (snapshot.beat.questionsUnavailable)
        add(
          world,
          "small",
          "Update unavailable. Showing the previous understanding.",
        );
      if (past)
        add(
          world,
          "small",
          "This window has passed. These findings may be out of date.",
        );
      else if (brief.waitingFor) {
        heading("What could change");
        add(world, "p", brief.waitingFor, "finding");
      }
    }
    const relevant = entries.find(
      (e) => e.turn.topic === target && e.questions.length,
    );
    if (relevant) {
      heading(past ? "Left unanswered" : "Open questions");
      for (const q of relevant.questions) {
        const button = add(world, "button", q.question, "unknown");
        const source =
          state.turns.find(
            (t) => t.id === q.source && t.topic === relevant.turn.topic,
          ) ?? relevant.turn;
        add(
          button,
          "small",
          `Turn ${source.id} · ${source.beat?.intent ?? source.text} ↗`,
        );
        button.onclick = () => selectTopic(source.topic, undefined, source.id);
      }
    }
    const related = entries
      .filter((e) => !text || e.matches.length || e.turn.topic === target)
      .slice(0, 3);
    if (related.length) heading(text ? "Related messages" : "Recent messages");
    for (const { turn, title, matches } of related) {
      const button = add(world, "button", title);
      if (title !== turn.text)
        add(button, "small", `You: ${turn.text.slice(0, 150)}`);
      if (turn.status === "done" && turn.answer) {
        const excerpt = turn.answer
          .replace(/[#*`|]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        add(
          button,
          "small",
          `Reply: ${excerpt.slice(0, 140)}${excerpt.length > 140 ? "…" : ""}`,
        );
      }
      const source = [
        `Turn ${turn.id}`,
        matches.length ? `Matches: ${matches.join(", ")}` : "",
        turn.beat?.shift ? "New angle" : "",
      ].filter(Boolean);
      add(button, "small", source.join(" · "));
      button.onclick = () => selectTopic(turn.topic, undefined, turn.id);
    }
    const hints = [
      /weather|forecast|temperature/i,
      /currency|convert|\b(usd|eur|gbp)\b/i,
      /wikipedia|biography/i,
      /time|clock/i,
      /npm|package|dependencies/i,
      /\b(search|web|latest|news|sources|research)\b/i,
    ];
    const tools = [...document.querySelectorAll("#toolbox button")].filter(
      (button, i) => !button.hidden && hints[i].test(text),
    );
    if (tools.length) {
      heading("Possible tools");
      add(world, "p", tools.map((b) => b.textContent).join(" · "));
    }
    add(
      world,
      "p",
      "After a pause, drafts go to the classifier. Previewing starts no work. Open Inspector for the exact input.",
      "notice",
    );
  }
  return { away, activity, compact, context, describe };
}
