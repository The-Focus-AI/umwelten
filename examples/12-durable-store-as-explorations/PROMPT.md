# Prompt

```text
Build a self-contained script that runs one turn in a SQLite-backed DurableHabitat with a faux model, forks the conversation at the answer with habitat.fork and runs a different turn on the fork, and closes the habitat. Make habitat.sqlite and its directory read-only, then project the directory with @umwelten/sessions projectSessions and read each pi-durable session's messages through the registered pi-durable adapter. Check, one PASS/FAIL line each and exit 1 on any failure: the root and the fork become two Explorations; the root's messages contain nothing from the fork; the fork's messages start with the root's question and end with its own answer; every habitat.sqlite* file hashes the same before and after, with no new files.
```
