# Proposal

## Why

Tracked targets and the user's own account are only refreshed when the user acts. There is no way
to keep them current automatically — "scan these tracked users every day" or "re-fetch my own
followers weekly." The longitudinal data that powers movement and growth analytics is only as fresh
as the last manual action. Scheduled scans keep it current without the user remembering.

This is the riskiest feature in the roadmap: it is the only one that puts the scheduler **and**
browser automation in the same path. It goes last, extending the watchtower change's proven
Bun.cron foundation, and it introduces a per-account job guard that does not exist today.

## What Changes

- Add a new capability `scheduled-scans`: scheduled browser work — scanning configured tracked
  targets and re-fetching the user's own relationship data — on an in-process Bun.cron schedule.
- Add a **per-account job guard**: before scheduling a browser job, check whether a browser job is
  already running for that account; if so, **skip or defer** — never queue browser work, never run
  two jobs concurrently on one account. (Today there is no queue and no guard — the broker and
  agent dispatch commands concurrently.)
- Scheduled scans are **read-only** against Instagram (no account-changing behavior). A
  challenge/restriction hard-stops the run; no auto-retry (existing invariant).
- The user configures which tracked targets are scanned and how often, and whether/how often the
  own account is re-fetched.

**Account-changing behavior:** none — scheduled scans are read-only. They reuse the existing
scan machinery (tracking scan / relationship collection), which is read-only against Instagram. No
new execution path is added.

## Capabilities

### New Capabilities

- `scheduled-scans`: scheduled browser work — scanning configured tracked targets and re-fetching
  the own account on an in-process cron schedule, with a per-account job guard (skip/defer, never
  queue). A durable behavior: automatic freshness for tracked targets and the own account.

### Modified Capabilities

(none — the scheduled scans trigger the existing tracking-scan and relationship-collection
behaviors; their requirements do not change. The scheduling + guard live in the new capability.)

## Impact

- New capability spec `openspec/specs/scheduled-scans/spec.md` (created on archive).
- `apps/api/src/server.ts` — Bun.cron registration (in-process, read-only handler; reuses the
  watchtower change's scheduler foundation + shared ADR).
- `packages/application/src/use-cases/` — scheduled-scan use case + per-account job guard.
- `packages/infrastructure/src/browser/` — job-guard check against the running browser job state.
- `apps/dashboard/` — schedule configuration UI (which targets, how often).
- Shared ADR `docs/adr/00XX-bun-cron-scheduling.md` (created with the watchtower change).
- Permission scope: `action.scans` (existing — scans are already gated by it).