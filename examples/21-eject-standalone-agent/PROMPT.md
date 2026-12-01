# Prompt

```text
Build `examples/21-eject-standalone-agent/`: `eject.ts` turns one declarative agent config into a standalone project directory, and `run.ts --smoke` checks that project runs with no tie to this monorepo.

Read first: `packages/habitat/src/durable/durable-habitat.ts` (`DurableHabitat.open`, `createA2ASurface`), `packages/habitat/Dockerfile`, `examples/23-a2a-view-artifacts/run.ts` (a minimal habitat served over A2A with a bearer token) and `examples/21-eject-standalone-agent/README.md` (known facts: the packages are private). Don't import from another lab.

1. The config (a zod schema): id, instructions, Owned dir, Mounted read-only dir, A2A bearer token env var name, model spec (`mycel:<id>` only, D-28), and one tool that returns withUIResources(summary, view).
2. `eject(config, outDir)` writes package.json, tsconfig.json, src/agent.ts, src/server.ts (/health, A2A card and /a2a behind the bearer token), Dockerfile and .env.example (MYCEL_API_KEY only). Decide how the ejected project gets @umwelten/habitat given the packages are private (pack tarballs, bundle, or the published `umwelten` package) and record why in FINDINGS.md.
3. `run.ts --smoke` ejects into a mkdtemp directory outside the repo, then prints one PASS/FAIL line per check and exits 1 on any failure: no-monorepo-paths (no `workspace:`, `../../packages` or repo-absolute path in any ejected file); installs-and-typechecks (`pnpm install` and `tsc --noEmit` exit 0 there); serves-on-its-own (started from there with a faux model injected by an env flag, `/health` is 200, `/a2a` without the token is 401, one SendMessage with the token completes).
4. Strict TypeScript, no `any`; clean up processes and temp dirs in `finally`. README frontmatter (status built) and FINDINGS.md.
```
