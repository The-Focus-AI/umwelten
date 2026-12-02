# Skill bench

How often do our agent skills work, and does an edit make them better?

Each case is a lab that hands one skill to umwelten's own pi-durable coding agent (`InteractiveCodingSession`) and scores what it does against an answer key the agent never sees:

| Case | Lab | What it scores |
| --- | --- | --- |
| `spec-distill` | [24 · Our coding agent distils specs from a session](../24-agent-distils-specs/) | Specs valid; the code's behaviors are rules; the person's decisions are credited to the person, the agent's aren't |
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
| `--case <name>` | all | Repeatable: `spec-distill`, `spec-verify` |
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

## Known limits

- **Two cases.** A skill tuned to two fixtures will overfit; new cases should include some held out from tuning.
- **Small numbers.** Three runs per variant tells you about large effects only.
- **Offline runs prove the plumbing, not the skill.** The scripted agents write a known-good result whatever the skill says.
