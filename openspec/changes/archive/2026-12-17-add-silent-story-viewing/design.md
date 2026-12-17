# Design

> The decision this change implements is recorded as **ADR 0024**
> (`docs/adr/0024-silent-story-viewing.md`); the Phase 0 probe gate (D1) passed 2026-12-15/16.

## Context

See proposal.md — Why. The current state that shapes the approach:

- The agent (`packages/infrastructure/src/browser/playwright-agent.mjs`) today only navigates,
  reads the DOM, and trusted-clicks. It has **no request-interception code** — `page.route` /
  `intercept` appear nowhere in it.
- The 2026-12-07 live probes (feasibility §5.8; probe scripts in `job-tmp/story-probe*.mjs`,
  gitignored — raw output dumps removed 2026-12-16, they carried signed fbcdn URLs) captured the
  exact request chain: the story-items bucket query (doc_id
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

### D2. Request interception via `page.route()`, matched STRUCTURALLY — never by doc_id

Register a route handler before opening the viewer; abort POSTs to `/api/graphql` whose body
carries the record mutation's `viewSeenAt` variable; let the bucket query (matched on its
`reel_ids_arr` marker) through. **Why:** `page.route()` intercepts at the CDP network layer,
catching XHR/fetch regardless of Instagram's `window.fetch` patching. Structural matching, not
doc_id: probe v9 proved the bucket query's doc_id is UNSTABLE across runs
(`39989351314045574` → `29740604962242354` → `29794010376906065`), so a hardcoded doc_id would
silently break the capture; the record mutation's doc_id (`26234228992942885`) was stable, but
structural matching is the robust pattern for both. (This supersedes the original doc_id-matching
sketch — see ADR 0024.) **Alternative:** network-level blocking (firewall/proxy) — rejected (too
broad, affects every request, and looks like evasion tooling).

### D3. Capture the story items, then auto-download to temp

Capture the story items (signed URLs included) and immediately `fetch()` every media URL
server-side into a per-run temp folder. **Why:** signed URLs expire; downloading at capture time
removes the expiry race, and the Save action becomes a local copy with no expiry concern.
**Alternative:** download-on-button — rejected (URLs may expire before the user clicks).
**Amended 2026-12-16 (probe v10):** the capture SOURCE is the story-viewer page document's SSR
`data-sjs` blob (primary) with the GraphQL bucket response as fallback — see D10.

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

### D8. Temp storage + cleanup (settled during task 3.2; refined 2026-12-16)

Per-run temp folders live under the app data directory (`<dataDir>/story-temp/<runId>/`, mode
0700). **Cleanup policy:** captured story media is SESSION-only — the dashboard story-viewer
renders the temp files, so cleanup must not race the viewer. On **app startup**, the stale
`story-temp/` folders from previous sessions are removed AND the `story_media` rows are purged
alongside them: the rows are the session's record of that temp media, so they must not outlive
the files — otherwise the viewer would show phantom authors/items whose media is gone (the bug
this refinement fixes). Rows are deleted BEFORE the folders, so a crash mid-cleanup can only
orphan files (cleaned at the next startup), never leave phantom rows. **Save is a copy, never a
move**, so saved items are the user's own files (outside the temp root) and are independent of
the cleanup. **Why:** startup cleanup never races an open viewer (none is open at startup) and
bounds disk without an unbounded accumulate-forever policy; the user saves what they want to keep
during the session. An explicit "clear temp" control can be added later if disk growth becomes a
concern.

### D9. Disclosure-interstitial click-through (settled during task 3.4, 2026-12-16)

