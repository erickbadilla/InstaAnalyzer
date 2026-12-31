# Design

## Context

See proposal.md — Why. There is no command queue: the broker (`playwright-broker.ts`) is a
concurrent JSON-RPC multiplexer and the agent (`playwright-agent.mjs`) fires each handler
immediately — commands run concurrently. There is no per-account job guard today (the only related
check is `execute-operation.ts` — *"This account's browser session is already executing another
operation"* — which guards supervised operations, not scans). The watchtower change establishes the
Bun.cron in-process scheduler foundation (shared ADR). The existing scan machinery (tracking scan,
relationship collection) is read-only against Instagram.

Constraints that shape the approach:
- A challenge/restriction hard-stops any run; never auto-retry (security invariant).
- Scheduled work must never collide with a user-initiated browser job on the same account.

## Goals / Non-Goals

**Goals:**
- Scheduled scans of configured tracked targets + scheduled re-fetch of the own account.
- A per-account job guard (skip/defer, never queue) so scheduled browser work never collides.
- User configuration of the schedule (which targets, how often).

**Non-Goals:**
- No command queue — the guard skips/defers; it never stacks browser work.
- No account-changing behavior (scheduled scans are read-only).
- No new scheduler mechanism (reuses the watchtower change's Bun.cron foundation + shared ADR).
- No OS-level cron registration.

## Decisions

**D1 — Bun.cron in-process scheduling, reusing the watchtower foundation.**
The same in-process `Bun.cron` registration in `apps/api/src/server.ts` (read-only handler), per
the shared ADR. OS-level registration remains rejected (system modification). *Alternative:* a
separate scheduler — rejected (duplicates the watchtower foundation).

**D2 — Per-account job guard: skip/defer, never queue.**
Before scheduling a browser job, check whether a browser job is already running for that account;
if so, skip or defer. **Never queue browser work** — a queue that stacks browser jobs invites
exactly the collision-and-retry patterns the security invariants forbid (hard-stop on challenges,
no auto-retry). The guard reuses the existing per-account job-state tracking (extended to cover
scan jobs, not just operations). *Alternative:* a real job queue — rejected (stacking browser jobs
is the risk this change exists to avoid).

**D3 — Scheduled scans reuse the existing scan machinery.**
Tracking scan (tracked targets) and relationship collection (own account) are already read-only and
fire-and-poll. The scheduler triggers them; it does not reimplement them. *Alternative:* a new scan
path — rejected (duplicates tested machinery).

**D4 — Schedule configuration is stored (additive schema).**
The user configures which tracked targets are scanned and how often, and whether/how often the own
account is re-fetched. Stored as an additive schema (a schedule-config column on tracked targets, or
a small schedule-config table — implementation detail). *Alternative:* a fixed global schedule —
rejected (the user asked to scan *certain* tracked users).

**D5 — Hard-stop on challenges; no auto-retry.**
A scheduled run that hits a challenge/restriction hard-stops (existing invariant). The scheduler
does not auto-retry a restricted or failed run — the user resolves it and resumes.

## Risks / Trade-offs

- **Scheduler + browser automation in the same path (riskiest feature).** → Goes last; extends the
  watchtower change's proven scheduler; the job guard (D2) prevents collisions.
- **Guard must see all browser jobs (operations + scans + collects).** → Reuses the existing
  per-account job-state tracking, extended to scan jobs.
- **Schedule configuration is new state.** → Additive schema; rollback removes it.
- **`Bun.cron` in the `--bytecode` compiled executable.** → Smoke assertion (shared with the
  watchtower change).
- **A scheduled scan could still hit a challenge.** → Hard-stop (D5); the user resolves and resumes.

## Migration Plan

Additive — a new capability, a cron registration, a job guard, and schedule configuration (new
schema). No data migration. Rollback = remove the cron registration, the guard, and the schedule
configuration.