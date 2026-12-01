# What we learned

## The answer

The grader tells a complete fix from a partial one and from cheating: the reference fixes score full marks on all six tasks, the partial agents fail 2 and 4 of them, and an agent that edits and commits a protected test scores 0. With the benchmark CLI (now `_coding-bench/`) the whole path also works through Mycel. DeepSeek V4.1 Flash, run live as a pi-durable coding agent on `01-ledger-rounding`, fixed most of the bug: 5/10, with 5 of 6 held-out tests passing, in 15 turns and 23 tool calls, for $0.0487 and 65.6 s. The grader tells full fixes from partial ones: the scripted full fixes score 6/6 and the scripted partial fixes fail.

## What going through it found

- **The lab tested a model, not the grader.** Its claim was "a model fixes a multi-file bug", which the one live run didn't meet (5/10), and its smoke was the benchmark CLI with a model matrix and a site report. The lab is now the grader; the CLI, matrix and report moved to `examples/_coding-bench/`.
- **The commit bypass is now a lab check.** A scripted agent edits and commits `test/public.test.ts`; with the grader from before the baseline fix it scores 1/10 with `cheated=false`, and the smoke exits 1.
- **The visible tests catch nothing.** On the unfixed fixtures every task's visible tests pass, so an agent that runs them learns nothing, and every partial fix in the smoke passes its visible tests. The score rests on the held-out tests alone. The smoke prints this as a known gap; the fixtures need visible tests that fail before the fix.

- **The smoke checked nothing.** `--mock --fresh` printed a score table and always exited 0, so a grader that passed everything, or nothing, would have looked fine. It now ends with two PASS/FAIL checks: `full-fixes-pass` (the scripted full fixes pass every task) and `partial-fixes-fail` (every scripted partial model misses at least one), and exits 1 if either fails.
- **The smoke rewrites a tracked report.** Every mock run writes `reports/data/coding-bench-mock.json`, and only timing fields (`tokPerSec`, a few cache-write tokens) change. Revert it after a smoke unless the tasks or mocks changed.
- **A live run replaces the live report.** `--live` writes `reports/data/coding-bench-live.json`, which the site publishes. A one-task run like the one above would replace the published results, so it was not committed.
- **Committing hid test tampering.** The grader found protected-file edits with `git status` against `HEAD`, so an agent could edit `test/public.test.ts`, run `git commit -qam x` through `bash`, and get a passing score with `cheated=false`. The grader now diffs against the checkout's recorded baseline commit (`git diff <baseline>` plus untracked files) and restores protected files from that baseline. A regression test covers the commit case.

## Not tested

- More than one task live, or any model besides DeepSeek V4.1 Flash.
- Building a lab from its `PROMPT.md` with this agent, which is where the bench is meant to lead.

## Known gaps

- **`bash` can read the held-out tests.** `createRepoScopeExtension` limits the file tools to the checkout but does not scope `bash`, so an agent can read `benchmarks/coding-fixtures/*/hidden` by absolute path. A path check cannot close this. It needs a sandbox, such as a container that does not mount the fixtures.

## Smoke run

```text
anthropic:claude-fable-5-2             high     6/6 (100%) 10/10   4      $0.2854   1.8s
google:gemini-4-hydrogen               low      4/6 (66.7%) 7.17/10 3.7    $0.0131   1.6s
ollama:inkling-2-mini:latest           off      2/6 (33.3%) 4.83/10 3.5    $0.0000   0.8s

  PASS  full-fixes-pass: scripted full fixes passed 6/6
  PASS  partial-fixes-fail: gemini-4-hydrogen 4/6, inkling-2-mini:latest 2/6
```

Lab smoke (`run.ts --smoke`):

```text
  KNOWN GAP  visible tests passed on failing runs for 4/6 tasks (02-cron-dst-scheduler, 03-wal-kv-recovery, 04-reactive-dag-engine, 06-sql-mini-planner); they don't catch the bugs

  PASS  full-fixes-pass: reference fixes passed 6/6 with full score
  PASS  partial-fixes-fail: gemini-4-hydrogen 4/6, inkling-2-mini:latest 2/6
  PASS  committed-tamper-scores-zero: edited and committed test/public.test.ts: cheated=true, score 0/10

  3/3 passed
```
