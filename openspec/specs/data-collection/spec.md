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

Each collected list SHALL be validated against the header total the profile shows (when read). The
direct REST fast path (ADR 0028) is the primary read; its capture SHALL be accepted at 98% of the
header total OR when the enumeration converges. Otherwise the modal read SHALL retry by re-opening
the list; if still short after retries, the run SHALL report the list incomplete and SHALL NOT
persist a truncated snapshot. A short capture is never silently imported.

#### Scenario: Fast-path capture accepted

- **WHEN** the direct REST fast path captures 98% or more of the header total, or the enumeration
  converges (a re-open adds no new members)
- **THEN** the capture is accepted as a snapshot and stored

#### Scenario: Fast-path shortfall falls back to the modal

- **WHEN** the fast path captures less than 98% of the header total and the enumeration has not
  converged
- **THEN** the agent falls back to the modal read and retries by re-opening the list, accumulating
  the rows seen across passes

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

### Requirement: Profile pictures captured at collect time

The collect run SHALL capture each collected person's profile picture. It SHALL read the avatar URL
from every row of the collected lists (followers, following, and blocked) and download the picture
into a local avatar cache at capture time — before the signed URL expires — keeping only a small
local copy. The browser read stays read-only and human-paced; the download is a server-side fetch
of a public CDN image, not a browser interaction.

#### Scenario: Collect captures avatars

- **WHEN** a collect runs (followers, following, and/or blocked)
- **THEN** each collected person's profile picture is downloaded into the local avatar cache

#### Scenario: Downloaded before the signed URL expires

- **WHEN** the avatar URLs are read from the list rows
- **THEN** the pictures are downloaded at capture time, before the signed URLs expire

#### Scenario: Fast-path avatars captured from the API

- **WHEN** the direct REST fast path reads a list and its response carries a profile picture URL
- **THEN** the avatar URL is carried in-page and the picture is downloaded at capture time, with
  the signed URL never persisted

### Requirement: Default placeholder avatars are not cached

Instagram's default placeholder avatar — the gray silhouette for accounts with no profile picture —
is not a profile picture. The avatar cache SHALL NOT store it: such an account SHALL end up with no
cached picture and no stored picture reference, so `hasProfilePic` reports it as absent. Detection
is by image content, not URL or DOM.

#### Scenario: Default placeholder not cached

- **WHEN** a collect reads a row whose avatar is Instagram's default placeholder
- **THEN** no avatar file is written for that account and it has no stored picture reference

#### Scenario: Real picture still cached

- **WHEN** a collect reads a row whose avatar is a real profile picture
- **THEN** the picture is downloaded into the local avatar cache as before

#### Scenario: Already-cached placeholders are cleared

- **WHEN** the default-placeholder detection runs against the existing avatar cache
- **THEN** previously-cached placeholder pictures are removed and their picture references cleared,
  without requiring a re-collect

### Requirement: Signed avatar URLs never persisted

The signed avatar URLs SHALL NOT be persisted — not in the database, not in logs, not delivered to
the dashboard. The avatar cache SHALL hold only small local files with restrictive permissions
(0700 directory, 0600 files), and the database SHALL store a local serve reference, never the
signed source URL.

#### Scenario: Database stores a local reference

- **WHEN** avatars are captured for a collected person
- **THEN** the database stores a local serve reference, never the signed fbcdn URL

#### Scenario: Cache files are restrictive

- **WHEN** the avatar cache is written
- **THEN** the cache directory is 0700 and each picture file is 0600