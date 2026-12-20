# Spec Delta

## ADDED Requirements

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