# Verification Run — `umwelten` (`2026-12-07T16-59-00Z_c2be7e2`)

- **Repository**: `umwelten`
- **Git Commit**: `c2be7e2`
- **Mode**: Mode 1 (Passive Live Audit + Deterministic Integration Suites) + Mode 2 (`mktemp -d` Cold-Rebuild `--bundle` Sufficiency Audit)
- **Total Effective Rules**: 99 (`95` pass, `4` inconclusive, `0` fail)

## Tier Breakdown

- **Tier 0**: 36 / 38 pass
- **Tier 1**: 56 / 58 pass
- **Tier 2**: 3 / 3 pass

## Evidence Highlights

- `check-specs.ts validate` and isolated `mktemp -d` `check-specs.ts bundle` Cold-Rebuild Sufficiency Audit passed with `0` errors.
- Automated verification suites passed at `c2be7e2` alongside live endpoint & Workbench contract checks.

## Non-Pass Verdicts

- **`[mycel-requests-carry-cache-breakpoints]`** (`inconclusive`): Lab 03 (03-mycel-prompt-caching) was extracted to The-Focus-AI/habitats-mycel; cacheControlFormat: 'anthropic' remains in packages/pi/src/models.ts. — *Proposal*: Verify end-to-end prompt caching in The-Focus-AI/habitats-mycel or add a unit test in packages/pi/src/models.test.ts.
- **`[zero-secret-habitat-runtime]`** (`inconclusive`): 05-zero-key-agents and _client-env were extracted to The-Focus-AI/habitats-auth-proxy; not runnable locally in this workspace. — *Proposal*: Verify in The-Focus-AI/habitats-auth-proxy CI.
- **`[perimeter-correlated-audit-trace]`** (`inconclusive`): 05-zero-key-agents and _client-env were extracted to The-Focus-AI/habitats-auth-proxy; not runnable locally in this workspace. — *Proposal*: Verify in The-Focus-AI/habitats-auth-proxy CI.
- **`[client-environment-hybrid-egress]`** (`inconclusive`): _client-env and 05-zero-key-agents were extracted to The-Focus-AI/habitats-auth-proxy; not runnable locally in this workspace. — *Proposal*: Verify in The-Focus-AI/habitats-auth-proxy CI.
