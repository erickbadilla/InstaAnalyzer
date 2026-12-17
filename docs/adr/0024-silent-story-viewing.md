# ADR 0024: Experimental silent story viewing via request interception

- **Status:** accepted
- **Date:** 2026-12-15

## Context

Instagram records a view every time a user opens someone's story — the author sees who viewed
it, and there is no official incognito mode. The 2026-12-07 live investigation (feasibility
§5.8) proved the view-receipt is a player-driven GraphQL mutation (an `xhr` POST to
`/api/graphql`) fired ~300 ms after the story-items bucket query, **per story item**, and that
the bucket is unreachable outside the mounted player: replicating the query trips Instagram's
request-authenticity layer (replayed one-time nonce → app-shell HTML; nonce stripped → session
error 1357004), and getting past that would mean reverse-engineering their anti-bot nonce
minting = stealth, which is forbidden (spec `browser-agent`). The user wants to view followers'
stories **without** triggering the receipt, and to **download** the story media while doing so.

This is an **experimental** feature. Blocking the receipt is a form of platform evasion that
Instagram may detect; the user accepts the account risk. It is opt-in, consented per run, and
disclosed as "at your own risk" — never presented as safe. The agent today only navigates, reads
the DOM, and trusted-clicks — it has **no request-interception code**. Doc_ids are
live-Instagram facts and can change; they are probe-discovered, never hardcoded from memory.

## Decision

- **A new experimental capability `story-viewing`:** a visible-but-automatic browser run that,
  for each user-selected target, opens the story viewer with the view-record mutation
  **blocked**, captures the story-items bucket, and **auto-downloads every item to a per-run
  temp folder** immediately (before the signed media URLs expire). The dashboard gains a
  story-viewer screen (swipe + Save / Save all, top-right) rendering the temp media.
- **Request interception via `page.route()`, matched STRUCTURALLY — never by doc_id.** A route
  handler registered before the viewer opens aborts POSTs to `/api/graphql` whose body carries
  the record mutation's `viewSeenAt` variable; the bucket query (matched on its `reel_ids_arr`
  marker) is let through. **Why structural:** probe v9 proved the bucket query's doc_id is
  UNSTABLE across runs (`39989351314045574` → `29740604962242354` → `29794010376906065`), so a
  hardcoded doc_id would silently break the capture; the record mutation's doc_id
  (`26234228992942885`) was stable across all runs, but structural matching is the robust
  pattern for both. `page.route()` intercepts at the CDP network layer, catching XHR/fetch
  regardless of Instagram's `window.fetch` patching.
- **Phase 0 live probe is a hard gate — and it PASSED (probe v9, 2026-12-15/16).** No feature
  code was written until a throwaway probe (`job-tmp/story-probe9.mjs`) confirmed: the block
  suppresses the view (the author-side view list stayed empty, user-confirmed on a NON-FOLLOWED
  public account; the viewer-side seen-state stayed unseen — the red ring persisted), the client
  did NOT retry the aborted mutation (one abort per item), the player did NOT break (video
  played to completion, no error UI), media downloaded cleanly server-side (image + video), and
  non-followed public stories open via the ringed avatar. `graph.instagram.com/
  logging_client_events` telemetry still fires — a residual detection risk, accepted and
  disclosed.
- **Auto-download at capture time.** Signed media URLs expire; downloading at capture time
  removes the expiry race, and the Save action becomes a local copy with no expiry concern.
- **Data model: metadata in SQLite, media on disk.** A `story_media` table (item id, author,
  media type, taken_at, temp path, saved path) plus the media files on disk — SQLite stays the
  source of truth for metadata and queries, not blobs.
- **Gating: global opt-in + per-run consent.** A settings toggle (off by default) plus a
  per-run consent dialog restating the ban risk, in the ADR 0013 disclosure style. The user
  opts in twice (once globally, once per run). Preparation and confirmation never open the
  browser or block a request.
- **Honest suppression reporting.** The feature reports the view-record block as APPLIED by the
  agent (the mutation was aborted). It never claims the view is externally verified as
  suppressed — the author-side view list is not read, so suppression is the agent's best-effort
  block, not a confirmed fact.
