# Design

## Context

See proposal.md — Why. The current state that shapes the approach:

- The agent (`packages/infrastructure/src/browser/playwright-agent.mjs`) today only navigates,
  reads the DOM, and trusted-clicks. It has **no request-interception code** — `page.route` /
  `intercept` appear nowhere in it.
- The 2026-12-07 live probes (feasibility §5.8; artifacts in `job-tmp/story-probe-out{3..8}/`,
  gitignored) captured the exact request chain: the story-items bucket query (doc_id
  `39989351314045574`) and the view-record mutation (doc_id `26234228992942885`), both `xhr`
  POSTs to `/api/graphql`, the record firing ~300 ms after the bucket, **per story item**. The
  bucket response carries the items with signed fbcdn media URLs (`image_versions2.candidates[]`
  for images, `video_versions[]` for videos); a server-side Bun `fetch()` of a captured image URL
  returned `200 image/jpeg`.
- The browser is a visible Chromium in the user's own session (spec `browser-agent`); the
  dashboard is a separate React app. Doc_ids are live-Instagram facts and can change — they are
  probe-discovered, not hardcoded from memory.

## Goals / Non-Goals

**Goals:**

- Validate the block-views mechanism with a live probe before any feature code (hard gate).
- A visible-but-automatic agent run that blocks the view-record, captures the bucket, and
  auto-downloads all items to a per-run temp folder.
- A dashboard story-viewer (swipe + Save / Save all, top-right) rendering the temp media.
- Opt-in gating + per-run consent with ban-risk disclosure.

**Non-Goals:**

- Sweeping the home tray of all active stories (a future change).
- Headless / hidden browser operation.
- Verifying suppression against the author-side view list (not read; the feature reports the
  agent's block, never a confirmed fact).
- Injecting UI into Instagram's page (the Save controls live in our dashboard).

## Decisions

### D1. Phase 0 live probe is a hard gate

No feature code until a throwaway probe (`job-tmp/story-probe9.mjs`) confirms: the block
suppresses the view, the client's retry / break / telemetry behavior, a clean video download,
and that non-followed public stories open. **Why:** the mechanism is unproven; if the client
retries aggressively or playback breaks, the approach changes before we invest.
**Alternative:** build first, probe later — rejected (wasted work if the mechanism fails).

### D2. Request interception via `page.route()`, matched on doc_id

Register a route handler before opening the viewer; match POSTs to `/api/graphql` whose body
carries the record-mutation doc_id and `route.abort()` them; let the bucket query through.
**Why:** `page.route()` intercepts at the CDP network layer, catching XHR/fetch regardless of
Instagram's `window.fetch` patching; the doc_id distinguishes the record from the bucket.
**Alternative:** network-level blocking (firewall/proxy) — rejected (too broad, affects every
request, and looks like evasion tooling).

### D3. Capture the bucket response, then auto-download to temp

Read the bucket response (story items + signed URLs) and immediately `fetch()` every media URL
server-side into a per-run temp folder. **Why:** signed URLs expire; downloading at capture time
removes the expiry race, and the Save action becomes a local copy with no expiry concern.
**Alternative:** download-on-button — rejected (URLs may expire before the user clicks).

### D4. Visible-but-automatic browser

The run drives the existing visible Chromium; the user does not interact per story, but the
window is not hidden. **Why:** the user confirmed this; it matches the `browser-agent` spec and
is the least detectable. **Alternative:** headless — rejected (more detectable, departs from the
spec's visible-session invariant).

### D5. The FE story viewer owns the Save controls

A dashboard React screen renders the temp media with swipe navigation and Save / Save all
(top-right). **Why:** the user wants to view in our UI; it avoids mutating Instagram's DOM.
**Alternative:** inject a button into the viewer page — rejected (DOM injection is a larger,
more detectable footprint).

### D6. Data model: metadata in SQLite, media on disk

A `story_media` table (item id, author, media type, taken_at, temp path, saved path) plus the
media files on disk. **Why:** media files are large; SQLite stays the source of truth for
metadata and queries, not blobs.

### D7. Gating: global opt-in + per-run consent

A settings toggle (off by default) plus a per-run consent dialog restating the ban risk, in the
ADR 0013 disclosure style. **Why:** experimental feature; the user must opt in twice (once
globally, once per run).

## Risks / Trade-offs

- [Client retries the blocked mutation] → Block for the whole viewer session; the probe (D1)
  measures retry behavior before we commit.
- [Client errors / player breaks when the mutation is aborted] → The probe validates; a broken
  player fails the item (reported), never assumed successful.
- [Telemetry reports the failed mutation to Instagram] → The probe validates; residual risk is
  accepted and disclosed (experimental, at the user's own risk).
- [Account suspension / restriction] → Opt-in + consent + risk disclosure; human pacing;
  hard-stop on any challenge; no safe-volume claim anywhere.
- [Signed media URLs expire before download] → Auto-download at capture time (D3).
- [Video URLs are segmented (DASH/HLS) rather than a single file] → The probe validates; if
  segmented, the download step assembles segments (deferred to the Phase 0 outcome).
- [Non-followed public stories may not open via the ringed avatar] → The probe validates; a
  target with no reachable story is reported, never assumed.
- [Temp folder growth] → Per-run temp; the cleanup policy is an open question below.

## Migration Plan

- Additive only: a new `story_media` table (migration), a new agent method, new API endpoints,
  a new dashboard screen. No existing behavior changes.
- The feature is opt-in (off by default), so existing users are unaffected until they enable it.
- Rollback: disable the opt-in setting; the additive migration and endpoints are inert. No
  migration of existing snapshots / operations.

## Open Questions

- **Temp cleanup policy:** per-run temp is discarded when, exactly — on run end, on app
  restart, or on an explicit user "clear temp"? (The dashboard story-viewer needs the temp files
  while it is open, so cleanup must not race the viewer. Does not change the specs or the core
  approach.)
- **Global "save everything across all accounts":** deferred — per-account Save all only for
  now; revisit if the user wants it.