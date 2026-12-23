# Design

## Context

See proposal.md — Why. The constraints that shape the approach:

- Browser collect is the sole data path for relationship data (spec `data-collection`,
  ADR 0017); tracking must follow the same philosophy — visible window, human-paced,
  read-only, bounded polls, complete-capture validation.
- The agent already has the list-scan machinery: `collectListModal` (trusted click on the
  header count → dialog read-back → human-paced scroll → row accumulation across retries)
  and the collect job pattern (tracked background job: `collect` / `collectStatus` /
  `collectResult` over stdio JSON-RPC).
- Movement derivation already exists in the domain: `diffSnapshots` (profile-id keyed
  gained/lost maps) + `canonicalizeEntryIds` (cross-source identity reconciliation),
  composed on demand by `GetFollowerMovementUseCase` (ADR 0016).
- `instagram_profiles` is the global identity store (`ig:<pk>` or `un:<username>` ids);
  `relationship_entries` reference it.
- Latest DB migration is v13; the schema evolves via additive migrations.
- Security invariants (AGENTS.md): challenge/restriction hard-stops, never auto-retry a
  restricted request, no assumed success, loopback-only API, 0700/0600 data files.

## Goals / Non-Goals

**Goals:**

- Track third-party targets end to end: add → scan → snapshot → statistics, with honest
  failure reporting when Instagram refuses the lists.
- Capture scanned members' avatars at scan time into the existing avatar cache (D9).
- Reuse the existing scan/diff machinery rather than forking it.
- Keep tracked data strictly separate from own-account data (views, movement, operations).

**Non-Goals:**

- No account-changing actions from tracked data (no worklist bridge — spec requirement).
- No scheduled/automatic scans — every scan is an explicit user action.
- No changes to own-account collect, movement, or operations behavior.

## Decisions

### D1 — New tables, not a reuse of `relationship_snapshots`

Four new tables (`tracked_targets`, `tracked_snapshots`, `tracked_snapshot_entries`,
`tracked_scan_attempts`, migration v14) instead of widening `relationship_snapshots` with
a nullable `account_id` + `target_id`.

*Why:* account isolation and cascade-on-delete are per-table semantics today; every
existing own-account query would need a new "not a tracked snapshot" filter, and the
`relationship_entries.kind` CHECK would need a table rebuild to add tracked kinds. The
follower-movement spec's invariant ("blocked entries never fold into movement") shows the
project's pattern: orthogonal data gets orthogonal tables.

*Alternative considered:* one table with a `scope` column — rejected: it leaks tracking
into every own-account read path and complicates the isolation guarantee.

### D2 — Reuse `diffSnapshots` + `canonicalizeEntryIds` for target movement

The tracked movement use case builds per-kind `Map<profileId, username>` from the two
most recent tracked snapshots and calls the existing domain functions. No new diff logic.

*Why:* the domain functions are pure and already profile-id keyed (renames are not
movement) and identity-reconciling. Counts-only snapshots simply produce empty member
maps; the use case reports count deltas from the snapshot rows instead.

### D3 — New agent method `scanProfile`, same job pattern as `collect`

A new JSON-RPC method `scanProfile` (plus `scanProfileStatus` / `scanProfileResult`, or a
single status shape carrying the outcome) runs as a tracked background job in the agent,
mirroring `collect`: start → poll → ingest exactly once. It navigates to
`instagram.com/<username>` and reuses `collectListModal` for each list.

New detections the method owns (all bounded polls, per the browser-agent spec):

- **Private wall** — the profile renders "This account is private" with no list modals:
  read header counts, mark both lists `not_scannable`, reason `private_account`.
- **Rate-limit / "try again later" interstitial** — hard-stop, reason `rate_limited`.
- **Challenge/checkpoint** — hard-stop, reason `challenge` (never auto-retry).
- **Not found** — the 404/"Sorry, this page isn't available" page: reason `not_found`.

