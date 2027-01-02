# watchtower Specification

## Purpose

The watchtower proactively monitors the account's relationship changes and surfaces a change
digest with a suggested action, flipping the assistant from passive (answers what is asked) to
active (notices and proposes) — while staying propose-only.

## Requirements

### Requirement: Change digest computation
The watchtower SHALL compute a change digest from the account's two most recent snapshots —
followers gained/lost, following gained/lost, and tracked-target movement — derived on demand and
never stored (ADR 0016). Fewer than two snapshots SHALL yield an empty digest.

#### Scenario: Digest reports follower changes
- **WHEN** the account has at least two snapshots and the digest is computed
- **THEN** it reports followers gained/lost and following gained/lost between the two most recent
  snapshots, keyed by profile id (a rename is not movement)

#### Scenario: Digest is empty with a single snapshot
- **WHEN** the account has only one snapshot
- **THEN** the digest is empty and does not present that as "no changes"

### Requirement: Proactive surfacing on a schedule
The watchtower SHALL surface the digest proactively: computed on a schedule by an in-process cron
with a read-only handler, plus on-startup catch-up for windows missed while the app was not
running. The scheduled handler SHALL be read-only and SHALL NOT change any Instagram account.

#### Scenario: Cron surfaces a new digest
- **WHEN** the scheduled cron fires and new snapshot data exists since the last surfacing
- **THEN** the digest is computed and surfaced without any Instagram change

#### Scenario: Startup catch-up covers missed windows
- **WHEN** the app starts and a schedule window was missed while it was not running
- **THEN** the digest is computed and surfaced on startup

#### Scenario: Scheduled handler is read-only
- **WHEN** the scheduled cron fires
- **THEN** no Instagram account is changed — the handler only reads local data

### Requirement: Suggested action via chat button
When the digest identifies an actionable segment, the watchtower SHALL surface a suggested action
as a button in the AI chat. Triggering the button SHALL run the existing propose-only flow: create
a draft operation (`awaiting_confirmation`), the user confirms it, and the supervised visible run
performs the change with read-back verification (ADR 0013). The watchtower SHALL NOT execute any
Instagram change.

#### Scenario: Button suggests an action
- **WHEN** the digest identifies an actionable segment (e.g. people who unfollowed)
- **THEN** a suggested-action button is surfaced in the AI chat

#### Scenario: Triggering proposes a draft, never executes
- **WHEN** the user triggers the suggested-action button
- **THEN** a draft operation is created awaiting confirmation — the change is not executed until
  the user confirms and the supervised run performs it

#### Scenario: No button when nothing is actionable
- **WHEN** the digest has no actionable segment
- **THEN** no suggested-action button is surfaced

### Requirement: Digest is honest about staleness
The watchtower SHALL label the digest with the two snapshots it diffs and their captured dates, and
SHALL mark it stale past the dashboard staleness threshold (prompting a re-collect). It SHALL NOT
present a stale or empty digest as current.

#### Scenario: Stale digest is labeled
- **WHEN** the newer snapshot is past the staleness threshold
- **THEN** the digest is marked stale and prompts the user to re-collect