# Proposal

## Why

Voice messages sent in Direct threads are invisible to the silent DM-reading
viewer: a live shape diagnostic (2026-12-19) shows they carry a THIRD media
shape — `content.audio_attachments[0]` with `attachment_cdn_url` (a signed
fbcdn URL), `waveform_data` (79 amplitude values), and
`playable_duration_ms` — which the capture does not recognize, so the audio is
never downloaded and the message renders as plain text (or nothing). The user
received a voice message ("Jimena sent me an audio") and cannot play it.

## What Changes

- The DM capture recognizes the `audio_attachments` shape: it records the
  audio's signed CDN URL (internal to the download step only), the waveform
  amplitude data, and the playable duration.
- The agent downloads the audio file SERVER-SIDE to the per-run temp folder —
  exactly like the `xma` preview thumbnail and the `animated_media` WebP — so
  the signed fbcdn URL never crosses the agent boundary, reaches the database,
  logs, or the API. The row carries a LOCAL temp path only.
- The message row gains two metadata fields (like reactions): the waveform
  amplitude array and the playable duration (migration v11).
- The viewer renders voice messages as an Instagram-style audio card: a
  play/pause control, a waveform visualization built from the captured
  amplitude data (with playback progress + click-to-seek), and a duration
  label — backed by a hidden `<audio>` element on the tokenized local file
  URL. It degrades to the existing placeholder when the session-only temp file
  is gone.
- The file-extension derivation learns audio content-types (`audio/mp4` →
  `m4a`, `audio/mpeg` → `mp3`, etc.) so the downloaded file keeps a playable
  extension.

Out of scope (v1): audio inside quoted replies (`replied_to_message`) — the
capture does not record replies at all; sending audio (the viewer stays
read-only).

This change does NOT touch account-changing behavior: it extends the existing
read-only, opt-in, consented dm-reading capture (ADR 0025). The security
invariants are unchanged — the signed URL stays server-side, media and rows
remain session-only (purged at startup), failed downloads stay silent, and no
message content is ever logged.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `dm-reading`: a new requirement — voice-message audio (`audio_attachments`)
  is captured, downloaded server-side, and rendered as a playable waveform
  card; the message row carries the waveform + duration metadata. The existing
  media requirements (session-only, silent failure, signed-URL secrecy) apply
  to audio unchanged.

## Impact

- **Agent / capture**: `packages/infrastructure/src/browser/dm-capture.ts`
  (audio shape extraction, kind-aware download), `playwright-agent.mjs`
  (boundary mapping + file-header census).
- **Extension derivation**: `packages/infrastructure/src/browser/story-capture.ts`
  (audio content-type entries; shared with story-viewing — additive only).
- **Domain / application**: `packages/domain/src/dm-message.ts`,
  `packages/application/src/ports.ts`, `packages/application/src/use-cases/dm-reading.ts`.
- **Database**: migration v11 (`dm_messages` gains `audio_waveform`,
  `audio_duration_ms`), `dm-message-repo.ts`.
- **API**: `apps/api/src/schemas.ts` (two new fields on the message schema);
  the `/:id/file` endpoint is unchanged (it already serves the temp file).
- **Dashboard**: `apps/dashboard/src/screens/DirectMessages.tsx` (audio card),
  i18n (en/es), `styles.css`.
- **Tests**: capture extraction + download, fixture-thread readDMs, migration
  + repo round-trip, API schema/file, viewer audio card.
- **Docs**: ADR 0025 addendum, feasibility §5.9, AGENTS.md DM bullet (via
  doc-sync).