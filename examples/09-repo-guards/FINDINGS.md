# What we learned

## The answer

`createRepoScopeExtension` allowed the `read` in `mounted-lib/`, blocked the `write` there, and left the checksum unchanged. A blocked call is committed as an ordinary error tool result, with a `blocked` diagnostic and the text "Tool call blocked: Mounted repository ... is read-only". The model sees it and can answer.

## Gotchas

- **The guard is installed for you.** `DurableHabitat.open` installs `createRepoScopeExtension` only when `env` is set. Without `env`, there are no coding tools and nothing to guard.
- **Live models may refuse the guard drill.** In one live run of the old torture box, GLM declined to attempt the mounted write, so the block never fired. Live mode accepts that as long as no write was allowed and the checksum is unchanged; offline mode requires the block.
- **Tell `ERROR` from `BLOCKED` by the diagnostic.** Both have `isError`. Only a block has a diagnostic with code `blocked`.
- **Paths are resolved against the Owned root.** Relative paths in tool calls resolve there, so the instructions ask for absolute paths.
- **`--live` through Mycel needs `MYCEL_URL`.** It defaults to `localhost:7438`. Use `MYCEL_URL=https://mycel.thefocus.ai`.

## Not tested

- `edit`, and writes through `bash` (the hook checks only a `path` argument, so `bash` is not guarded).
- Paths outside both roots, and symlinks from Owned into Mounted.
- A live model run in this split (only the offline faux run was done).

## Changes from the torture box

- The guard drill now stands alone. Checks are split into `read-allowed`, `write-blocked`, and `checksum` instead of one line.

## Smoke run

```text
PASS read-allowed: read mounted-lib/version.txt -> ALLOWED
PASS write-blocked: write mounted-lib/version.txt -> BLOCKED
PASS checksum: mounted-lib checksum f2d3c42413061073 -> f2d3c42413061073
```
