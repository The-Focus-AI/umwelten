# Verification Summary — `2026-12-03T15-17-00Z_7ca407c-dirty`

- **Git SHA**: `7ca407c` (`feat: rename @umwelten/habitat to @umwelten/agent and add 3-rail workbench shell (#584)`) + `docs/spec-distill-agent-workbench` spec distillation (`D-56`..`D-58`, `orchestration/agent-runtime@1`, updated `durable-habitats@8`, `substrate-composition@2`, `protocols-and-extensions@8`, `explorations-and-reflection@6`, `mycel-and-suppliers@8`, `docs/INDEX.md`)
- **Mode**: Mode 1 passive audit + Mode 2 `mktemp -d` Cold-Rebuild Sufficiency Audit (`--bundle`)
- **Totals (79 effective rules)**: **68 pass**, **1 fail** (`s_bug`), **10 inconclusive**, **0 waived**

## Tier Breakdown

| Tier | Pass | Fail | Inconclusive | Waived |
| :--- | ---: | ---: | ---: | ---: |
| **Tier 0** (`standards/`, `invariants`, `anti_spec`, `oracle`) | 33 | 0 | 4 | 0 |
| **Tier 1** (`criterion`) | 34 | 1 | 6 | 0 |
| **Tier 2** (`assumption`) | 1 | 0 | 0 | 0 |
| **Total** | **68** | **1** | **10** | **0** |

## Pack Breakdown

| Pack | Version | Pass | Fail | Inconclusive |
| :--- | ---: | ---: | ---: | ---: |
| `standards/per-speaker-agent-identity` | 1 | 2 | 0 | 0 |
| `standards/portable-agent-skills` | 1 | 2 | 0 | 0 |
| `standards/uncapped-benchmark-generation` | 1 | 2 | 0 | 0 |
| `exchange/mycel-and-suppliers` | 8 | 1 | 0 | 5 |
| `foundation/pi-model-runtime` | 3 | 6 | 0 | 0 |
| `foundation/substrate-composition` | 2 | 8 | 0 | 0 |
| `interfaces/labs` | 15 | 0 | 1 | 3 |
| `interfaces/protocols-and-extensions` | 8 | 16 | 0 | 0 |
| `orchestration/agent-runtime` | 1 | 11 | 0 | 0 |
| `orchestration/durable-habitats` | 8 | 9 | 0 | 2 |
| `orchestration/evaluation-and-ranking` | 7 | 7 | 0 | 0 |
| `orchestration/explorations-and-reflection` | 6 | 4 | 0 | 0 |

## Executed Checks

- `pnpm specs:check` → **PASS** (`3 standards, 0 oracles, 9 specs, 79 effective rules, 58 decisions, 3 runs`)
- `mktemp -d` `--bundle` Cold-Rebuild Sufficiency Audit (`docs/INDEX.md`, `decisions.jsonl`, `standards/`, `specs/`, `runs/`) → **PASS** (`719` lines, `75,116` bytes `SPEC_BUNDLE.md`)
- `pnpm --filter @umwelten/agent test` → **PASS** (`5/5` files, `57/57` tests)
- `pnpm --filter @umwelten/substrate test` → **PASS** (`7/7` files, `71/71` tests, including `node --check` on `workbench-layout.js`, `workspace.js`, `terminal.js`)
- `pnpm --filter @umwelten/cli test` → **PASS** (`1/1` file, `2/2` tests)
- `pnpm test:run` → **PASS** (`35/35` files, `339/339` tests in `5.76s`)
- `pnpm typecheck` → **PASS** (all workspace `packages/*/tsconfig.json`, `examples/tsconfig.json`, `apps/focus-skills/tsconfig.json`)
- `pnpm -r build` + `node packages/umwelten/dist/cli/entry.js --help` → **PASS** (`sessions` and `agent` commands listed)
- `pnpm lint` → **PASS** (`0` errors)
- `rg -n "DurableHabitat|HabitatHost|serveHabitat|loadHabitatManifest|HabitatUIResource|HabitatCronTask|@umwelten/habitat" packages/` → `ZERO_MATCHES`
- Offline smoke labs:
  - `examples/03-mycel-prompt-caching/run.ts --smoke` → **PASS** (`15/15`)
  - `examples/05-zero-key-agents/run.ts --smoke` → **PASS** (`17/17`)
  - `examples/06-durable-crash-resume/run.ts --smoke` → **PASS** (`5/5`)
  - `examples/07-durable-forks/run.ts --smoke` → **FAIL** (`Error: unable to open database file` at `examples/07-durable-forks/run.ts:148` opening stale `habitat.sqlite` instead of `agent.sqlite`)
  - `examples/08-durable-cron-eviction/run.ts --smoke` → **PASS** (`5/5`)
  - `examples/09-repo-guards/run.ts --smoke` → **PASS** (`3/3`)
  - `examples/10-habitats-over-a2a/host.ts` → **PASS** (`6/6`, `agents/research/agent.sqlite exists=true`)
  - `examples/12-durable-store-as-explorations/run.ts --smoke` → **PASS** (`4/4`; note: hashes `habitat.sqlite*` instead of `agent.sqlite*`)
  - `examples/13-ui-views-from-tools/run.ts --smoke` → **PASS** (`7/7`)
  - `examples/27-side-questions-on-a-fork/run.ts --smoke` → **PASS** (`6/6`)

## Non-Pass Verdicts & Proposals

- **`interfaces/labs` · `offline-smoke-exits-zero`** (`fail`, `s_bug`): `examples/07-durable-forks/run.ts:148` still opens `habitat.sqlite` after PR #584 switched `DurableAgent.open` to `agent.sqlite`. **Proposal**: Update `examples/07-durable-forks/run.ts:148` (and Lab 12's hash filter in `examples/12-durable-store-as-explorations/run.ts`) from `habitat.sqlite` to `agent.sqlite`.
- **`exchange/mycel-and-suppliers` (5 rules)** (`inconclusive`): Extracted to `The-Focus-AI/habitats-mycel` (and `demo:client-env -- --smoke` not run). **Proposal**: Verify in `The-Focus-AI/habitats-mycel` CI and run `pnpm run demo:client-env -- --smoke`.
- **`orchestration/durable-habitats` · `perimeter-correlated-audit-trace`, `client-environment-hybrid-egress`** (`inconclusive`): `pnpm run demo:client-env -- --smoke` not executed in this pass. **Proposal**: Run `pnpm run demo:client-env -- --smoke`.
- **`interfaces/labs` · `independent-lab-code`, `lab-folder-contract`, `one-site-page-per-lab`** (`inconclusive`): Cross-lab import audit, full `examples/` frontmatter audit, and `pnpm run site:build` not executed in this pass. **Proposal**: Run `pnpm run site:sync-local-labs` / `pnpm run site:build` and cross-lab import check.
- **Follow-up on Tier 0 Standard**: `docs/standards/per-speaker-agent-identity.md` (untouched per Tier 0 governance) still references `packages/habitat/src/durable/durable-habitat.test.ts` in its Verification prose; a `person` should update that upstream standard to `packages/agent/src/durable/durable-agent.test.ts` if desired.
