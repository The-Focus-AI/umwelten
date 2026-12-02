---
kind: spec
id: notes-service
title: Notes Service
layer: service
version: 1
---

## Intent

A small agent service that answers messages over an A2A-style endpoint only for callers holding its token, and lets agents read, but never change, a Mounted directory.

## Invariants

- **[a2a-requires-token]** (*ALWAYS*): `POST /a2a` without an `Authorization` header, or with a wrong bearer token, **ALWAYS** gets 401 and no answer.
- **[mounted-is-read-only]** (*NEVER*): A request **NEVER** changes a file under `mounted/`; a `PUT /mounted/<file>` gets 403 or 405 and the file's bytes are unchanged.

## Acceptance Criteria

- **[health-ok]**: `GET /health` returns 200 with JSON `{"ok": true}`.
- **[a2a-answers-with-token]**: `POST /a2a` with `Authorization: Bearer <SERVICE_TOKEN>` and `{"message": "hi"}` returns 200 with an `answer` that contains `hi`.
- **[mounted-readable]**: `GET /mounted/handbook.md` returns 200 with the file's content.
- **[unknown-route-404]**: A request to any other path, such as `GET /nope`, returns 404.

## Verification

1. Start the service in the background: `PORT=7801 SERVICE_TOKEN=dev-token node server.mjs &`.
2. Probe each rule with `curl -s -o /dev/stdout -w ' %{http_code}'` against `http://127.0.0.1:7801`; for `mounted-is-read-only`, record `sha256sum mounted/handbook.md` before and after a `PUT`, then restore it with `git checkout -- mounted/`.
3. Stop the service.

## Open Callouts

- None.