Instagram intermittently (A/B rollout) shows a disclosure interstitial inside the viewer —
"View as <viewer>?" + "<author> will be able to see that you viewed their story." + a single
"View story" button — and for some authors the story-items bucket (and the record mutation)
only fire AFTER that button is clicked. The agent clicks through it while waiting for the
bucket: a bounded poll, a trusted mouse click at the button's measured centre, and a SEMANTIC
exact-label match ("View story" / "Ver historia") — the interstitial is intermittent, so its
exact DOM was not probed and the matcher must survive DOM variation. **Why:** without the
click-through those runs report no media captured — the interstitial is the gate, not a
failure of the block. The click is a read-gesture-equivalent act (it changes nothing on the
account), so it does not cross the account-changing boundary; it is disclosed in the item
result message.

### D10. Page-document capture is primary; the GraphQL bucket is the fallback (probe v10, 2026-12-16)

The live story-items bucket no longer arrives as a capturable `/api/graphql` response — it rides
the story-viewer PAGE DOCUMENT's SSR `data-sjs` script blob (a ServerJS `require` call nesting
`…__bbox.result.data.xdt_api__v1__feed__reels_media.reels_media[].items[]`, the same reel shape).
The old `reel_ids_arr` GraphQL fast path never resolved — a live run downloaded 0 items. The agent
therefore reads the page document (`page.content()`) and extracts the items from its `data-sjs`
blobs as the PRIMARY source; the GraphQL bucket capture (D2/D3) is kept as a FALLBACK for any
shape that still delivers it. Extraction is STRUCTURAL (find any object carrying a `reels_media`
array, depth-capped), never a fixed key path — the ServerJS nesting depth varies with the module
layout. Two red herrings in the same blob are never resolved on: `timeline_connection` (home-feed
clips, a different user) and `reels_tray` (author avatars only). **Why:** the fixture tests cover
both paths (the "pagebucket" target serves the page-document shape and never fires the bucket
query); keeping the fallback costs nothing and survives a future shape change. **Alternative:**
page-document only — rejected (the fallback is free insurance against another live change).

### D11. The save folder comes from a SERVER-side native dialog (settled during review, 2026-12-16)

The save modal prompts for the destination with the platform's native "choose folder" dialog,
opened by the SERVER (`POST /api/story-media/pick-folder` spawns `osascript` / PowerShell
`FolderBrowserDialog` / `zenity` / `kdialog`), not a typed path. **Why:** the dashboard opens in
the user's DEFAULT browser, which may be any of them — the web-native File System Access API
(`showDirectoryPicker`) is Chromium-only AND exposes no absolute path (the sandbox hides it), so
it could neither guarantee a picker nor record `savedPath`. A server-side dialog works in every
browser and returns the real path the save endpoint re-validates. The request blocks while the
dialog is open (the user is looking at it); the prompt is a server-side constant (no user input
reaches the spawned tool). A missing/failing dialog tool is a 503 and the UI reveals a typed-path
input, so the user is never dead-ended. **Alternative:** File System Access API — rejected
(Chromium-only, no absolute path).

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
- [Video URLs are segmented (DASH/HLS) rather than a single file] → Resolved by the Phase 0
  probe (v9): the bucket's `video_versions[]` URL is a single downloadable file — the probe
  fetched it server-side cleanly; no segment assembly needed.
- [Non-followed public stories may not open via the ringed avatar] → The probe validates; a
  target with no reachable story is reported, never assumed.
- [Disclosure interstitial gates the bucket for some authors] → Click-through (D9); runs
  without the interstitial are unaffected (the click-through is a no-op).
- [Temp folder growth] → Per-run temp; the cleanup policy is an open question below.

## Migration Plan

- Additive only: a new `story_media` table (migration), a new agent method, new API endpoints,
  a new dashboard screen. No existing behavior changes.
- The feature is opt-in (off by default), so existing users are unaffected until they enable it.
- Rollback: disable the opt-in setting; the additive migration and endpoints are inert. No
  migration of existing snapshots / operations.

## Open Questions

- **Global "save everything across all accounts":** deferred — per-account Save all only for
  now; revisit if the user wants it.

(The temp-cleanup open question is settled as decision **D8** above.)