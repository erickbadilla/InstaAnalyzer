# story-tray-scan Specification

## Purpose

Discovering which profiles have active stories right now by reading the home feed's stories tray —
a receipt-free, read-only scan — cross-referencing the hits with the people the user follows, and
handing selected targets off to the story-viewing feature.

## Requirements

### Requirement: On-demand tray scan

The user SHALL be able to trigger a story-tray scan on demand. The scan SHALL open the account's
visible browser session, navigate to the home feed, and read the stories tray to discover which
users have active stories. The scan SHALL NOT run continuously or in the background.

#### Scenario: Trigger a scan

- **WHEN** the user triggers a story-tray scan
- **THEN** the agent opens the account's visible browser, navigates to the home feed, and reads the
  stories tray

#### Scenario: Not logged in

- **WHEN** the account's session is not logged in
- **THEN** the scan reports that no tray could be read, rather than erroring cryptically or
  navigating further

### Requirement: Receipt-free discovery

The tray scan SHALL be read-only discovery: reading the home feed's stories tray SHALL NOT trigger
a story view-record, and the scan SHALL NOT intercept or abort any request. View-records fire only
when a story is opened, which the scan never does.

#### Scenario: No view-record

- **WHEN** the scan reads the stories tray
- **THEN** no story view-record is triggered — the tray authors' view lists are unaffected

#### Scenario: No interception

- **WHEN** the scan runs
- **THEN** the agent intercepts and aborts no request (unlike a story-viewing run)

### Requirement: Following cross-reference

The scan result SHALL cross-reference the tray hits against the latest followings snapshot, keeping
only the hits that are people the user follows.

#### Scenario: Following hit

- **WHEN** a tray user is in the latest followings snapshot
- **THEN** the result keeps them — they are someone the user follows

#### Scenario: Non-following hit

- **WHEN** a tray user is not in the latest followings snapshot
- **THEN** the result excludes them — the view shows only people the user follows

#### Scenario: No followings snapshot

- **WHEN** a scan runs and there is no followings snapshot yet
- **THEN** the view prompts the user to collect their followings first (it cannot filter without a snapshot)

### Requirement: Ephemeral snapshot

The scan result SHALL be an ephemeral snapshot — it SHALL NOT be persisted to the database. Because
stories expire in about 24 hours, the snapshot SHALL be refreshed by re-scanning, and the app SHALL
show when it was taken so a stale snapshot is not mistaken for current.

#### Scenario: Not persisted

- **WHEN** a scan completes
- **THEN** the result is held for the session only and is not written to a table

#### Scenario: Re-scan refreshes

- **WHEN** the user re-scans
- **THEN** the snapshot is replaced with the fresh result and its scan time

### Requirement: Dashboard active-stories view

The dashboard SHALL provide a view that lists ONLY the people the user follows (followings) who have
active stories from the latest scan. Users with NEW (unseen) stories SHALL be marked and listed
before the already-seen ones; already-seen users remain visible. Each entry shows the user's
seen-state, and the view shows when the scan ran.

#### Scenario: Only followings shown

- **WHEN** the latest scan found active stories from both people the user follows and people they do not
- **THEN** the view lists only the people the user follows

#### Scenario: New stories marked and first

- **WHEN** the view lists followings with active stories
- **THEN** users with unseen (new) stories are marked and listed before the already-seen ones

#### Scenario: Seen-state shown

- **WHEN** the view is shown
- **THEN** each entry shows the user's seen-state

#### Scenario: Scan time shown

- **WHEN** the view is shown
- **THEN** it shows when the scan ran

### Requirement: Hand-off to story-viewing

Clicking a user in the active-stories view SHALL select them as a story-viewing target; the user
can select several. A "view selected" action SHALL hand the selected targets to the story-viewing
feature as one run, pre-filling its target selection and requiring a single per-run consent. The
hand-off SHALL respect the story-viewing opt-in: when the opt-in is off, it SHALL prompt the user to
enable it and SHALL NOT view.

#### Scenario: Click selects a target

- **WHEN** the user clicks a user in the active-stories view
- **THEN** that user is selected as a story-viewing target

#### Scenario: View selected runs one story-viewing run

- **WHEN** the user views the selected targets
- **THEN** story-viewing runs on all selected targets as one run, with a single consent

#### Scenario: Opt-in off blocks the hand-off

- **WHEN** the user views selected targets while the story-viewing opt-in is off
- **THEN** the app prompts to enable the opt-in and does not view

### Requirement: Challenge hard-stop

A challenge or restriction during a tray scan SHALL hard-stop the scan; the user resolves it in the
window and resumes. The scan SHALL NOT auto-retry a restricted request.

#### Scenario: Challenge mid-scan

- **WHEN** Instagram presents a challenge during a scan
- **THEN** the scan stops for user review rather than retrying
