# What we learned

## The answer

A pi-durable store reads cleanly as Explorations. A root conversation and a fork of it become two Explorations. The fork's transcript starts with the root's question, then has its own turn; the root's transcript has nothing from the fork. Projection works on a store whose file and directory are read-only, and leaves the files byte-for-byte unchanged.

## What going through it found

- **Projection opened `habitat.sqlite` read-write.** pi-durable's `SqliteStorage.open` always runs migrations, so reading a store written by an older pi-durable would have migrated it in place, and a store the user can't write couldn't be read at all. The adapter now reads on a read-only connection that creates no files, and skips an older-schema store with a warning (D-31). With the old adapter this lab's read-only store projects 0 sessions.
- **A hash alone didn't catch it.** The first version only compared file hashes, and the old read-write reader passed: on a current store, pi-durable's migration writes left no trace in the main file. Making the store read-only is what turns a writing reader into a failure.
- **The lab tested three things.** It also loaded `@umwelten/pi` onto a stand-in host to promote a hard-coded rule into `FACTS.md`, and printed that session search can't find the conversation. Both are out:
  - **Promotion** promoted a constant, not something read from the conversation, so it showed the tool writes a file and nothing about Explorations. It becomes its own lab once it promotes from a projected conversation.
  - **Search** (`umwelten_session_search`) only scans Claude Code `*.jsonl` under `~/.claude/projects`, so it can't find pi-durable or pi JSONL sessions, although the tool's description says it can. It becomes its own lab once that's fixed; the options are to search what `projectSessions(cwd)` finds, add each adapter's roots, or narrow the description.
- **Forks weren't tested** before. They are now, and each fork is its own Exploration as the spec says.

## Gotchas

- **Register the adapters before projecting.** `projectSessions` uses whatever adapters are registered; with none it returns no sessions and no error. Call `getAdapterRegistry()` (or `initializeAdapters()`) first.
- **A fork's transcript includes what it inherited.** The adapter reads a fork's entries the way pi-durable presents them, parent entries first, so a fork's Exploration has the same name as its root (the first question).

## Not tested

- A live writer holding the store open while it's projected (the adapter then uses a plain read-only connection rather than an immutable one).
- Stores from an older pi-durable schema (the adapter's unit tests cover the skip).

## Smoke run

```text
  PASS  one-per-conversation: 2 pi-durable session(s), 2 Exploration(s) for root + 1 fork
  PASS  root-unchanged: root has 2 message(s) and none from the fork
  PASS  fork-inherits-and-diverges: fork has 4 message(s): the root's question, then its own turn
  PASS  store-untouched: read-only habitat.sqlite: hash 285625d2d34a543a -> 285625d2d34a543a, no new files

  4/4 passed
```
