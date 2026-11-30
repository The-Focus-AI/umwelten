# Prompt

```text
Build a self-contained "Dynamic Agent Builder -> Session Spec Verify -> Production Ejection" lab under `examples/lab-09-agent-factory/` on top of `@umwelten/habitat` and our `.agents/skills/{spec-extract,spec-refactor,verify-deploy}` spec validator (`check-specs.ts`).

Read these files first to match exact APIs and spec formats:
- `packages/habitat/src/durable/durable-habitat.ts`
- `packages/habitat/src/durable/extensions.ts`
- `packages/habitat/Dockerfile`
- `docs/INDEX.md`
- `docs/specs/orchestration/durable-habitats.md`
- `.agents/skills/spec-extract/SKILL.md`
- `.agents/skills/verify-deploy/SKILL.md`
- `.agents/skills/spec-refactor/scripts/check-specs.ts`

Requirements:
1. Create:
   - `examples/lab-09-agent-factory/eject.ts` (clean declarative agent config schema + generator that extracts a standalone runnable agent project + `docs/specs/` + `docs/decisions.jsonl` into an explicit target directory, with zero scratch/mock monorepo clutter).
   - `examples/lab-09-agent-factory/verify.ts` (programmatic runner executing `check-specs.ts --root <ejectDir> --effective --json`, running static + Mode 2 `mktemp -d` isolated runtime drills against the ejected agent — HTTP `/health`, `401` unauth A2A, authorized A2A task, and R/O mount enforcement — and writing an immutable `docs/runs/<timestamp>_<sha>/{verdicts.jsonl,summary.md}` pass validated again with `check-specs.ts --root <ejectDir>`!).
   - `examples/lab-09-agent-factory/server.ts` (Bell Labs Warm Paper HTTP + SSE Builder UI on `127.0.0.1:7459` where you hot-edit an agent config — name, model, instructions, Owned/Mounted paths, optional cron schedule, A2A auth, `ui://` tools — test it in live chat over offline `fauxProvider` or `--live`, preview distilled specs/decisions, click **Eject Production Repo** into a chosen output dir, and click **Run verify-deploy Gate** to see immutable PASS/FAIL verdicts!).
   - `README.md`.
2. Ensure `--smoke` mode in `server.ts` (or `run.ts`):
   - Boots the Dynamic Builder on port `0`, hot-reloads an agent config with an Owned R/W dir + Mounted R/O policy dir, runs a chat turn + tool trace, ejects the agent into a temporary `mktemp -d` standalone directory, runs `check-specs.ts --root <ejectDir>` AND `verify.ts` against that ejected directory, asserts every rule verdict in `verdicts.jsonl` is `"pass"`, and cleans up temp state cleanly in `finally`.
3. IMPORTANT for `eject.ts`: keep generated specs genuinely aligned with `.agents/skills/spec-refactor/scripts/check-specs.ts` schema requirements (YAML frontmatter `kind: spec`, `id`, `title`, `layer`, `version: 1`, `## Intent`, `## Invariants`, `## Acceptance Criteria` with `**[kebab-slug]**`, `## Verification`, valid `docs/INDEX.md` links, and valid JSON lines in `docs/decisions.jsonl` and `docs/runs/.../verdicts.jsonl`). Verify by running `node --experimental-strip-types .agents/skills/spec-refactor/scripts/check-specs.ts --root <ejectDir>` directly inside `--smoke`!
4. Bind UI/HTTP strictly to `127.0.0.1`, validate inline `<script>` with `new Function`, use zero `any` types, and keep `pnpm run specs:check` on the main repo completely green.
```
