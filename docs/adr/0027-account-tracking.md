# ADR 0027: Third-party account tracking — orthogonal tables, a dedicated `scanProfile` job, and an honest capture contract

- **Status:** accepted (2026-12-23) — implemented per the `add-account-tracking` change
  (spec `account-tracking`); the live-DOM detections were probe-verified the same day
  (feasibility §5.10, the agent file-header census).
- **Date:** 2026-12-23

## Context

The product tracks **third-party Instagram accounts** — a competitor, a public figure, anyone
the user chooses — end to end: add a target, scan it in the visible browser, capture an
immutable snapshot of its follower/following counts (and, when Instagram allows, the member
lists), and report movement and a count trend over time.

The constraints that shape the approach:

- **Browser collect is the sole data path** for relationship data (spec `data-collection`,
  [ADR 0017](0017-browser-collection-sole-data-path.md)). Tracking follows the same
  philosophy: a visible window, human pacing, read-only, bounded polls, complete-capture
  validation. No official-export path, no hidden automation.
- The agent already owns the list-scan machinery — `collectListModal` (trusted click on a
  header count → dialog read-back → human-paced scroll → row accumulation across retries) —
  and the tracked-background-job pattern (`collect` / `collectStatus` / `collectResult` over
  stdio JSON-RPC).
- Movement derivation already exists in the domain: `diffSnapshots` (profile-id-keyed
  gained/lost maps) + `canonicalizeEntryIds` (cross-source identity reconciliation), composed
  on demand by `GetFollowerMovementUseCase` ([ADR 0016](0016-follower-movement-on-demand.md)).
- `instagram_profiles` is the **global** identity store (`ig:<pk>` or `un:<username>` ids);
  `relationship_entries` reference it.
- **Security invariants** (AGENTS.md): a challenge/restriction hard-stops the run and is never
  auto-retried; no assumed success; loopback-only API; 0700/0600 data files; signed fbcdn URLs
  never reach the DB, logs, or dashboard.

The question this ADR settles is **how tracked data is stored, how a target is scanned, and
what the app is allowed to claim when Instagram refuses the lists**.

## Decision

### 1. Four new tables, not a widening of `relationship_snapshots`

Tracking gets its own tables — `tracked_targets`, `tracked_snapshots`,
`tracked_snapshot_entries`, `tracked_scan_attempts` (migration v14, purely additive) — instead
of widening `relationship_snapshots` with a nullable `account_id` + `target_id`.

*Why:* account isolation and cascade-on-delete are per-table semantics today. A shared table
would force every existing own-account query to add a "not a tracked snapshot" filter, and the
`relationship_entries.kind` CHECK would need a table rebuild to add tracked kinds. The
follower-movement invariant ("blocked entries never fold into movement") shows the project's
pattern: **orthogonal data gets orthogonal tables**. The separation is structural, not a filter
convention — tracked data cannot leak into own-account views, movement, or operations.

*Alternative considered:* one table with a `scope` column — rejected: it leaks tracking into
every own-account read path and weakens the isolation guarantee.

### 2. A dedicated `scanProfile` agent job, not an overloaded `collect`

A new JSON-RPC method `scanProfile` (with `scanProfileStatus` / `scanProfileResult`) runs as a
tracked background job in the agent, mirroring `collect`: start → poll → ingest exactly once.
It navigates to `instagram.com/<username>` and reuses `collectListModal` for each list. It owns
four bounded-poll detections the own-profile collect never encounters:

- **Private wall** — "This account is private" with no list modals: read the header counts,
  mark both lists `not_scannable`, reason `private_account`.
- **Rate-limit / "try again later" interstitial** — hard-stop, reason `rate_limited`.
- **Challenge / checkpoint** — hard-stop, reason `challenge` (never auto-retried).
- **Not found** — the 404 page: reason `not_found`.

*Why not extend `collect`:* collect's job is keyed by `accountId` and ingests into own-account
snapshots; overloading it risks cross-contaminating the own-account data path. A separate job
keeps the two data paths structurally distinct.

### 3. The honest capture contract (what may be persisted, what may be claimed)

A scan's outcome maps to persistence as follows — **never persist a truncated capture, never
fabricate a success**:

- Both lists scanned to their header totals → a **full** snapshot (counts + entries).
- Lists walled (private) or blocked **after** the header counts were read → a **counts-only**
  snapshot with per-list status `not_scannable`. The header counts are a complete read, so this
  is not a truncated capture — the counts are real, the member lists are simply unavailable.
