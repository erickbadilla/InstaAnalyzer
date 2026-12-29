# Spec Delta

## MODIFIED Requirements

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