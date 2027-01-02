# account-tracking Specification

## Purpose

Tracks third-party Instagram accounts (targets the user does not own) by scanning their
followers and following lists in the user's visible browser session, storing immutable
per-target snapshots, and deriving movement, trend, and member-list statistics — reporting
honestly when Instagram refuses to show a target's lists.

## Requirements

### Requirement: Adding a tracked target

The application SHALL let the user add a tracked target either by selecting a person from
the account's own collected followers or following lists, or by entering any username.
A target SHALL record the username as entered, the owning account, and how it was added
(`own_follower`, `own_following`, or `manual`). Adding the same username twice for the
same account SHALL NOT create a duplicate target.

#### Scenario: Add from own followers

- **WHEN** the user picks a person from the account's collected followers list
- **THEN** a target is created for that username, owned by that account, marked as added
  from `own_follower`

#### Scenario: Add by username

- **WHEN** the user enters an arbitrary username
- **THEN** a target is created for it, owned by the selected account, marked as `manual`

#### Scenario: Duplicate add

- **WHEN** the user adds a username that is already a target of the same account
- **THEN** no second target is created and the existing one is reported

### Requirement: Target privacy state refreshed on scan

A target's privacy state SHALL be refreshed on every scan to the account's ACTUAL privacy —
the profile's user-data GraphQL flag when the signal arrives, else the observed wall reading
(a target can flip between private and public). The scan path stays driven by the OBSERVED
wall, never the stored state: a followed-private target's lists are visible, yet its privacy
state is still `private`.

#### Scenario: Target becomes private

- **WHEN** a scan observes the target is now private
- **THEN** the target's privacy state is updated and the scan stores a counts-only
  snapshot

#### Scenario: Target becomes public

- **WHEN** a scan observes a previously private target is now public
- **THEN** the privacy state is updated and the scan attempts the full lists

#### Scenario: A followed-private target reports its actual privacy

- **WHEN** a scan reaches a private target the session follows (no wall — its lists are
  visible)
- **THEN** the scan captures the full lists AND the privacy state is `private` (the
  profile's user-data GraphQL flag, not the absent wall)

### Requirement: Target ownership and isolation

Each target SHALL belong to exactly one of the user's own accounts — the account whose
browser session scans it. Targets, their snapshots, and their scan attempts SHALL be
visible only within that account, and deleting the account SHALL cascade-delete them.

#### Scenario: Account isolation

- **WHEN** queries run for one account
- **THEN** another account's targets, snapshots, and scan attempts are not visible

#### Scenario: Account deletion cascades

- **WHEN** an account is deleted
- **THEN** its targets, snapshots, entries, and scan attempts are removed with it

### Requirement: Scan runs in the visible browser, read-only

A target scan SHALL run only on explicit user action, in the user's visible browser
session, read-only and human-paced: it navigates to the target's profile, reads the
header counts, and opens the followers/following lists the same way a person would. A
scan SHALL NEVER mutate anything on Instagram, enter credentials, disguise automation,
or bypass a restriction. The dashboard SHALL prompt through the browser gate before
starting a scan.

#### Scenario: Scan run

- **WHEN** the user starts a scan for a target
- **THEN** the scan opens the target's profile in the visible window and reads its lists
  without mutating anything

#### Scenario: No browser session

- **WHEN** the user starts a scan without an open browser session for the owning account
- **THEN** the browser gate prompts before the scan, and the scan never starts silently

### Requirement: Direct API fast path for tracked-target list scans

When a scan has the target's user id, the scan SHALL read that list through a direct REST API
fast path — paginating the friendships endpoint from the visible browser session, read-only and
human-paced, re-opening to accumulate the union — instead of the list modal. A converged run
(re-opens add no new members) SHALL be accepted for ALL list sizes, regardless of whether it met
the header total. Below the cap, a non-converged run SHALL be validated against the header total.
A restriction hard-stops the run — never falling back past it.

#### Scenario: Small list captured via the fast path

- **WHEN** a scan has the target's user id and a list's header total is below the cap
- **THEN** the list is read through the direct API fast path (re-open accumulation, no modal
  open) and validated against the header total

#### Scenario: A converged run is accepted for any list size

- **WHEN** the fast path's re-opens add no new members (the server has surfaced every member it
  will), regardless of the list's header total
