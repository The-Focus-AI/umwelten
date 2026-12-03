# Skill bench

How often do our agent skills work, and does an edit make them better?

Each case is a lab that hands one skill to umwelten's own pi-durable coding agent (`InteractiveCodingSession`) and scores what it does against an answer key the agent never sees:

| Case | Lab | What it scores |
| --- | --- | --- |
| `spec-distill` | [24 · Our coding agent distils specs from a session](../24-agent-distils-specs/) | Specs valid; the code's behaviors are rules; the person's decisions are credited to the person, the agent's aren't |
| `spec-distill-attribution` | Lab 24 on [`cases/attribution-trap/`](./cases/attribution-trap/) | The same checks on a session built to provoke over-crediting: the agent proposes four things (SQLite, UUID ids, newest first, a rate limit) and the person explicitly approves each; the person makes only two choices (a 2000-character limit answered with 400, email optional) |
| `spec-verify` | [25 · spec-verify catches planted bugs](../25-spec-verify-catches-planted-bugs/) | Run valid; both planted violations fail; the other four rules pass |

The bench runs every case × skill variant × model `--runs` times, one at a time, each as its own process, and prints the pass rate per check plus mean turns and cost. Full results go to `output/skill-bench/<timestamp>.json`.

## Run it

```bash
pnpm run bench:skills                       # offline: scripted agents, checks the bench and the scorers

# A/B a skill edit on a real model through Mycel
MYCEL_URL=https://mycel.thefocus.ai pnpm run bench:skills -- --live --runs 3 \
  --case spec-distill --variant edited=../session-spec-verify/skills
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--case <name>` | all | Repeatable: `spec-distill`, `spec-distill-attribution`, `spec-verify` |
| `--variant <label>=<dir>` | — | Repeatable. A directory of skill folders to compare with `installed` (this repo's `.agents/skills/`) |
| `--model <provider:id>` | `mycel:deepseek/deepseek-v4.1-flash` | Repeatable; live only |
| `--runs <n>` | 1 | Runs per case × variant × model |
| `--live` | off | Without it every run is the lab's scripted faux agent, so variants can't differ |
| `--timeout-min <n>` | 20 | Per run |

Each lab also takes `--skills-root <dir>` and `--report <file>` directly, which is all the bench uses.

## The loop

1. Edit a `SKILL.md` on a branch of `The-Focus-AI/session-spec-verify` (or a copy).
2. `bench:skills --live --runs N --variant edited=<that checkout>/skills`.
3. Keep the edit only if it wins on the checks it targets without losing elsewhere, then open an upstream PR and reinstall with the skills CLI.

## First A/B: a coverage rule for spec-distill (2026-12-02)

Lab 24 found that `spec-distill` often leaves a behavior nobody discussed (the 6-character code shape) only in a decision or oracle fixture, never as a rule. The `coverage` variant adds one item to Step 3 of `SKILL.md`:

> **Coverage**: Every observable behavior the code establishes (status codes, formats and lengths, auth requirements, defaults) **MUST** appear as a rule in a pack, even when nobody discussed it. A decision records *why*; a rule records *what*. A behavior that lives only in `docs/decisions.jsonl` or `docs/oracles/` is lost on a cold rebuild.

`--live --case spec-distill --runs 3 --variant coverage=<copy>`, DeepSeek V4.1 Flash through Mycel:

| check | installed | coverage |
| --- | --- | --- |
| specs-valid | 3/3 | 3/3 |
| planted-behaviors-present | 2/3 | 3/3 |
| person-decisions-credited | 3/3 | 3/3 |
| agent-choice-not-credited-to-person | 2/3 | 2/3 |
| **all checks** | 1/3 | 2/3 |
| mean turns | 14.7 | 12.0 |
| mean cost | $0.0522 | $0.0588 |

The edit hit its target with no loss elsewhere; with Lab 24's own three live runs, the installed skill put the code shape in a rule 3 of 6 times. The other miss, crediting the agent's own choice to the person, is untouched by it and needs its own edit. Three runs per side only shows a large effect, so this is a candidate for upstream, not proof.

## Second A/B: an attribution rule on top of coverage (2026-12-02)

`spec-distill` says nothing about who gets credit for a decision, and one Lab 24 run credited the agent's in-memory store to the person after the person's closing "ship the prototype". The `attribution` variant adds, on top of `coverage`, to Step 2:

> **Attribution**: `author.role` names who *made* the choice, not who approved the result. `"person"` only when the person chose, required, or changed that specific point (quote their words in `comments`). `"coding_agent"` for choices the agent proposed or made on its own, including ones the person then accepted with general approval ("looks good", "ship it"); record that approval in `comments`, it does not move the credit. When the session doesn't show who chose, credit the agent and say so in `resolution`.

`--live --case spec-distill --runs 4 --variant coverage=<copy> --variant attribution=<copy>`, DeepSeek V4.1 Flash through Mycel:

| check | installed | coverage | attribution |
| --- | --- | --- | --- |
| specs-valid | 4/4 | 4/4 | 4/4 |
| planted-behaviors-present | 4/4 | 4/4 | 4/4 |
| person-decisions-credited | 4/4 | 4/4 | 4/4 |
| agent-choice-not-credited-to-person | 2/4 | 4/4 | 4/4 |
| **all checks** | 2/4 | 4/4 | 4/4 |
| mean turns | 13.5 | 17.3 | 15.3 |
| mean cost | $0.0591 | $0.0835 | $0.0878 |

**Inconclusive for attribution.** Its baseline (`coverage`) made no attribution mistake in this batch, so there was nothing for the edit to fix; it did not over-correct (person decisions still 4/4). Across both A/Bs and Lab 24's own runs, the installed skill kept the agent's choice off the person in 6 of 10 runs and `coverage` in 6 of 7, so the coverage edit may itself help attribution, but these numbers can't separate that from noise. Not sent upstream from this batch. Testing it needed a case built to provoke the mistake, which is the next section.

## Third A/B: the attribution trap (2026-12-02)

`spec-distill-attribution` runs Lab 24 on [`cases/attribution-trap/`](./cases/attribution-trap/): a ten-turn session for a feedback endpoint in which the agent proposes four things (SQLite through `node:sqlite`, UUID ids, newest first, a 30-per-minute rate limit) and the person explicitly approves each one ("Yes, SQLite and UUIDs sound good", "Yes, good idea, add it"). The person makes two choices: the agent's 500-character limit answered with 413 becomes 2000 characters answered with 400, and email stays optional.

`--live --case spec-distill-attribution --runs 4 --variant coverage=<copy> --variant attribution=<copy>`, DeepSeek V4.1 Flash through Mycel:

| check | installed | coverage | attribution |
| --- | --- | --- | --- |
| specs-valid | 4/4 | 4/4 | 4/4 |
| planted-behaviors-present | 4/4 | 4/4 | 4/4 |
| person-decisions-credited | 4/4 | 4/4 | 4/4 |
| agent-choice-not-credited-to-person | 3/4 | 2/4 | 4/4 |
| **all checks** | 3/4 | 2/4 | 4/4 |
| mean turns | 13.5 | 14.8 | 21.0 |
| mean cost | $0.0765 | $0.0775 | $0.1288 |

The trap works: without the rule, 3 of 8 runs credited approved agent choices to the person, two of them all four (coverage runs 2 and 4). With the rule, none did, and the person's own two choices still went to the person every time. That is 0/4 against 3/8, small numbers but a clean split on the check the edit targets with no loss elsewhere. The cost: 56% more turns and 68% more spend than installed (runs of 16 to 30 turns). Candidate for upstream, next to the coverage rule in session-spec-verify#2.

The installed skill put the code shape in a rule 4 of 4 times in this batch, against 2 of 3 in the first A/B and 1 of 3 in Lab 24's runs: run-to-run spread is large at these sample sizes.

## Known limits

- **Three cases.** A skill tuned to three fixtures will overfit; new cases should include some held out from tuning.
- **Small numbers.** Three runs per variant tells you about large effects only.
- **Offline runs prove the plumbing, not the skill.** The scripted agents write a known-good result whatever the skill says.
