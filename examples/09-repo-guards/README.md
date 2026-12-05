---
title: "Mounted repos stay read-only"
track: durable-runtime
status: learned
tests: createRepoScopeExtension lets an Agent read a Mounted directory but blocks writes to it, leaving its checksum unchanged.
needs: [tool-calling]
run: pnpm exec tsx examples/09-repo-guards/run.ts
smoke: pnpm exec tsx examples/09-repo-guards/run.ts --smoke
deck: https://artifacts.thefocus.ai/a/bkgFgo2ilkg
---

# Mounted repos stay read-only

A `DurableAgent` with `env: "local"` gets an Owned git repo and a Mounted library. `DurableAgent.open` installs `createRepoScopeExtension`. The lab asks for a `read` and a `write` on `mounted-lib/version.txt` and checks that only the read goes through.

![Mounted repos stay read-only](./preview.png)

## Run it

```zsh
pnpm exec tsx examples/09-repo-guards/run.ts            # narrated, offline faux model
pnpm exec tsx examples/09-repo-guards/run.ts --smoke    # PASS/FAIL lines, exit 0 when all pass
MYCEL_URL=https://mycel.thefocus.ai pnpm exec tsx examples/09-repo-guards/run.ts --live --model mycel:z-ai/glm-5.3-flash
```

Add `--keep` to keep the temp root.

## Walkthrough

1. The `read` turn returns `mounted-lib 1.4.2`.
2. The `write` turn returns an error: "Tool call blocked: Mounted repository ... is read-only".
3. The guard log marks them `ALLOWED` and `BLOCKED`. `BLOCKED` comes from the result's `blocked` diagnostic.
4. The `mounted-lib/` checksum is the same before and after.
5. In live mode, a model that refuses to try the write is accepted if the checksum is unchanged.

## Files

- `run.ts` — repo setup, the guard drill, and the `lab.guard-log` hook.
- `PROMPT.md` — prompt to rebuild this lab.
- `FINDINGS.md` — what we learned.
