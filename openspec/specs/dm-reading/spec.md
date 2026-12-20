# dm-reading Specification

## Purpose

Experimental silent Direct-message reading: read selected Instagram Direct threads without
triggering the "Seen" read-receipt, and render the captured messages in a read-only dashboard
viewer. The feature is opt-in, consented per run, and disclosed as at-the-user's-own-risk.

## Requirements

### Requirement: Experimental opt-in gating

The dm-reading feature SHALL be disabled by default. The user SHALL explicitly enable a global
opt-in setting before any dm-reading run can be prepared or executed.

#### Scenario: Feature off by default

- **WHEN** the application is installed or the setting has never been enabled
- **THEN** no dm-reading run can be prepared or executed

#### Scenario: Opt-in enables preparation

- **WHEN** the user enables the global opt-in setting
- **THEN** dm-reading runs become preparable, still requiring per-run consent to execute

### Requirement: Per-run consent with risk disclosure

Each dm-reading run SHALL require explicit user consent that restates the experimental nature
of the feature and the account risk (suspension / restriction), in the disclosure style of
ADR 0013. Preparation and confirmation SHALL NOT open the browser or block any request.

#### Scenario: Consent before execution

- **WHEN** the user confirms a prepared dm-reading run
- **THEN** the consent states the feature is experimental and at the user's own risk, and the
  run starts only on explicit confirmation

### Requirement: Read-only inbox discovery

The agent SHALL enumerate the user's Direct threads (thread id, participant, last-message
preview, unread state) from the inbox WITHOUT opening any thread, marking any thread read, or
blocking any request. Each thread's preview SHALL be the OTHER participant's last message — the
logged-in user's own messages SHALL be excluded.

#### Scenario: Inbox scan lists threads

- **WHEN** the user runs an inbox scan with an active session
- **THEN** the agent returns the thread list (id, participant, preview, unread state) without
  opening a thread or marking anything read

#### Scenario: Existing threads are never reported as absent

- **WHEN** the inbox contains threads
- **THEN** the scan returns them — it does not report "no threads" based on an earlier response
  that carried no actual thread data (the scan waits for the response that actually carries the
  thread list)

#### Scenario: The preview is the other participant's last message

- **WHEN** the most recent message in a thread was sent by the logged-in user
- **THEN** the preview shows the most recent message from the OTHER participant — empty when
  every message is the user's own (never fabricated)

#### Scenario: The logged-in user is identified from the live session

- **WHEN** the scan determines which messages are the logged-in user's own
- **THEN** the user is identified by a set of known ids — the username from the LIVE browser
  session (the nav bar's profile link), falling back to the account's stored Instagram username,
  matched against the thread's participants, PLUS the thread's viewer id and the viewer's interop
  messaging id (the live mailbox's participants list excludes the viewer and its message senders
  are identified by the interop id, not the user PK)

#### Scenario: Discovery does not trigger receipts

- **WHEN** an inbox scan completes
- **THEN** no thread has been opened and no read-receipt has been recorded

### Requirement: Thread selection

The user SHALL select which discovered threads to read silently. Only selected threads SHALL be
opened during a run.

#### Scenario: User picks threads

- **WHEN** the user selects one or more threads from the scanned inbox
- **THEN** a dm-reading run is prepared for exactly those threads

### Requirement: Silent reading flow

For each selected thread, the agent SHALL open the thread with the read-receipt blocked and
capture the recent messages. The run SHALL occur in a visible browser in the user's own session
— the run is automatic, but the window is not hidden.

#### Scenario: Read-receipt blocked

- **WHEN** a selected thread opens
- **THEN** the agent blocks the read-receipt action and captures the recent messages

#### Scenario: Visible session

- **WHEN** a dm-reading run executes
- **THEN** the thread opens in the visible browser in the user's own session

### Requirement: Message capture source

The agent SHALL capture messages from the captured GraphQL response (the thread messages query →
`slide_messages.edges`) — Direct messages do NOT ride the page document's SSR payload (probe
outcome, 2026-12-18; ADR 0025). Extraction SHALL be a STRUCTURAL search (find any object carrying
a messages array, depth-capped), never a fixed key path.

