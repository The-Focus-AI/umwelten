# Verification Summary — `2026-12-03T16-36-41Z_017718e-dirty`

- **Git Base**: `017718e` (`docs/spec distill agent workbench (#585)`) on branch `chore/agent-only-labs-cleanup` (`D-59`: extracted labs `01`–`03`, `05`, `20`, `21`, `26`, `_client-env`, and `exchange/mycel-and-suppliers.md`; renamed `10-habitats-over-a2a` → `10-agents-over-a2a`; scrubbed `examples/` to Agent-only naming)
- **Totals (73 effective rules)**: **69 pass**, **0 fail**, **4 inconclusive**, **0 waived**

## Executed Checks

- `node --experimental-strip-types .agents/skills/spec-verify/scripts/check-specs.ts validate --root .` → **PASS** (`3 standards, 0 oracles, 8 specs, 73 effective rules, 59 decisions, 4 runs`)
- `pnpm typecheck` → **PASS** (all workspace `packages/*/tsconfig.json`, `examples/tsconfig.json`, `apps/focus-skills/tsconfig.json`)
- `pnpm lint` → **PASS** (`0` errors)
- `pnpm test:run` → **PASS** (`35/35` files, `339/339` tests in `5.48s`)
- `pnpm -r build` + `node packages/umwelten/dist/cli/entry.js --help` → **PASS**
- `pnpm run site:build` → **PASS** (`25 HTML pages + labs.css` in `build/site/`)
- `pnpm run demo:mcp-skills` → **PASS** (`examples/_chat/e2e.ts`)
- All 17 non-proposed lab offline smokes (`06`, `07`, `08`, `09`, `10`, `11`, `12`, `13`, `14`, `15`, `17`, `19`, `23`, `24`, `25`, `27`, `28`) → **PASS** (`17/17` passed)
- `rg -n "DurableHabitat|HabitatHost|serveHabitat|loadHabitatManifest|HabitatUIResource|HabitatCronTask|@umwelten/habitat|habitat\.sqlite" examples/` → **ZERO_MATCHES_IN_EXAMPLES**

## Non-Pass Verdicts

- `foundation/pi-model-runtime · mycel-requests-carry-cache-breakpoints` (`inconclusive`): Lab 03 moved to `The-Focus-AI/habitats-mycel`; `cacheControlFormat: "anthropic"` remains in `packages/pi/src/models.ts`.
- `orchestration/durable-habitats · {zero-secret-habitat-runtime, perimeter-correlated-audit-trace, client-environment-hybrid-egress}` (`inconclusive`): Lab 05 and `_client-env` moved to `The-Focus-AI/habitats-auth-proxy`.
