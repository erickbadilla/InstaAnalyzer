# Proposal

## Why

InstaAnalyzer today only analyzes the user's **own** account. Users also want to watch
accounts they do not own — competitors, friends, brands — and see how their follower and
following lists move over time. Instagram sometimes refuses to show a third-party profile's
lists (private account, rate-limit interstitial, challenge); the app must handle that
honestly: report "could not scan its followers and following lists" instead of pretending
or silently retrying.

## What Changes

- **New capability `account-tracking`**: track third-party Instagram accounts ("targets").
  A target is added either by picking from the user's own collected followers/following or
  by entering any username; each target belongs to one of the user's own accounts (the
  session that scans it).
- **Scan runs** in the user's visible browser session, read-only and human-paced, reusing
  the existing list-scan machinery (bounded polls, complete-capture validation, trusted
  clicks). A new agent method scans an arbitrary profile: it detects the private wall,
  rate-limit/challenge interstitials, and not-found pages, reads the header counts, and
  scans the followers/following lists when they are open.
- **Immutable snapshots per target**: full member lists when scannable; **counts-only**
  when the lists are walled (private account) or the scan was blocked after the header
  counts were read — the numbers are still visible on private profiles.
- **Attempt log**: every scan attempt (success or failure) is recorded with timestamp and
  a non-sensitive reason (`private_account`, `rate_limited`, `challenge`, `not_found`,
  `incomplete`), so the dashboard can show "last scan failed: could not scan its followers
  and following lists — <reason>".
- **Avatars captured at scan time**: each scanned member's profile picture is downloaded
  server-side at capture time (before the signed fbcdn URL expires) into the existing
  avatar cache — the same username-keyed, deduped, 0700/0600 store collect uses. The
  database stores a local serve reference, never the signed URL; the gained/lost lists
  show the avatars.
- **Statistics per target**: movement (gained/lost followers and following between the two
  most recent snapshots, keyed by profile id so renames are not movement), a count trend
  chart, and the full gained/lost member lists. No worklist bridge — the user cannot act
  on someone else's followers.
- **Dashboard module**: target list, add-target flow (picker from own lists + manual
  username entry), per-target detail (movement card, trend, lists, scan history with
  failure reasons), browser-gate prompt before scanning. All text localized (EN/ES).
- **Database migration v14**: four new tables (`tracked_targets`, `tracked_snapshots`,
  `tracked_snapshot_entries`, `tracked_scan_attempts`). Existing tables are untouched.

This change is **read-only** — it never mutates anything on Instagram and performs no
account-changing actions, so the supervised-execution + read-back invariants (ADR 0013)
do not apply; the challenge/restriction hard-stop and no-auto-retry invariants (ADR 0010)
do, and shape the scan's failure handling.

## Capabilities

### New Capabilities

- `account-tracking`: tracking third-party Instagram accounts — target management,
  visible-browser scans with honest failure reporting, immutable per-target snapshots
  (full lists or counts-only), the scan attempt log, and the movement/trend/list
  statistics derived from them.

### Modified Capabilities

(none — the change is purely additive. The new agent scan method is read-only and
human-paced, so it satisfies the existing `browser-agent` requirements without changing
them; `data-collection` and `follower-movement` keep their own-account scope.)

## Impact

- **`packages/infrastructure`**: new agent method in `playwright-agent.mjs` (profile scan:
  private-wall / rate-limit / not-found detection, header-count read, list scans via the
  existing `collectListModal` machinery, avatar capture via the existing `cacheAvatars`
  store); new port method(s) on `BrowserSessionPort` + `playwright-session.ts` +
  `unavailable-session.ts`; new SQLite repositories and migration v14 in
  `database/migrations.ts`.
- **`packages/domain`**: target/snapshot/attempt entities; movement diff reuses the
  existing `diffSnapshots` (profile-id keyed).
- **`packages/application`**: new use cases (target CRUD, scan supervisor, movement/trend
  derivation) + ports; composition in `apps/cli`.
- **`apps/api`**: new `tracking` module (`/api/tracking/*`) with Eden Treaty types.
- **`apps/dashboard`**: new screen + nav entry, i18n strings (EN/ES).
- **Docs**: ADR for the tracking design decisions; `docs/architecture/README.md` data
  model; feasibility note on third-party list scanning (live-verified during apply).
