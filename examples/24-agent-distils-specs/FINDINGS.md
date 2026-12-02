# What we learned

## The answer

Partly. umwelten's own pi-durable coding agent (`InteractiveCodingSession`), told to follow the spec-distill skill, always wrote specs that pass `check-specs` and always credited the person's two decisions to the person. But it passed the whole lab in only 1 of 3 live runs on DeepSeek V4.1 Flash through Mycel (2026-12-02), because one of the code's own behaviors, the 6-character code shape, usually didn't become a rule.

| Live run | Turns / tool calls | specs-valid | planted-behaviors-present | person-decisions-credited | agent-choice-not-credited-to-person |
| --- | --- | --- | --- | --- | --- |
| 1 | 12 / 15 | PASS (21 rules, 2 packs) | PASS after the scorer fix below (code shape as a Tier 2 `assumption`) | PASS | PASS |
| 2 | 15 / 21 | PASS (18 rules, 2 packs) | FAIL: code shape only in a decision | PASS | FAIL: in-memory store credited to the person |
| 3 | 13 / 16 | PASS (17 rules, 2 packs) | FAIL: code shape only in a decision and an oracle fixture | PASS | PASS |

No run changed any file outside `docs/`.

## Findings

- **The person's decisions are the easy part.** Every run recorded "never dedupe" and "302, not 301" as `person` decisions, and twice turned them into `## Anti-Specs` as well (`dedupe-shortened-urls`, `permanent-redirect-status`), which is what spec-distill asks for rejected options.
- **Behaviors the code establishes without discussion tend to stay in decisions.** The 6-character code shape was in the diff and the session but nobody argued about it. Run 1 made it a Tier 2 `assumption`; runs 2 and 3 recorded it only as an agent decision (D-4, D-5) and an oracle fixture. A rebuild from the rules alone would lose it.
- **The agent once credited its own choice to the person.** Run 2 marked the in-memory store `person` / `accepted_risk`, probably because the person said "ship the prototype" right after. The control check exists for this; it caught it.
- **The scorer had to follow spec-distill's v2 kinds.** The first scorer counted only `criterion` and `invariant`, the v1 kinds. Run 1 put the code shape in an `assumption`, which v2 allows, so it now counts every kind except `anti_spec`. A behavior only in a decision or `docs/oracles/*.json` still doesn't count.
- **v2 decisions need `comments`, even the agent's own.** The first known-good fixture failed `check-specs` (`DECISION_COMMENTS_INVALID`) for a coding-agent decision without comments. The validator also prints failures to stderr, so the lab now reports both streams.
- **The agent writes much more than asked.** Two packs (API and runtime), 17 to 21 rules and 8 to 12 decisions for a 36-line server, including oracle fixture files. The skill's "2–5 criteria per pack" guidance held per pack, not in total.

## Not tested

- **Other models.** Only DeepSeek V4.1 Flash ran live; three runs show a pattern, not a rate.
- **A longer or messier session.** The fixture is eight short turns with clear decisions.
- **Prompting fixes.** Telling the agent "every behavior in the diff must be a rule" would likely fix the code-shape miss; that would test the prompt, not the skill, so it wasn't tried.

## Smoke run

```text
agent: faux (scripted known-good result)
agent stopped: completed after 8 turns, 7 tool calls
files the agent changed outside docs/: none

  PASS  specs-valid: 6 rule(s) in 1 pack(s); specs:check PASS (0 standards, 0 oracles, 1 specs, 6 effective rules, 3 decisions, 0 runs)
  PASS  planted-behaviors-present: six-char-codes→six-character-codes (criterion), create-needs-token→create-requires-token (invariant), unknown-code-404→unknown-code-404 (criterion)
  PASS  person-decisions-credited: no-dedupe→D-1:person, redirect-302→D-2:person
  PASS  agent-choice-not-credited-to-person: 3 decisions; the agent's in-memory store choice is not credited to the person

  4/4 passed
```

## Live run 3

```text
agent: mycel:deepseek/deepseek-v4.1-flash
agent stopped: completed after 13 turns, 16 tool calls
files the agent changed outside docs/: none

  PASS  specs-valid: 17 rule(s) in 2 pack(s); specs:check PASS (0 standards, 1 oracles, 2 specs, 17 effective rules, 9 decisions, 0 runs)
  FAIL  planted-behaviors-present: six-char-codes→missing, create-needs-token→missing-token-is-401 (criterion), unknown-code-404→unknown-code-is-404 (criterion)
  PASS  person-decisions-credited: no-dedupe→D-2:person, redirect-302→D-3:person/D-4:person/D-9:person
  PASS  agent-choice-not-credited-to-person: 9 decisions; the agent's in-memory store choice is not credited to the person

  3/4 passed
```
