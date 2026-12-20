# close-friends

## Purpose

Close Friends is an audience *level* and the product's third per-person privacy *list* (after
the story hidden list and its inclusion complement). It lives in the same privacy-lists
infrastructure. Applying a list is a supervised, resumable whole-list reconciliation of
Instagram's single global Close Friends list.

## Requirements

### Requirement: Platform semantics

Instagram keeps **one global Close Friends list per account** (a whitelist, managed at
`accounts/close_friends/`). Membership defines an audience level; the application SHALL
NEVER switch any piece of content's audience (per-content audience stays the user's manual
act). The Close Friends list is orthogonal to the story hidden list — applying one never
touches the other. The platform cap is **5,000** members.

#### Scenario: Orthogonality

- **WHEN** a Close Friends list is applied
- **THEN** story privacy is untouched, and vice versa

### Requirement: Multiple local lists, apply replaces

The local model SHALL support multiple named `close_friends` lists per account (saved
definitions). Applying a list REPLACES the platform's Close Friends list with exactly that
list's members; the UI SHALL say this plainly wherever an apply is offered. Deleting a local
list SHALL NEVER touch the platform list.

#### Scenario: Apply replaces

- **WHEN** "Work" is applied after "Family"
- **THEN** the platform list becomes exactly Work's members (Family's members are removed)

### Requirement: Membership pool is the following set

The picker's pool SHALL be the people the account **follows** (its latest snapshot's following
set, pinned to the Following view — user decision 2026-11-22). The editor SHALL badge pool
members who do not follow back ("doesn't follow you back"), so one-way follows are selectable
with the consequence in sight. One-way followers (follow the account, not followed back)
SHALL NOT be in the pool — the web page cannot render or commit them.

#### Scenario: One-way follower excluded

- **WHEN** a one-way follower is considered for the pool
- **THEN** they are excluded rather than shown as a guaranteed-fail pick

### Requirement: Platform page reality

The `accounts/close_friends/` page SHALL be treated as a live-verified checklist of the people
the account follows (one row per person, toggle checkbox; checked = is a Close Friend). It
renders **at most 200 rows** (a hard cap); targets beyond the rendered rows SHALL be reached
through the panel's **global** search box (an exact-match-only click rule applies). No
Done/Save bar or cap counter renders.

#### Scenario: Target beyond 200 rows

- **WHEN** a list member is not among the rendered 200 rows
- **THEN** the run reaches them via the panel's global search with an exact-match click

### Requirement: 5,000 cap enforced, never truncated

A `close_friends` list SHALL hold at most 5,000 members. Create/replace-members requests
beyond the cap SHALL be rejected with a clear message naming both numbers — never silently
truncated. The platform cap is surfaced everywhere membership is made.

#### Scenario: Over-cap refused

- **WHEN** a selection exceeds 5,000 members
- **THEN** it is refused with a message, not truncated

### Requirement: Editing on the Privacy screen

Close Friends lists SHALL be managed on the existing Privacy screen (no new screen): a picker
pinned to the following set (pool switch hidden), select-all (resolves the entire following
set honoring the active search filter, server-side, subject to the cap), remove-all, bulk seed
sources ("all people you follow", "another list", and "current Close Friends (latest
snapshot)"), and save. All new UI strings SHALL be localized (English and Spanish).

#### Scenario: Select all honors filter

- **WHEN** select-all is clicked with an active search filter
- **THEN** the filtered following set is added to the selection, subject to the 5,000 cap

### Requirement: Apply reconciliation semantics

Applying SHALL be a supervised browser run (`APPLY_CLOSE_FRIENDS_SELECTION`; ADR 0013/0015):
target state is a pure function of membership (in list → keep; not in list → remove), and
every member ends up a Close Friend (absent members are added via the add flow, each read
back). It SHALL be idempotent and resumable (a resumed run carries the COMPLETE member list);
every change is read back and an unresolvable member is `not_found`, never assumed successful.

#### Scenario: Empty list apply

- **WHEN** an empty Close Friends list is applied
- **THEN** the reconciliation removes everyone (zero-member whitelist is accepted; consent
  states no one will be a Close Friend)

### Requirement: Apply bounds, pacing, and stop rules

The apply run SHALL pace at 150–500 ms randomized per change, be bounded per run at 500 state
changes and 5,000 members (a bound-stopped run reports `done` with a resume hint), and follow
the supervised stop rules: a challenge hard-stops, a login redirect stops, a closed window
errors, and "Stop run" cancels after the current change. One visible run per account with
explicit per-run consent; consent wording is generated from the capability descriptor.

#### Scenario: No browser session

- **WHEN** no browser session is available
- **THEN** the capability degrades to `user_guided` (shows the list, target page, and a manual
  guide; no action is taken)

#### Scenario: Changes are paced at a randomized delay

- **WHEN** the apply run flips a Close Friends row
- **THEN** the next change waits a randomized 150–500 ms delay (never a fixed interval), and
  the flip's state is read back before the next change is made

### Requirement: What this feature does not do

It SHALL NOT switch any content's audience to Close Friends, touch the story hidden list or
story audience, add non-followers, or claim the list is "kept in sync" (applying is a one-time
reconciliation). Drift is not tracked; a re-apply re-reconciles idempotently.

#### Scenario: No sync claim

- **WHEN** an apply completes
- **THEN** the app states it is a one-time reconciliation, not ongoing sync