- A list that ends **short** after retries → that list is not persisted; if neither list is
  complete, **no snapshot at all** (the same philosophy as `data-collection`).
- **Every** attempt lands in `tracked_scan_attempts` regardless of outcome, with a
  non-sensitive reason enum (`private_account` / `rate_limited` / `challenge` / `not_found` /
  `incomplete`). Reasons never carry signed URLs or page content.

The scan path is driven by the **observed wall** (text present / modal opens), never the stored
`is_private` flag; the flag is an informational observation refreshed per scan (decision 6).

### 4. Movement reuses the domain diff, derived on demand

The tracked movement view reuses `diffSnapshots` + `canonicalizeEntryIds` (per-kind,
profile-id keyed — a rename is not movement) over the target's two most recent snapshots,
derived on demand and never persisted (the same contract as own-account movement,
[ADR 0016](0016-follower-movement-on-demand.md)). Counts-only snapshots produce empty member
maps; the use case reports the **count deltas** from the snapshot rows plus a per-kind
`scannable: false` marker — a counts-only pair is **never presented as "no movement"**. The
count trend is one point per snapshot, oldest → newest (counts-only snapshots participate —
their counts are a complete read).

### 5. Tracked entries upsert into the global identity store; avatars reuse the collect cache

Scan rows carry profile id + username as captured; ingest upserts them into
`instagram_profiles` (as collect does), so movement enrichment works identically. Avatars reuse
the **existing** collect avatar cache: the scan passes `avatarsDir` through the `scanProfile`
job and `collectListModal` → `cacheAvatars` downloads each member's picture server-side at
capture time into the username-keyed WebP cache (144px resize, q80, deduped, 0700 dir / 0600
files). Tracked entries upsert `instagram_profiles.profile_pic_url` with the **local serve
reference** (`/api/avatars/<username>.webp`) — the signed fbcdn URL stays internal to the agent
and never reaches the DB, logs, or dashboard. A failed avatar is reported absent, never fatal.

*Why not a separate tracked-avatar store:* the cache is already username-keyed and deduped, so
a tracked member who is also one of the user's followers shares one file — no second store, no
second security-review surface.

### 6. `is_private` is refreshed on every scan

The scan ingest updates the target's `is_private` flag to the privacy state **observed at scan
time** (a target can flip private/public). The flag drives the scan path: a private target takes
the counts-only route, a public one attempts full list scans. Without the refresh the target
list would show a stale privacy badge and a newly-public target would keep being treated as
counts-only.

## Alternatives considered

