# What we learned

## The answer

Projection works: the pi-durable conversation becomes an Exploration, and discovery doesn't write to its SQLite files (same hash before and after). Promotion works: `umwelten_promote_knowledge` writes the rule into `FACTS.md`. **Search doesn't**: `umwelten_session_search` cannot find a pi-durable conversation.

## What going through it found

- **`umwelten_session_search` only searches Claude Code.** The tool's description says it searches "Pi, Pi Durable SQLite, Claude Code, Cursor", but `searchSessions` runs ripgrep over `*.jsonl` files under `~/.claude/projects` only (`defaultSearchRoots()`), and the tool passes no roots. A pi-durable conversation lives in SQLite, so it can never match; pi's own JSONL sessions aren't under that root either. Searching the lab's workspace for a phrase in the conversation returns 0 hits, while projection of the same directory finds it. This is a design limit of the search module (PRD #82 scoped it to Claude Code), so fixing it is a feature in `packages/sessions`, not done here.
- **The lab checked nothing and never searched.** It printed the projection and `FACTS.md` and always exited 0. It now has four checks and prints the search gap.
- **Projection opened `habitat.sqlite` read-write.** The pi-durable adapter read stores with `openNodeSqliteStorage`, which runs pi-durable's schema migrations on open, so reading a store written by an older pi-durable would have migrated it in place (and a store the user can't write couldn't be read at all). It now reads the store on a read-only SQLite connection that creates no files, and skips an older-schema store with a warning instead of migrating it.
- **The lab used `any`** for the mock host and tool calls. It now types the stand-in host locally, because `@earendil-works/pi-coding-agent` isn't resolvable from `examples/`.

## Options for the search gap

1. Have the tool also search the Explorations that `projectSessions(ctx.cwd)` finds, reading messages through each adapter's `getMessages`. This covers pi-durable, pi JSONL and Cursor in the current project.
2. Add each adapter's session roots to `defaultSearchRoots()`. Covers pi JSONL, but not SQLite.
3. Narrow the tool's description to Claude Code.

## Not tested

- Forked pi-durable conversations (the spec says each fork becomes its own Exploration).
- The extension loaded into a real `pi` process, and the `/umwelten-explorations` command.
- Auto-classification when `target` is omitted.

## Smoke run

```text
  KNOWN GAP  session search over this project finds 0 hit(s); pi-durable SQLite is not searched

  PASS  durable-projected: Pi Durable sessions: 1; exploration "How should tests run in CI?"
  PASS  store-untouched: habitat.sqlite* hash 8ce22dbaced5106c -> 8ce22dbaced5106c
  PASS  tools-registered: registered: umwelten_session_search, umwelten_promote_knowledge
  PASS  fact-promoted: FACTS.md contains the rule

  4/4 passed
```
