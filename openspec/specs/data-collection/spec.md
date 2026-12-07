# data-collection

## Purpose

Browser collect is the **sole data path** for follower/following data (the official-export
import was removed — ADR 0017). It reads the user's own lists in a visible browser,
read-only and human-paced, and stores immutable, timestamped snapshots.

## Requirements

### Requirement: Browser collect is the only data path

The application SHALL acquire relationship data exclusively through browser collect. Without
Chromium the application SHALL present a clear "unavailable" state, never a fallback data
source. Official-export import was removed (ADR 0017).

#### Scenario: No Chromium

- **WHEN** the user attempts to collect without Chromium installed
- **THEN** the app reports an unavailable state and offers no alternate data path

### Requirement: Two parallel tabs, read-only

The two lists (followers, following) SHALL be read in two parallel tabs of the same visible
window (one per list). Collection SHALL be read-only and human-paced.

#### Scenario: Collect run

- **WHEN** a full collect runs
- **THEN** followers and following are read concurrently in two tabs of one visible window,
  without mutating anything on Instagram

### Requirement: Blocked list as a third channel

The blocked-accounts list SHALL be collected as the third channel of the full collect and
stored as snapshot entries of kind `blocked`. It SHALL NEVER be folded into a
follower/following view or into follower movement, and a targeted `lists` run SHALL NOT carry
it.

#### Scenario: Targeted lists run

- **WHEN** the user runs a targeted lists collect (not a full collect)
- **THEN** the blocked channel is not collected

### Requirement: Immutable timestamped snapshots

Each collect SHALL store an immutable relationship snapshot with a capture timestamp and
source. Snapshots SHALL NOT be misrepresented as anything other than live browser-collected
data.

#### Scenario: Snapshot recorded

- **WHEN** a collect completes
- **THEN** an immutable snapshot (follower/following sets, source, `captured_at`) is stored
  and prior snapshots are never mutated

### Requirement: Complete-capture validation

Each collected list SHALL be validated against the header total the profile shows for it
(when that total was read). A scan that ends short SHALL be retried by re-opening the list
(the rows seen across passes accumulate); if the capture is still short after the retries,
the run SHALL report the list as incomplete and SHALL NOT persist a truncated snapshot.
A short capture is never silently imported — the same philosophy as a zero-row list.

#### Scenario: Lazy-load stall ends a scan short

- **WHEN** a list scan stops before the header total (a lazy-load stall)
- **THEN** the agent re-opens the list and scans again, accumulating the rows seen

#### Scenario: Persistent shortfall

- **WHEN** the capture is still short of the header total after the retries
- **THEN** the collect reports "Captured X of Y <list> — the list appears incomplete" and
  no snapshot is stored

### Requirement: Challenge-stopped

A challenge or restriction during collect SHALL hard-stop the run; the user resolves it and
resumes. Collection SHALL NOT auto-retry a restricted request.

#### Scenario: Challenge mid-collect

- **WHEN** Instagram presents a challenge during collect
- **THEN** the run stops for user review rather than retrying