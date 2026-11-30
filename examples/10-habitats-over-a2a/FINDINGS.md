# What we learned

## The answer

One `HabitatHost` serves many habitats from one process, each from its own SQLite file opened on demand. Going through the lab found three bugs in `HabitatHost.createHttpHandler`, all fixed in the package with a regression test (`durable-habitat.test.ts`, "serves only safe habitat ids over HTTP…"):

- **Path traversal through the habitat id.** The id from `/habitats/<id>/` was percent-decoded and joined onto `dataDir`, so `/habitats/..%2F..%2Fescaped/…` opened (and created) a habitat directory outside the data directory. Ids must now match `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; anything else gets 400, and `HabitatHost.get()` rejects it too.
- **Concurrent first requests opened the file twice.** Two requests for a not-yet-open habitat each ran `DurableHabitat.open` on the same `habitat.sqlite`, which breaks pi-durable's one-writer rule. First opens in flight are now shared.
- **The agent card advertised an unreachable endpoint.** Without a `publicOrigin`, the card said `http://127.0.0.1/habitats/<id>/a2a`, with no port, so a client following the card got connection refused. It now uses the request's `Host`.

## What going through it found about the lab

- **The lab checked nothing.** It printed the card name and the raw task JSON and always exited 0. It now has six PASS/FAIL checks and exits 1 on failure.
- **The old README and prompt promised more than the code did** (repo guards, probes, `ui://` resources). Those are Labs 09, 07 and 13; this lab now tests only the host.
- **The existing host test never used `createHttpHandler`.** It wired one habitat's A2A surface to a server by hand, which is why none of these bugs showed up.

## Gotchas

- **Behind a proxy, set `publicOrigin`.** The `Host` fallback is right for direct access; a proxy that rewrites `Host` would advertise its internal address.
- **No auth by default.** Without a `bearerToken` from `configure`, each habitat allows unauthenticated loopback callers only.

## Not tested

- Idle eviction and reopen through HTTP (Lab 08 covers eviction directly).
- Authenticated habitats (`bearerToken`), and many habitats at once.
- A live model.

## Smoke run

```text
  PASS  lazy-open: before any request: 0 open, data dir exists=false
  PASS  card-reachable: card endpoint http://127.0.0.1:33607/habitats/research/a2a
  PASS  a2a-answer: TASK_STATE_COMPLETED "Answer 1 from a SQLite-backed habitat."
  PASS  own-sqlite: habitats/research/habitat.sqlite exists=true
  PASS  open-once: statuses 200, 200; habitat opened 1 time(s)
  PASS  id-traversal-refused: HTTP 400; open: [research, support]; data dir: [research, support]

  6/6 passed
```

Before the fix, 3/7: `card-reachable`, `card-endpoint-answers`, `open-once` and `id-traversal-refused` failed.
