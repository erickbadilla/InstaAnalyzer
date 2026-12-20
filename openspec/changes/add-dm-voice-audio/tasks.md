# Tasks

## 1. Capture + download (dm-capture.ts, story-capture.ts)

- [ ] 1.1 Add an `audio_attachments` branch to `mediaOf()` in `packages/infrastructure/src/browser/dm-capture.ts`: extract `attachment_cdn_url` as `mediaUrl`, set `mediaKind: "audio"`, `audioWaveform` (array of finite numbers, capped at 256 entries), `audioDurationMs` (finite number ≥ 0); set `mediaKind: "image"` on the `xma` + `animated_media` branches; add `mediaKind` / `audioWaveform` / `audioDurationMs` to `CapturedDMMessage`. An item without a non-empty `attachment_cdn_url` yields no media (never fabricated). Verify: new extraction tests in `packages/infrastructure/tests/dm-capture.test.ts` (audio shape → fields; missing URL → no media; malformed waveform → null; empty array → none).
- [ ] 1.2 Add audio MIME entries to `CONTENT_TYPE_EXT` in `packages/infrastructure/src/browser/story-capture.ts` (`audio/mp4`→`m4a`, `audio/mpeg`→`mp3`, `audio/aac`→`aac`, `audio/ogg`→`ogg`, `audio/webm`→`webm`, `audio/wav`→`wav`, `audio/opus`→`opus`) and widen `extensionForContentType`'s kind union to `"image" | "video" | "audio"` (audio fallback `m4a`). Verify: new audio cases in `packages/infrastructure/tests/story-capture.test.ts` (`audio/mp4`→`m4a`, `audio/mpeg`→`mp3`, `null`+audio→`m4a`).
- [ ] 1.3 Rename `downloadDMPreviews` → `downloadDMMedia` in `dm-capture.ts` and pass each message's kind to `extensionForContentType` (audio → `"audio"`, else `"image"`); update the agent's import + call in `playwright-agent.mjs` (mechanical — the boundary mapping lands in 3.3). Verify: `bun run typecheck` passes; the `dm-capture.test.ts` download tests pass with an audio content-type fixture (`.m4a` extension; a failed download stays silent).

## 2. Domain + persistence (dm-message.ts, migrations.ts, dm-message-repo.ts)

- [ ] 2.1 Add `audioWaveform: number[] | null` + `audioDurationMs: number | null` to `DmMessage` + `CreateDmMessageInput` in `packages/domain/src/dm-message.ts` (default null — a text-only message). Verify: `bun run typecheck` passes.
- [ ] 2.2 Add migration v11 `dm_messages_audio` in `packages/infrastructure/src/database/migrations.ts`: `ALTER TABLE dm_messages ADD COLUMN audio_waveform TEXT; ALTER TABLE dm_messages ADD COLUMN audio_duration_ms INTEGER;` (additive, the v8–v10 pattern). Verify: `packages/infrastructure/tests/database.test.ts` reports v11 applied.
- [ ] 2.3 Add `audio_waveform` / `audio_duration_ms` to `DmMessageRow` + the INSERT/UPDATE column lists in `packages/infrastructure/src/database/dm-message-repo.ts`; add `parseWaveform` (JSON array of finite numbers, capped; malformed/absent → null — never fabricate). Verify: round-trip tests in `database.test.ts` (waveform + duration persist; malformed JSON → null).

## 3. Application + agent (ports.ts, dm-reading.ts, playwright-agent.mjs)

- [ ] 3.1 Add optional `audioWaveform` / `audioDurationMs` to the `DMMessage` port shape in `packages/application/src/ports.ts` (test fixtures may omit them — the use case normalizes to null). Verify: `bun run typecheck` passes.
- [ ] 3.2 Map `audioWaveform` / `audioDurationMs` into `createDmMessage` in `packages/application/src/use-cases/dm-reading.ts`. Verify: new test in `packages/application/tests/dm-reading.test.ts` (a scripted browser returning an audio message → the recorded `DmMessage` carries the waveform + duration + `mediaType: "audio"`).
- [ ] 3.3 In `readDMs` in `playwright-agent.mjs`: map `mediaType: m.mediaKind` (replacing the hardcoded `"image"`) + `audioWaveform` / `audioDurationMs` into the boundary shape; add the audio shape to the file-header census (2026-12-19 diagnostic). Verify: new fixture test in `packages/infrastructure/tests/dm-reading.test.ts` (a thread whose message carries `audio_attachments` → `mediaType: "audio"`, waveform/duration cross the boundary, the temp file lands with an audio extension; the fixture server serves the audio bytes with an `audio/mp4` content-type).

## 4. API (schemas.ts)

- [ ] 4.1 Add `audioWaveform: t.Union([t.Array(t.Number()), t.Null()])` + `audioDurationMs: t.Union([t.Number(), t.Null()])` to `dmMessageSchema` in `apps/api/src/schemas.ts` (the `/:id/file` endpoint is unchanged — it already serves the temp file). Verify: new tests in `apps/api/tests/app.test.ts` (the list endpoint returns the audio fields; `/:id/file` serves an audio temp file with an audio content-type).

## 5. Dashboard (DirectMessages.tsx, i18n, styles.css)

- [ ] 5.1 Add a `DmAudioCard` component in `apps/dashboard/src/screens/DirectMessages.tsx`: play/pause button, waveform bars normalized from `audioWaveform` (height = value / max) with a progress fill that tracks playback + click-to-seek, a duration label (mm:ss), backed by a hidden `<audio preload="metadata">` on `fileUrl(id)`; a neutral waveform placeholder when `audioWaveform` is null (the card still plays; duration falls back to the audio element's metadata); degrades to the media-unavailable placeholder when the temp file is gone or errors. Branch on `msg.mediaType === "audio"`. Verify: new tests in `apps/dashboard/tests/dm-viewer.test.tsx` (audio card renders with play control + waveform + duration; placeholder when the file is gone).
- [ ] 5.2 Add the audio-card i18n keys (play / pause / voice-message labels) to `apps/dashboard/src/i18n/en.ts` + `es.ts`. Verify: `bun run build` succeeds.
- [ ] 5.3 Add `.dm-audio-card` styles (bars, play button, progress fill) to `apps/dashboard/src/styles.css`. Verify: `bun run build` succeeds.

## 6. Integration + docs

- [ ] 6.1 Run the full gate: `bun install && bun run typecheck && bun run lint && bun test && bun run build`. Verify: all green.
- [ ] 6.2 Invoke the `doc-sync` skill: ADR 0025 addendum (the `audio_attachments` shape), feasibility §5.9 (voice audio), the AGENTS.md DM-reading bullet, and sync the `dm-reading` spec. Verify: the docs agree with the implementation.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied (`openspec archive add-dm-voice-audio`).
- Verify the archived result (the delta is synced into `openspec/specs/dm-reading/`).