# Design

## Context

See proposal.md — Why. The dm-reading capture (ADR 0025) already handles two
media shapes: `xma` rich-link previews and `animated_media` GIF-picker
attachments. Both follow one proven path: the signed fbcdn URL is INTERNAL to
the download step — the agent fetches it SERVER-SIDE (Bun fetch, no browser)
into the per-run temp folder, and the row carries a LOCAL temp path only. Media
and rows are SESSION-ONLY (purged at startup); failed downloads are silent.

The live shape diagnostic (2026-12-19, user's run) reveals the third shape:
`content.audio_attachments[0]` = `{attachment_fbid, waveform_data: [79] number,
playable_duration_ms, attachment_cdn_url}`. The capture's `mediaOf()` does not
recognize it, so voice messages fall through with no media.

Constraints that shape the approach (unchanged from ADR 0025): the signed URL
never crosses the agent boundary / DB / logs / API (secret scanner); message
text is never logged (D10); the viewer is read-only; the API is loopback +
token-gated; data files 0700/0600.

## Goals / Non-Goals

**Goals:**
- Voice messages become playable in the viewer: audio downloaded server-side,
  rendered as an Instagram-style waveform card (play/pause + waveform +
  duration), session-only like all DM media.
- The waveform amplitude data + playable duration ride the message row as
  metadata (the same category as reactions).

**Non-Goals:**
- Audio inside quoted replies (`replied_to_message`) — the capture does not
  record replies at all (any type); out of scope.
- Sending / replying with audio — the viewer stays read-only.
- Transcription of voice audio (no speech-to-text).
- Full media playback for videos (still deferred, ADR 0025 addendum).

## Decisions

### D1: Audio follows the proven xma/animated_media download path

The audio URL (`attachment_cdn_url`) is a signed fbcdn URL — the same security
class as the xma thumbnail and the animated_media WebP. It rides the existing
`mediaUrl` field (internal to the download step) and the existing
`downloadDMPreviews` downloader (renamed `downloadDMMedia` for honesty — it
now downloads audio too). No new download mechanism, no new temp lifecycle:
the per-run temp folder, the startup purge, the silent-failure contract, and
the `/:id/file` endpoint all apply unchanged.

*Alternative considered:* a separate audio download path. Rejected — the
security invariants are identical; a second path would duplicate the
secret-scanner-critical logic for no gain.

### D2: An explicit `mediaKind` ("image" | "audio" | null) on the capture

`mediaOf()` gains a third branch (`audio_attachments`) and returns a `mediaKind`
alongside the URL. The agent maps it to the boundary's `mediaType` (replacing
the hardcoded `"image"`), and the downloader uses it to pick the extension
fallback kind. The viewer branches on `mediaType === "audio"`.

*Alternative considered:* infer audio from the presence of waveform/duration.
Rejected — fragile (a future shape could carry them without audio) and implicit.

### D3: Waveform + duration ride the row as metadata (migration v11)

`dm_messages` gains `audio_waveform TEXT` (a JSON array of numbers — the
`reactions` column pattern) and `audio_duration_ms INTEGER`. They are message
metadata (like reactions), not sensitive text (D10 does not apply — amplitudes
and a duration are not message content). The rows are session-only anyway
(purged at startup), so persistence is within-session only.

The capture validates: `waveform_data` → an array of finite numbers, capped at
256 entries (defensive against shape drift); `playable_duration_ms` → a finite
number ≥ 0. Malformed/absent → null (never fabricated). The repo's
`parseWaveform` re-validates on read (malformed → null).

*Alternative considered:* one JSON column `audio_meta {waveform, durationMs}`.
Rejected — two explicit columns are clearer and match the repo's column-per-
concern style (media_type / media_temp_path / media_title / media_target_url).

### D4: Extension derivation learns audio content-types (shared, additive)

`CONTENT_TYPE_EXT` (story-capture.ts) gains audio entries (`audio/mp4` →
`m4a`, `audio/mpeg` → `mp3`, `audio/aac` → `aac`, `audio/ogg` → `ogg`,
`audio/webm` → `webm`, `audio/wav` → `wav`, `audio/opus` → `opus`), and
`extensionForContentType`'s kind union widens to `"image" | "video" | "audio"`
(audio fallback `m4a`). The extension is derived from the ACTUAL response
content-type (never assumed — ADR 0024 addendum); the subtype fallback already
handles `audio/mp4` → `mp4` if a MIME is missing from the map.

Verified: Bun serves these extensions as playable audio content-types
(`m4a` → `audio/x-m4a`, `mp3` → `audio/mpeg`, `aac` → `audio/x-aac`,
`ogg` → `audio/ogg`), so the unchanged `/:id/file` endpoint serves playable
audio.

*Alternative considered:* a DM-specific audio extension map. Rejected — the
"derive from actual content-type" logic is shared and the change is additive.

### D5: The `/:id/file` endpoint is unchanged

It already serves `mediaTempPath` with the file's content-type and rejects
path traversal. Audio files land in the same temp folder with the same
message-id-based filename, so the endpoint, the tokenized `fileUrl()` helper,
and the session-only purge all apply unchanged.

*Alternative considered:* set an explicit `audio/*` content-type when
`mediaType === "audio"`. Rejected — the extension-derived type is already
audio for every mapped MIME; an override would add a branch for no gain.

### D6: Instagram-style waveform player (user's choice)

The viewer renders a `DmAudioCard`: a play/pause button, waveform bars
normalized from the captured amplitudes (height = value / max), a progress
fill that tracks playback (`timeupdate`), click-to-seek on the waveform, and a
duration label (mm:ss) — backed by a hidden `<audio preload="metadata">` on
the tokenized `fileUrl(id)`. When `waveform_data` is absent, the waveform area
shows a neutral placeholder and the card still plays; the duration falls back
to the audio element's own metadata. Degrades to the existing
media-unavailable placeholder when the temp file is gone or errors.

*Alternatives considered:* native `<audio controls>` (+ optional static
waveform). Rejected by the user — the captured waveform data deserves the
Instagram affordance, and the custom player is ~80 lines.

## Risks / Trade-offs

- [Instagram serves the audio with an unexpected content-type] → the subtype
  fallback derives the extension from any well-formed MIME; the audio fallback
  (`m4a`) covers a missing header; browsers sniff MP4 containers regardless.
- [The `waveform_data` value range is unknown (0–100? 0–255? normalized?)] →
  the viewer normalizes by the max value, so any positive range renders
  correctly; all-zero → flat bars (honest, not fabricated).
- [Large audio files stall the run] → the existing 100 MiB cap + 30s per-request
  timeout apply; voice notes are typically < 1 MB. A failed download is silent
  (placeholder), never a run failure.
- [Migration v11 on existing databases] → additive `ALTER TABLE ADD COLUMN`
  (the established pattern, v8–v10); the migration runner is idempotent.
  Rollback: the columns are inert — disabling the feature leaves them unused.
- [Audio inside quoted replies stays invisible] → documented non-goal; the
  capture does not record `replied_to_message` for any type (v1 scope bound).

## Migration Plan

Additive migration v11 (`dm_messages_audio`). No data backfill (existing rows
get NULL audio columns — they are not voice messages). Rollback: revert the
code; the columns are inert. The feature stays gated by the existing opt-in +
per-run consent (no new gating).