- **The carve-out is scoped and narrow.** This is the first request-interception behavior in the
  agent. It occurs only for an opted-in, consented `story-viewing` run and intercepts no other
  request. It does NOT authorize stealth, fingerprint spoofing, proxy rotation, or challenge
  bypass; the Account-safety invariants are unchanged (no stealth / spoofing / proxies, hard-stop
  on any challenge, no auto-retry of a restricted request, loopback + token API).

## Alternatives considered

1. **Build first, probe later.** Rejected: the mechanism was unproven; if the client retried
   aggressively or playback broke, the approach would change after the investment. The Phase 0
   gate de-risks before any feature code.
2. **Network-level blocking (firewall / proxy).** Rejected: too broad — it would affect every
   request and look like evasion tooling, not a scoped feature.
3. **Download-on-button (defer the download to the Save click).** Rejected: the signed URLs may
   expire before the user clicks; auto-download at capture time removes the expiry race.
4. **Headless / hidden browser.** Rejected: more detectable, and it departs from the
   `browser-agent` spec's visible-session invariant. The run is automatic but the window is not
   hidden.
5. **Inject a Save button into Instagram's viewer page.** Rejected: DOM injection is a larger,
   more detectable footprint. The Save controls live in our dashboard.
6. **Match the record / bucket by hardcoded doc_id.** Rejected: probe v9 proved the bucket
   doc_id is unstable across runs; structural matching (`viewSeenAt` / `reel_ids_arr`) cannot be
   defeated by a doc_id change.
7. **Store media blobs in SQLite.** Rejected: media files are large; SQLite stays the source of
   truth for metadata, media lives on disk.

## Consequences

- The agent gains its **first request-interception code** (`page.route`), bucket-response
  capture, temp download, and a `viewStories` method.
- The `browser-agent` safety posture is amended with an **experimental request-interception
  carve-out** (spec `browser-agent`); the existing Account-safety invariants are unchanged.
- The feature is **opt-in (off by default)** — existing users are unaffected until they enable
  it. Rollback: disable the opt-in; the additive migration and endpoints are inert.
- **Account suspension / restriction is possible and is the user's.** The consent discloses the
  ban risk; there is no safe-volume claim anywhere. Telemetry (`logging_client_events`) still
  fires during a run — residual detection risk, accepted and disclosed.
- Suppression is reported as the agent's best-effort block, **never** as an externally verified
  fact.
- This does NOT extend the supervised account-changing chain (0008 → 0013 → 0014 → 0015 →
  0023): story-viewing is read-only plus a local download and *prevents* a view record rather
  than performing an account action. It amends the browser boundary with a narrow, consented
  interception carve-out.

## Addendum (2026-12-15 — Phase 0 gate outcome)

The Phase 0 probe (v9) passed on both a followed account (`example.followed`: image + video, the video
played to completion, readyState 4, no error) and a NON-FOLLOWED public account
(`example.public`: image story, author-side view list confirmed empty by the user). Two
facts the probe surfaced are folded into the decisions above: the bucket doc_id instability
(structural matching is mandatory), and a content-type variance — one run's story image came
back as `image/webp`, not `image/jpeg`, so the save step must derive the file extension from the
actual content-type, never assume jpeg.

## Addendum (2026-12-16 — capture source moved into the page document, probe v10)

The interception decision above is UNCHANGED — the view-record block still works (structural
`viewSeenAt` match, `page.route()` abort). What changed is the CAPTURE SOURCE: the live
story-items bucket no longer arrives as a capturable `/api/graphql` response — it rides the
story-viewer PAGE DOCUMENT's SSR `data-sjs` script blob (a ServerJS `require` call nesting
`…__bbox.result.data.xdt_api__v1__feed__reels_media.reels_media[].items[]`, the same reel shape).
The `reel_ids_arr` GraphQL fast path never resolved — a live run downloaded 0 items. The agent
now reads the page document and extracts the items from its `data-sjs` blobs as the PRIMARY
source (structural `reels_media` search, depth-capped — never a fixed key path); the GraphQL
bucket capture is kept as a FALLBACK. Two red herrings in the same blob are never resolved on:
`timeline_connection` (home-feed clips, a different user) and `reels_tray` (author avatars only).
This does NOT touch the safety posture: the interception carve-out is unchanged, and page-HTML
extraction is a read of the document the user's own session already loaded. Recorded in design
D3/D10, feasibility §5.8, the agent file-header census, and the story-viewing spec delta.