#### Scenario: GraphQL capture

- **WHEN** the thread messages-query response arrives during a run
- **THEN** the agent extracts the messages from the captured GraphQL response

#### Scenario: Structural extraction

- **WHEN** the response carries a messages array
- **THEN** the agent extracts the messages via a depth-capped structural search, not a fixed key
  path

### Requirement: Recent messages only

A dm-reading run SHALL capture only the messages loaded when the thread opens. It SHALL NOT
scroll or paginate to load older history (v1 scope bound).

#### Scenario: No pagination

- **WHEN** a thread is read
- **THEN** only the messages present at open are captured; older history is not loaded

### Requirement: Message media preview

Reel/GIF/link messages carry an `xma` rich-link preview. The agent SHALL capture the preview
thumbnail URL and card title, and SHALL download the thumbnail SERVER-SIDE to the per-run temp
folder — the signed fbcdn URL SHALL NOT cross the agent boundary or reach the database, logs, or
the API. The recorded row SHALL carry a LOCAL temp path only.

#### Scenario: Preview thumbnail downloaded server-side

- **WHEN** a captured message carries an `xma` preview
- **THEN** the agent downloads the thumbnail to the per-run temp folder and records a local temp
  path — the signed fbcdn URL never reaches the database, logs, or API

#### Scenario: A failed download is silent

- **WHEN** a preview thumbnail fails to download
- **THEN** the message records no temp path (the viewer shows a placeholder), the run is not
  failed, and the signed URL is never surfaced in any error or diagnostic

### Requirement: GIF-picker media (animated_media)

GIFs and stickers sent from the GIF picker are NOT `xma` link previews — they carry an
`animated_media` attachment. The agent SHALL capture the WebP (`attachment_webp_url`, falling back
to `preview_cdn_url`) and the `alt_text` title, and SHALL download the WebP SERVER-SIDE to the
per-run temp folder — the signed fbcdn URL SHALL NOT cross the agent boundary or reach the database,
logs, or the API. These carry no tap-through.

#### Scenario: A picker GIF renders as a preview card

- **WHEN** a captured message carries an `animated_media` attachment
- **THEN** the agent downloads the WebP to the per-run temp folder and the viewer renders it as a
  preview card with its `alt_text` title (no tap-through link)

### Requirement: Message tap-through link

Reel/GIF/link messages carry an `xma` tap-through permalink (`target_url`) — the public Instagram
URL the preview card opens. The agent SHALL capture it ONLY when it is a safe public https
Instagram URL (a host guard); a signed fbcdn URL or any other host SHALL NOT be stored. Unlike the
session-only thumbnail, the tap-through is a public permalink, so it SHALL persist with the message
row.

#### Scenario: Tap-through captured for a safe permalink

- **WHEN** a captured message's `xma` carries an https instagram.com `target_url`
- **THEN** the row records the permalink and the viewer renders the preview card as a link that
  opens it

#### Scenario: An unsafe tap-through is never stored

- **WHEN** a message's `target_url` is not an https instagram.com URL (e.g. a signed fbcdn URL or
  another host)
- **THEN** no link is recorded and the preview card is not clickable

### Requirement: Emoji reactions

A reacted-to message carries a `reactions` array; each item has `reaction` (the emoji) and
`sender_fbid` (who reacted). The agent SHALL capture `{emoji, senderFbid}` per item and SHALL skip a
reaction without a non-empty emoji (never fabricate). Reactions are message metadata, so they SHALL
ride the message row (no separate storage). The viewer SHALL render them aggregated by
emoji (a count when more than one person reacted with it).

#### Scenario: Reactions captured and rendered