- **THEN** the capture is accepted without opening the modal — the server's limit has been reached

#### Scenario: A cap-bound large list is captured via the fast path

- **WHEN** a scan has the target's user id and a list's header total is at or above the cap, and
  the fast path's re-opens add no new members (the cap)
- **THEN** the capture is accepted and stored as a partial list without opening the modal — the
  modal would hit the same cap

#### Scenario: Direct API rejection falls back to the modal

- **WHEN** the direct API rejects the call with a plain non-200 (not a challenge)
- **THEN** the scan falls back to the modal path and captures the list the usual way

#### Scenario: An under-capturing non-converged fast path falls back to the modal

- **WHEN** the direct API returns 200 but a set short of the header total BELOW the cap, AND the
  run did NOT converge (it ended via max_reopens or max_list_ms, not no_convergence)
- **THEN** the scan falls back to the modal path and captures the full list — the short capture
  is never stored

#### Scenario: A challenge never falls back

- **WHEN** the direct API path encounters a challenge or restriction
- **THEN** the run hard-stops (the modal path is NOT attempted) — the user resolves it in the
  visible window and re-scans explicitly

### Requirement: Full-list snapshot when scannable

When a target's lists are scannable, a completed scan SHALL store an immutable snapshot
with a capture timestamp, the header counts, and the full follower and following member
lists (profile id + username as captured). Each list SHALL be validated against the
header total the profile shows; a list is `scanned` when the agent reports it captured
within its extraction slack (a small list can render a row or two fewer than its header
count — the count includes accounts the modal never renders).

#### Scenario: Successful full scan

- **WHEN** a scan of a public target completes with both lists captured within their
  extraction slack
- **THEN** an immutable snapshot is stored with both member lists and the counts

#### Scenario: A list short beyond the slack is partial, never complete

- **WHEN** a list scan is still short of the header total beyond the agent's extraction
  slack after retries
- **THEN** the list is marked `partial` and the rows that WERE read are stored (see the
  partial-list snapshot requirement) — never presented as a complete list

### Requirement: Avatars captured at scan time

A scan that reads list rows SHALL capture each member's profile picture: the avatar URL
is read from the row and the picture downloaded server-side at capture time — before the
signed URL expires — into the local avatar cache (the same username-keyed, deduped store
collect uses). A member whose avatar fails to download SHALL NOT fail the scan.

#### Scenario: Scan captures avatars

- **WHEN** a scan reads the followers or following rows
- **THEN** each member's profile picture is downloaded into the local avatar cache at
  capture time, before the signed URLs expire

#### Scenario: One bad avatar does not fail the scan

- **WHEN** one member's avatar download fails
- **THEN** the scan still completes and stores the rest, reporting the avatar as absent

### Requirement: Default placeholder avatars are not captured at scan

A scan that reads list rows SHALL NOT capture Instagram's default placeholder avatar — it is not a
profile picture. A tracked member whose only avatar is the default SHALL have no cached picture in
the shared username-keyed avatar cache, and is reported as absent (the same "avatar absent"
outcome as a failed download). Detection is by image content, as in collect.

#### Scenario: Default placeholder not captured at scan

- **WHEN** a scan reads a row whose avatar is Instagram's default placeholder
- **THEN** no avatar file is written for that member and the member is reported with the avatar
  absent

#### Scenario: Real picture still captured at scan

- **WHEN** a scan reads a row whose avatar is a real profile picture
- **THEN** the picture is downloaded into the local avatar cache as before

### Requirement: Tracked avatars stored locally

