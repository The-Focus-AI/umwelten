---
kind: spec
id: explorations-and-reflection
title: Cross-Harness Explorations, Session Search, Beats, and Knowledge Promotion
domain: orchestration
tier: 1
status: active
version: 6
---

## Intent

Ingest persisted conversations across Pi (`~/.pi` JSONL v3 trees), Pi Durable (`*.sqlite` stores), Claude Code, and Cursor into queryable **Explorations** inside `@umwelten/sessions`, enabling ripgrep full-content search, deterministic conversation beats, and promotion of distilled knowledge into project files.

## Invariants

- **[non-destructive-source-ingestion]** (*NEVER*): Session adapters (`pi`, `pi-durable`, `claude-code`, `cursor`) **NEVER** mutate or initialize tables inside foreign session files during discovery or projection.

## Acceptance Criteria

- **[pi-and-durable-exploration-projection]**: `PiSessionAdapter` and `PiDurableSessionAdapter` discover root sessions and branched/forked conversations from JSONL v3 trees and `pi-durable` SQLite files, projecting each conversation into an `Exploration` with message and tool metrics.
- **[ripgrep-session-search]**: `searchSessions(query)` scans configured session roots via `rg`, filters noise files, and returns message-level `SessionHit`s with bounded context snippets.
- **[reflection-promotion-routing]**: `classifyReflectionAnswer` and `PromotionRouter.promote` write declarative truths to `FACTS.md`, imperative guidance inside `<!-- umwelten:reflections:start/end -->` markers in `AGENTS.md`, and dated outputs to `.umwelten/reflections/` or `.umwelten/artifacts/`.

## Implementation Notes

- **Read-only `pi-durable` access**: pi-durable 1.6's `SqliteStorage.open` always runs migrations (it writes even on a current store), so `PiDurableSessionAdapter` opens `agent.sqlite` (and historical `*.sqlite`) read-only itself: `file:…?immutable=1` when no `-wal` exists (no `-wal`/`-shm` files created), a plain read-only connection when a writer may be live. It reads `durable_schema.version`, skips any version other than `CURRENT_SQLITE_SCHEMA_VERSION` with a warning, and lets `SqliteStorage.open` run with only the no-op `INSERT OR IGNORE INTO durable_schema` filtered out; re-check that filter on a pi-durable upgrade (D-31).

## Verification

1. **Sessions & Pi Extension Suite**: Run `pnpm exec vitest run packages/sessions/ packages/pi/src/extension.test.ts` and `pnpm exec tsx examples/12-durable-store-as-explorations/run.ts --smoke` (root and fork as two Explorations from a read-only store).

## Open Callouts

- **[ripgrep-session-search]** covers Claude Code only: `searchSessions` scans `*.jsonl` under `~/.claude/projects`, so `@umwelten/pi`'s `umwelten_session_search` (whose description promises pi, pi-durable and Cursor) cannot find pi-durable SQLite conversations or pi JSONL sessions (Lab 12 used to show this; search and promotion now wait for their own labs).