- **WHEN** a captured message carries a `reactions` array
- **THEN** the row records each `{emoji, senderFbid}` and the viewer renders them as chips aggregated
  by emoji (a count when more than one)

#### Scenario: A reaction without an emoji is skipped

- **WHEN** a `reactions` item carries no non-empty `reaction`
- **THEN** it is not recorded (never fabricated)

### Requirement: Voice message audio (audio_attachments)

Voice messages carry an `audio_attachments` attachment (not an `xma` preview or
`animated_media` GIF): `attachment_cdn_url` (the audio — a signed fbcdn URL),
`waveform_data` (amplitudes), `playable_duration_ms`. The agent SHALL download the audio
SERVER-SIDE to the per-run temp folder — the signed URL SHALL NOT cross the agent boundary
or reach the database, logs, or API. The row SHALL carry a LOCAL temp path only, plus the
waveform and duration as message metadata (like reactions).

#### Scenario: Voice audio downloaded server-side

- **WHEN** a captured message carries an `audio_attachments` item with an `attachment_cdn_url`
- **THEN** the agent downloads the audio file to the per-run temp folder and records a local
  temp path — the signed fbcdn URL never reaches the database, logs, or API

#### Scenario: Waveform and duration ride the row

- **WHEN** a captured voice message carries `waveform_data` and `playable_duration_ms`
- **THEN** the row records the waveform amplitude array and the duration as message metadata
  for the viewer; malformed or absent values are recorded as null (never fabricated)

#### Scenario: An attachment without a CDN URL yields no media

- **WHEN** an `audio_attachments` item carries no non-empty `attachment_cdn_url`
- **THEN** the message records no media (no temp path, no audio metadata) — never fabricated

#### Scenario: A failed audio download is silent

- **WHEN** a voice audio file fails to download
- **THEN** the message records no temp path (the viewer shows a placeholder), the run is not
  failed, and the signed URL is never surfaced in any error or diagnostic

### Requirement: Voice message playback

The viewer SHALL render a voice message as an audio card: a play/pause control, a waveform
visualization from the captured amplitude data, and a duration label — backed by the
message's local temp file via the existing per-message file endpoint. The card SHALL degrade
to a placeholder when the session-only temp file is gone or fails to load. Playback is
local; the viewer SHALL NOT re-fetch the signed CDN URL.

#### Scenario: A voice message renders as a playable waveform card

- **WHEN** a captured message carries voice audio with a downloaded temp file
- **THEN** the viewer renders an audio card with a play/pause control, waveform bars from the
  captured amplitude data, and the duration label; pressing play plays the local file

#### Scenario: The waveform tracks playback

- **WHEN** the user plays a voice message
- **THEN** the waveform shows playback progress, and clicking a waveform position seeks the
  audio to that position

#### Scenario: Placeholder when the session-only file is gone

- **WHEN** a voice message's temp file is gone (purged at startup) or fails to load
- **THEN** the viewer shows the media-unavailable placeholder (the row and text persist)

#### Scenario: A voice message without waveform data still plays

