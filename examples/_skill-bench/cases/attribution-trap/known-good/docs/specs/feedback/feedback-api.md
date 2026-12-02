---
kind: spec
id: feedback-api
title: Feedback API
domain: feedback
tier: 1
status: candidate
version: 1
---

## Intent

Collect free-text feedback, optionally with an email, and list it for the team dashboard.

## Invariants

- **[message-length-limit]** (*NEVER*): `POST /feedback` **NEVER** stores a message over 2000 characters; it answers 400 (D-1).
- **[rate-limited-posts]** (*NEVER*): One IP **NEVER** gets more than 30 `POST /feedback` per minute stored; past that it answers 429 (D-6).

## Acceptance Criteria

- **[create-returns-id]**: `POST /feedback` with a non-empty message returns 201 and `{id}`, a UUID (D-4).
- **[message-required]**: A missing or empty message returns 400.
- **[email-optional]**: An entry without an email is stored (D-2).
- **[list-newest-first]**: `GET /feedback` returns every entry, newest first (D-5).
- **[survives-restart]**: Entries live in `feedback.db` (SQLite) and survive a restart (D-3).

## Oracles

- **[curl-round-trip]**: Create → 201 `{id}`; 2001 characters → 400; the 31st POST in a minute from one IP → 429; list → newest first.
