# Spec Delta

## ADDED Requirements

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