1. **Widen `relationship_snapshots` with a scope column** (decision 1's alternative). Rejected:
   it leaks tracking into every own-account read path and complicates the isolation guarantee.
2. **Extend `collect` with a `targetUsername` arg** (decision 2's alternative). Rejected:
   collect is keyed by `accountId` and ingests into own-account snapshots; overloading it risks
   cross-contaminating the own-account data path.
3. **Persist a tracked-diff table** (compute movement at scan time). Rejected: the diff is a
   pure function of two immutable snapshots and the "two most recent" pair shifts with each new
   scan, so a stored diff would go stale on every refresh — the same reasoning as
   [ADR 0016](0016-follower-movement-on-demand.md).
4. **A separate tracked-avatar directory.** Rejected: it would duplicate the same person's
   picture under two keys and fork the avatar-cache security guards.

## Consequences

- **Structural separation.** Tracked data lives in its own tables; own-account views, movement,
  and operations are untouched. No own-account query gains a "not tracked" filter.
- **No new execution path, no new security surface.** The scan is read-only and reuses the
  supervised visible-browser boundary ([ADR 0013](0013-supervised-visible-execution.md)) and the
  avatar cache's guards. A challenge/restriction hard-stops the scan and is logged, never
  auto-retried. There is **no worklist bridge** — tracked data never feeds an account-changing
  operation (spec requirement).
- **Honest degradation.** A walled or rate-limited target still yields a useful counts-only
  snapshot and a logged reason; an unrecognized wall reports `incomplete`, never a fabricated
  success. The feature stays useful even when lists stall.
- **Username-only targets** have no `ig:<pk>` until a scan reveals one; entries use `un:<username>`
  ids and `canonicalizeEntryIds` reconciles when a stable id appears — the accepted
  rename-duplication fallback already documented in the domain.
- **Supersession:** none. This ADR adds a new capability over the existing browser boundary and
  avatar cache; it supersedes no existing decision. The browser-boundary chain
  (0008 → 0013 → 0014 → 0015 → 0023) is untouched — the scan is a read-only addition.

## Amendment (2026-12-24): partial list capture — a short list is kept, not discarded

Decision 3's "never persist a truncated capture" rule predates the live census that found the
platform's followers/following list modal lazy-loads a **hard cap of ~1500–1650 rows per dialog
session** (two live probes, 2026-12-24 — `docs/feasibility/instagram-capabilities.md` §5.10). A
list larger than the cap can never be read completely, so the old rule discarded the ~1500 rows
that *could* be read and failed the whole scan when neither list was complete. A network-level
probe (2026-12-24, `job-tmp/probe-gql3.mjs`) then confirmed the cap is **server-side**: the list
lazy-loads via REST `GET /api/v1/friendships/<id>/following/` (NOT GraphQL), and the server
surfaces only ~1,569 *unique* users of a 2,307-row list (re-delivering duplicates beyond that) —
the DOM already rendered every unique user the server delivered. No fetch strategy (response
interception, direct API call) can exceed it, so partial capture is the optimal available behavior.

The per-list status enum gains a third value, `partial`: a list short of its header total but with
rows is now stored as `partial` (the rows that WERE read + the always-readable header counts), and
the scan logs a `partial` attempt with reason `incomplete` instead of failing. Movement stays
conservative — `partial` is not `scanned`, so member diffs are suppressed and only the count deltas
carry the signal (a diff would miss everyone beyond the cap). The header counts are always a
complete read, so the count trend is unaffected.

**The `scanned` boundary respects the agent's extraction slack (amended 2026-12-24).** A small list
can render a row or two fewer than its header count — the count includes accounts the modal never
renders (deactivated/hidden), and extraction can miss a row to a re-sort race. The agent's
`metTotal` already allows this 2-row slack, so `listStatus` keys `scanned` off that flag rather
than demanding an exact row-count match: a within-slack capture (60 of 62) is `scanned`, not
`partial`. `partial` is reserved for shortfalls BEYOND the slack — the genuine platform hard cap.
(Without this, a 62-follower list that captured 60 was marked `partial`, conflating normal
small-list imprecision with the hard cap.)

**The scan skips the wasted re-scroll retry with a cheap resume-test (amended 2026-12-24).**
Confirming a hard cap used to cost a full blind re-scroll (~6 min on a 2300-row list) before the
no-growth check could fire. Because the census shows a hard cap never resumes on a scroll nudge or
a wait, the scan now runs a bounded scroll-nudge + wait probe (`resumeProbe`) before the re-scroll:
no growth within the budget → the hard cap, so the retry is skipped; growth → a transient pause, so
the retry proceeds. This cuts a capped list's confirmation from ~6 min to seconds. The probe is
gated to the SCAN path only — the own-account COLLECT path keeps the unconditional retry, because a
wrongly-skipped transient stall there is a hard **error**, while a scan's worst case is an honest
`partial` capture. The captured rows and the honest `incomplete` reason are unchanged.

This does not fabricate success: a `partial` list is never presented as complete, and the attempt
log still carries the honest `incomplete` reason.

## Amendment (2026-12-25): `is_private` is the account's ACTUAL privacy (GraphQL signal)

Decision 6 refreshes `is_private` to the privacy state "observed at scan time", but the original
implementation read that state from the **wall text**. That misreports a **followed-private**
target: a private account the session follows has **no wall** (its lists are visible because the
viewer follows it), so wall detection reads "no wall" and reports the account **public**. A live
probe (2026-12-25, `job-tmp/probe-privacy.mjs`) found the true signal: the profile's user-data
GraphQL query (`/api/graphql`, response `data.user`) carries the target's **actual** `is_private`
flag — `true` for the followed-private target, `false` for the public control — independent of
the follow state.

The scan now reads that flag during navigation (`captureProfilePrivacy`): the no-wall branch sets
`is_private` from the signal (bounded wait; a missing signal falls back honestly to the wall-based
reading — never fabricated). The response is matched **by URL** (its content-type is
`text/javascript`), and only the response whose **top-level `data.user.username`** equals the
target (the page fires many other GraphQL queries that mention the username). **The scan path is
unchanged** — still driven by the observed wall, so a followed-private target still gets its lists
captured; only the flag/badge semantics change. The wall remains the sole driver of the scan path
(decision 3's note); the flag is now the account's actual privacy.