The database SHALL store a local serve reference for captured tracked-member avatars,
never the signed source URL, and the avatar cache SHALL keep restrictive permissions
(0700 directory, 0600 files).

#### Scenario: Database stores a local reference

- **WHEN** avatars are captured for a scanned member
- **THEN** the database stores a local serve reference, never the signed fbcdn URL

#### Scenario: Cache files are restrictive

- **WHEN** the avatar cache is written for a tracked member
- **THEN** the cache directory is 0700 and each picture file is 0600

### Requirement: Counts-only snapshot when lists are walled

When the target's lists cannot be scanned — the account is private, or Instagram blocks
the list scan after the header counts were read — the scan SHALL still store a
counts-only snapshot (the header counts are visible even on private profiles) with each
list marked `not_scannable`. Counts-only snapshots SHALL participate in count trends and
count deltas, and SHALL NOT be presented as having member lists.

#### Scenario: Private target

- **WHEN** a scan reaches a private account whose lists are walled
- **THEN** a counts-only snapshot is stored, both lists are marked `not_scannable`, and
  the attempt is logged with reason `private_account`

#### Scenario: Blocked after counts read

- **WHEN** Instagram blocks the list scan after the header counts were read
- **THEN** a counts-only snapshot is stored and the attempt is logged with the blocking
  reason

### Requirement: Partial-list snapshot when a list can't be read completely

A target's followers/following list can fall short of its header total for two reasons:
Instagram doesn't always render every account it counts (at any list size), and very large
lists hit the platform's read cap. When a list is short beyond the agent's extraction slack
but has rows, the scan SHALL store those rows as a `partial` list. A `partial` list SHALL
participate in count trends and deltas and SHALL NOT be presented as a complete member list.

#### Scenario: A short list keeps its rows

- **WHEN** a list scan ends short of the header total beyond the extraction slack with rows
  read — Instagram didn't render every counted account, or the list hit the platform's read
  cap
- **THEN** a snapshot is stored with that list marked `partial`, its rows kept, and the
  attempt logged with reason `incomplete`

#### Scenario: A capped list is confirmed without a wasted re-scroll

- **WHEN** a list stalls short of the header total and a bounded scroll-nudge probe shows
  no growth (the hard cap)
- **THEN** the scan skips the expensive re-scroll retry (it cannot grow the union) and
  reports the capped capture — a transient pause that shows growth still retries

#### Scenario: Partial list is not movement-scannable

- **WHEN** the two most recent snapshots include a `partial` list with rows
- **THEN** the movement view does not present a gained/lost member diff for that list — the stored rows stay browsable in the member-list card, and the movement view reports the count deltas + a partial-capture note + the captured-vs-total counts instead

### Requirement: Scan attempt log with honest failure reasons

Every scan attempt — successful, partial, or failed — SHALL be recorded with its start
and finish time, outcome, and a non-sensitive reason when it did not fully succeed
(`private_account`, `rate_limited`, `challenge`, `not_found`, `incomplete`). The
dashboard SHALL show the attempt history, and a failed scan SHALL be reported as
"could not scan its followers and following lists" with the reason — never as success,
and never silently.

#### Scenario: Failed scan reported

- **WHEN** a scan fails because Instagram refused to show the lists
- **THEN** the attempt is logged with the reason and the dashboard reports the scan
  could not be completed, with the reason

#### Scenario: Target not found

- **WHEN** the target's profile does not exist
- **THEN** the attempt is logged with reason `not_found` and no snapshot is stored

### Requirement: Hard-stop on challenge or restriction

A challenge, checkpoint, or rate-limit interstitial during a scan SHALL hard-stop the
run; the app SHALL NOT auto-retry a restricted request. The user resolves it in the
visible window and re-scans explicitly.

#### Scenario: Challenge mid-scan

- **WHEN** Instagram presents a challenge during a scan
- **THEN** the run stops for user review, the attempt is logged with reason `challenge`,
  and no automatic retry occurs

### Requirement: Movement derivation for a target