The live-DOM facts for these detections are unknown today (the agent only ever scans the
user's own profile) — the apply phase must run the `live-probe` skill against a real
private profile and a rate-limited state before finalizing selectors, and record findings
in the agent file header.

*Alternative considered:* extending `collect` with a `targetUsername` arg — rejected:
collect's job is keyed by `accountId` and ingests into own-account snapshots; overloading
it risks cross-contaminating the own-account data path.

### D4 — Snapshot persistence rules (the honest-capture contract)

- Both lists scanned to their header totals → full snapshot (counts + entries).
- Lists walled (private) or blocked after the header counts were read → **counts-only**
  snapshot with per-list status `not_scannable`. The header counts are a complete read,
  so this is not a truncated capture.
- A list that ends short after retries → that list is not persisted; if neither list is
  complete, no snapshot at all (same philosophy as `data-collection`: never persist a
  truncated capture).
- Every attempt lands in `tracked_scan_attempts` regardless of outcome, with a
  non-sensitive reason enum. Reasons never carry signed URLs or page content.

### D5 — Scan supervisor use case mirrors `CollectFromBrowserUseCase`

`ScanTargetUseCase`: start the agent job, poll until terminal, then ingest exactly once
(store snapshot + entries + attempt). If the client disconnects mid-run the job keeps
going in the agent and the next status call finalizes it — same durability property as
collect. Batch scans (multiple targets) run sequentially with human pacing between
targets; a hard-stop on one target does not silently continue past a restriction.

### D6 — Tracked entries upsert into `instagram_profiles`

Scan rows carry profile id + username as captured; the ingest upserts them into the
global identity store (same as collect does), so movement enrichment (display name,
latest username) works identically. `tracked_snapshot_entries` reference
`instagram_profiles` like `relationship_entries` do.

### D7 — API + dashboard shape

New Elysia module `tracking` (`/api/tracking/targets`, `/api/tracking/targets/:id/scan`,
`/api/tracking/targets/:id/movement`, `/api/tracking/targets/:id/trend`,
`/api/tracking/targets/:id/attempts`) with TypeBox codecs → Eden types. New dashboard
screen `Tracking.tsx` (list + detail) following the `Movement.tsx` patterns: inline SVG
trend, movement card, i18n EN/ES, browser-gate prompt before scan.

### D8 — Phasing

M1: targets + scan + snapshots + attempt log + detail page (counts, scan history).
M2: movement diff + trend chart + gained/lost lists. Both ship in this change; tasks are
ordered so M1 is independently testable.

### D9 — Avatars: reuse the collect avatar cache, not a new store

The scan passes `avatarsDir` through the `scanProfile` job and reuses the existing
capture path: `collectListModal` already reads each row's avatar `<img>` src (CDN-host
allowlist) and `cacheAvatars` (`packages/infrastructure/src/filesystem/avatar-cache.ts`)
downloads it server-side into the username-keyed WebP cache (144px resize, q80, deduped
across re-captures, 0700 dir / 0600 files, size/timeout/decompression guards). Tracked
entries upsert `instagram_profiles.profile_pic_url` with the local serve reference
(`/api/avatars/<username>.webp`) exactly as collect does; the gained/lost lists render
the avatars through the existing `/api/avatars/` endpoint.

*Why:* the cache is already username-keyed and deduped, so a tracked member who is also
one of the user's followers shares one file — no second store, no second security review
surface (the signed fbcdn URL stays internal to the agent, per the avatar-cache header).
A failed avatar is reported absent, never fatal (same contract as collect).

*Alternative considered:* a separate tracked-avatar directory — rejected: it would
duplicate the same person's picture under two keys and fork the security guards.

### D10 — Refresh `is_private` on every scan

The scan ingest updates the target's `is_private` flag to the privacy state observed at
scan time (a target can flip private/public). The flag drives the scan path: a private
target takes the counts-only route, a public one attempts full list scans.

*Why:* without the refresh the target list shows a stale privacy badge and a
newly-public target would keep being treated as counts-only. It is a target-row update
during ingest — no new table, no agent work beyond the detection the scan already does.

## Risks / Trade-offs

- [Third-party list scans are more likely to trip rate limits than own-profile scans] →
  human pacing reused from collect; hard-stop + attempt log instead of retry; batch scans
  sequential with pauses; feasibility note updated with live-verified findings.
- [Private-wall / rate-limit DOM is unverified] → `live-probe` during apply before
  selectors are finalized; detections are bounded polls with honest fallback reasons
  (an unrecognized wall reports `incomplete`, never a fabricated success).
- [Username-only targets have no `ig:<pk>` until a scan reveals one] → entries use
  `un:<username>` ids; `canonicalizeEntryIds` reconciles when a stable id appears — the
  accepted rename-duplication fallback already documented in the domain.
- [Large target lists are slow] → same 15-minute job timeout and retry accumulation as
  collect; counts-only degradation keeps the feature useful even when lists stall.
- [Tracked data could leak into own-account views] → separate tables (D1) make the
  separation structural, not a filter convention.

## Migration Plan

Migration v14 is purely additive (four new tables + indexes); no existing table changes,
no data backfill. Rollback = the app ignores the tables (they are unreachable without the
new code); dropping them is a manual cleanup if ever needed.


