# What we learned

## The answer

A fork is one `conversations` row with `parent: { conversationId, at }`. No entries are copied: the `entries` table holds only the fork's own new entries under its id (4 rows for one tool turn), and it reads the 3 inherited entries through the parent. It does not see the 4 entries the parent wrote after the fork point. The parent's entry records were identical, id for id and byte for byte, after the fork's turn.

## Gotchas

- **Fork ids are record ids.** The fork's conversation id (20 in the smoke run) comes from the shared id sequence, not a small counter.
- **Querying the SQLite file directly:** the `record` column is JSON. Close the habitat before opening the file, and open it read-only.
- **Live models may use extra tools.** On GLM, turn 2 ran `bash` before `write`. No check depends on which tools ran.
- **`--live` through Mycel needs `MYCEL_URL`.** It defaults to `localhost:7438`. Use `MYCEL_URL=https://mycel.thefocus.ai`.

## Not tested

- Forking a fork, and forking at a non-answer entry.
- How docs with a `fork` policy (such as `ConversationAnnotationsDoc`, `fork: "initial"`) behave on a fork. The probe and tool-audit material moved out of this lab; what we learned about it is in `docs/specs/orchestration/durable-habitats.md`.
- Concurrent turns on parent and fork.

## Changes from the torture box

- The SQLite `one-row` and `zero-copy` checks are new; before, the lab only compared entry counts.
- The `fork-docs-empty` check is new; before, it was stated but not checked.

## Trimmed to forks only

The `probes`, `tool-audit`, `fork-docs-empty`, `fork-probes` and `fork-side-effect` checks are gone. They tested annotation probes, a tool hook and the `write` tool, mostly on the root, not forks. `parent-unchanged` now compares full entry records instead of counts, and `inherits-to-fork-point` is new: it is the check the break test trips.

## Smoke run

```text
PASS inherits-to-fork-point: fork 20 sees entries [7, 10, 11]; parent up to #11: [7, 10, 11]; 4 later parent entries left out
PASS parent-unchanged: parent's 7 entry records identical before and after; fork added 4 of its own
PASS one-row: 1 conversations row with a parent: {"conversationId":1,"at":11}
PASS zero-copy: entries rows stored under the fork = 4 (only its new entries; nothing copied)
```