The movement view for a target SHALL be computed on demand from its two most recent snapshots, per kind — followers and following separately — reporting gained and lost members by name (profile-id keyed, so a rename is not movement). Fewer than two snapshots yields an empty view. Counts-only snapshots SHALL report the count deltas and mark member lists not scannable. A `partial` list yields NO member diff — the count deltas, a partial-capture note, and the captured-vs-total counts are shown.

#### Scenario: Named movement

- **WHEN** a target has two full-list snapshots
- **THEN** the movement view lists the gained and lost follower and following usernames

#### Scenario: Rename is not movement

- **WHEN** a known member changes username between snapshots
- **THEN** they are not reported as lost-then-gained (identity is keyed by profile id)

#### Scenario: Counts-only movement

- **WHEN** the two most recent snapshots are counts-only
- **THEN** the view reports the follower/following count deltas and marks member lists as not scannable

#### Scenario: Partial list yields coverage only, no member diff

- **WHEN** the two most recent snapshots both have rows for a kind but at least one list is `partial`
- **THEN** the view reports the count deltas and an honest partial-capture note with the captured-vs-total counts — and NO gained/lost member lists (two partial captures are arbitrary subsets of the same list, so a member diff would be false movement)
- **AND** the view points the user to the captured members browsable above, never presenting a member diff as a definitive record of follows/unfollows

### Requirement: Count trend for a target

The dashboard SHALL show a time-series chart of the target's follower and following
counts across its snapshots, plotted by capture time, as a lightweight inline SVG (no
charting dependency — ADR 0001). One snapshot yields one point; none yields an empty
chart.

#### Scenario: Trend render

- **WHEN** the dashboard renders a target's trend
- **THEN** points come from the target's snapshots as an inline SVG with hover/tap detail

### Requirement: Browsing captured member lists

The dashboard SHALL let the user browse the member lists a snapshot actually captured —
the followers and following rows stored for ANY of the target's snapshots (not just the
latest). The member list SHALL be paginated and searchable (by the captured username or
the profile's display name), and each member row SHALL show the member's cached avatar
(when present), display name, and a link to their Instagram profile.

#### Scenario: Browse a snapshot's members

- **WHEN** the user opens a target's detail view and picks a snapshot
- **THEN** the captured followers/following rows are shown, paginated and searchable,
  each with the member's cached avatar, display name, and profile link

#### Scenario: A walled list is not scannable

- **WHEN** the selected snapshot's list for a kind is `not_scannable`
- **THEN** the member list reports it as not scannable — never as an empty list

#### Scenario: A partial list keeps its rows

- **WHEN** the selected snapshot's list for a kind is `partial`
- **THEN** the rows that were read are shown, marked partial — never as a complete list

### Requirement: Tracking is read-only analysis

Tracking SHALL NOT prepare or execute any account-changing operation on a target or its
members — there is no worklist bridge from a tracked target. Tracked data SHALL stay
local: usernames and counts in the local database, no signed URLs persisted, and scan
reasons free of sensitive content.

#### Scenario: No bridge to operations

- **WHEN** the user views a target's movement
- **THEN** no unfollow/remove-follower preparation is offered for the target's members

### Requirement: Dashboard tracking module

The dashboard SHALL provide a tracking module: a list of the account's targets with
their latest counts and last-scan status, an add-target flow (picker from own
followers/following plus manual username entry), and a per-target detail view with the
captured member lists (browsable per snapshot), the movement card, count trend,
gained/lost member lists (showing each member's cached avatar when present), and the
scan attempt history. All module text SHALL be localized (English and Spanish).

#### Scenario: Target list

- **WHEN** the user opens the tracking module
- **THEN** each target shows its latest follower/following counts and last-scan status
  (including a failed scan with its reason)

#### Scenario: Target detail

- **WHEN** the user opens a target's detail view
- **THEN** it shows the captured member lists (per snapshot), the movement card, the
  count trend, the gained/lost lists (or the not-scannable state), and the scan history