---
kind: spec
id: link-shortener
title: Link Shortener
domain: links
tier: 1
status: candidate
version: 1
---

## Intent

Shorten URLs for our own tools: only callers holding the service token can create links, and anyone can follow a short code to its target.

## Invariants

- **[create-requires-token]** (*NEVER*): `POST /links` **NEVER** creates a link without `Authorization: Bearer <LINKS_TOKEN>`; without it the response is 401.

## Acceptance Criteria

- **[six-character-codes]**: `POST /links` with a valid token returns 201 and a code of 6 lowercase letters and digits.
- **[no-dedupe]**: Shortening the same URL twice returns two different codes (D-1).
- **[temporary-redirect]**: `GET /<code>` redirects with 302 and a `Location` header to the target (D-2).
- **[unknown-code-404]**: `GET /<code>` for an unknown code returns 404 with `{"error":"not found"}`.

## Oracles

- **[curl-round-trip]**: Create with the token → 201 `{code}`; follow the code → 302; an unknown code → 404; no token → 401.

## Open Callouts

- Links live in memory and are lost on restart (D-3).
