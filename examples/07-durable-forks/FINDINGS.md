# What we learned

## The answer

A fork is one `conversations` row with `parent: { conversationId, at }`. No entries are copied: the `entries` table holds only the fork's own new entries under its id (4 rows for one tool turn), and it reads the 3 inherited entries through the parent. The parent's entry count stayed the same. `ConversationAnnotationsDoc` is declared `fork: "initial"`, so the fork starts with 0 annotations and only gets annotations for its own turns.

## Gotchas

- **Probes only see text.** `TurnAnnotationProbe.evaluate` gets the last user and assistant text. The `tool-audit` probe needs a `ToolTask` `afterTool` hook (`lab.tool-audit`) to see tool calls.
- **Annotations are one doc per probe.** `getAnnotations(probeId, convId)` returns one probe's list. Joining the lists and slicing by the old length gives wrong "new" items. Compare by probe id, answer entry id, and `createdAt` instead.
- **Fork ids are record ids.** The fork's conversation id (24 in the smoke run) comes from the shared id sequence, not a small counter.
- **Querying the SQLite file directly:** the `record` column is JSON. Close the habitat before opening the file, and open it read-only.
- **Live models may use extra tools.** On GLM, turn 2's audit was `bash:-:OK, write:owned-app/notes.txt:OK`. The check only needs the write.
- **`--live` through Mycel needs `MYCEL_URL`.** It defaults to `localhost:7438`. Use `MYCEL_URL=https://mycel.thefocus.ai`.

## Not tested

- Forking a fork, and forking at a non-answer entry.
- Docs declared with another `fork` policy.
- Concurrent turns on parent and fork.

## Changes from the torture box

- The SQLite `one-row` and `zero-copy` checks are new; before, the lab only compared entry counts.
- The `fork-docs-empty` check is new; before, it was stated but not checked.

## Smoke run

```text
PASS probes: each root turn recorded one annotation per probe [summary-tag, tool-audit]
PASS tool-audit: turn 2 tool-audit = "write:owned-app/notes.txt:OK"
PASS fork-docs-empty: fork 24 starts with 0 annotations (fork: "initial")
PASS parent-unchanged: parent entries 7 -> 7; fork sees 3 inherited + 4 new
PASS fork-probes: fork has 2 annotations, all for its own turn #37
PASS fork-side-effect: plan-b.txt written by the fork turn
PASS one-row: 1 conversations row with a parent: {"conversationId":1,"at":11}
PASS zero-copy: entries rows stored under the fork = 4 (only its new entries; nothing copied)
```

Live run (`--live --model mycel:z-ai/glm-5.3-flash`): all seven checks PASS (`fork-side-effect` is offline only).