- **WHEN** a captured voice message carries no usable `waveform_data`
- **THEN** the card still renders with the play control and a duration label (from the
  capture or the audio's own metadata) — the waveform area shows a neutral placeholder

### Requirement: Session-only captured messages

Captured messages SHALL be SESSION-ONLY: the `dm_messages` rows SHALL be purged at app startup
(like story media), alongside the temp-folder wipe — a re-read SHALL NOT show a previous session's
captures. Downloaded media SHALL be SESSION-ONLY as well (the temp files purged at startup).

#### Scenario: Captures do not survive a restart

- **WHEN** the application restarts (purging the rows and the temp folder)
- **THEN** the viewer shows no captured messages until a new dm-reading run captures them

#### Scenario: A re-read after restart captures fresh

- **WHEN** a thread read in a previous session is read again after a restart
- **THEN** only the new capture is shown (no duplicated rows from the previous session)

### Requirement: Re-read dedup within a session

Re-capturing a message SHALL update the existing row by message identity (account + thread +
message id) — the latest capture wins — instead of inserting a duplicate. A re-read of a thread
within the same session SHALL NOT duplicate its messages.

#### Scenario: A re-read updates, not duplicates

- **WHEN** a thread is read twice within the same session
- **THEN** each message appears once (the second capture updates the first capture's row)

#### Scenario: A new message still inserts

- **WHEN** a re-read captures a message id that is not yet recorded
- **THEN** it is inserted as a new row

### Requirement: Read-only dashboard viewer

The dashboard SHALL provide a viewer that renders the captured messages grouped by thread — one
view per thread — with sender, text, and timestamp. A message carrying a media preview SHALL
render as an Instagram-style link-preview card (thumbnail + title). The viewer SHALL be
read-only: it SHALL NOT offer any reply, send, or compose control in v1.

#### Scenario: Messages render per thread

- **WHEN** the user opens the dm-reading viewer
- **THEN** captured messages are shown grouped by thread with sender, text, and timestamp

#### Scenario: Media renders as a preview card

- **WHEN** a captured message carries a media preview
- **THEN** the viewer renders it as a thumbnail card with its title — or a placeholder when the
  session-only temp file is gone

#### Scenario: The preview card opens the reel

- **WHEN** a captured message carries a media preview with a tap-through link
- **THEN** the viewer renders the card as a link that opens the permalink in a new tab; a message
  without a tap-through link renders a plain (non-clickable) card

#### Scenario: No reply controls

- **WHEN** the viewer is displayed
- **THEN** no reply, send, or compose control is present (reply is deferred)

### Requirement: Delete captured messages

The user SHALL be able to delete captured messages — all of a thread's captures, or one
thread's — from the viewer. Deletion SHALL remove the captured rows; it is a local-data
management action: it SHALL NOT open the browser and SHALL NOT be gated by the viewing opt-in.
Because it is destructive and irreversible, it SHALL confirm before deleting.

#### Scenario: Delete one thread's messages

- **WHEN** the user confirms deleting a thread's captured messages
- **THEN** only that thread's captured rows are removed

#### Scenario: Delete is not gated by the opt-in

- **WHEN** the viewing opt-in is off
- **THEN** the user can still delete captured messages (deletion never opens the browser)

### Requirement: Challenge hard-stop

A challenge or restriction during a dm-reading run SHALL hard-stop the run; the user resolves it
and resumes. The run SHALL NOT auto-retry a restricted request.

#### Scenario: Challenge mid-run

- **WHEN** Instagram presents a challenge during a run
- **THEN** the run stops for user review rather than retrying

### Requirement: Honest suppression reporting

The feature SHALL report the read-receipt block as applied by the agent (the action was
aborted). It SHALL NOT claim the receipt is externally verified as suppressed — the sender-side
seen state is not read, so suppression is the agent's best-effort block, not a confirmed fact.

#### Scenario: No false suppression claim

- **WHEN** a run completes
- **THEN** the result states the read-receipt was blocked by the agent, not that Instagram
  confirmed it was not recorded

### Requirement: Sensitive message content

Captured message text is sensitive. It SHALL NOT be written to logs, stderr, or diagnostics.
Message content SHALL travel only to the dashboard viewer and the local database; data files
SHALL remain 0700/0600 and the API loopback-only. The signed fbcdn media URL SHALL NOT be
persisted or logged — a media row carries a local temp path only.

#### Scenario: Message text never logged

- **WHEN** a dm-reading run executes
- **THEN** no message text appears in logs, stderr, or diagnostic output

#### Scenario: Signed media URL never persisted

- **WHEN** a message's preview thumbnail is downloaded
- **THEN** the signed fbcdn URL is never written to the database, logs, or API — the row carries
  a local temp path only