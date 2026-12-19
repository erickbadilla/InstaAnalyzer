# Design

> The decision this change implements is recorded in **ADR 0025** (accepted 2026-12-18). The
> Phase 0 probe (D1) PASSED the same day: the Direct read-receipt is a **GraphQL mutation** (not a
> WebSocket frame), it is **blockable** via `page.route()` structural abort, and the capture source
> is the **GraphQL response** — not the page document's SSR `data-sjs` (unlike story-viewing, ADR
> 0024). See feasibility §5.9 and the ADR addendum for the probe outcome.

## Context

See proposal.md — Why. The current state that shapes the approach:

- The agent (`packages/infrastructure/src/browser/playwright-agent.mjs`) already carries
  request-interception code from story-viewing (ADR 0024): `installStoryViewBlock(page)`
  registers a `page.route("**/api/graphql*")` handler before the viewer opens, aborts the
  view-record mutation matched **structurally**, accumulates an `aborted[]` list for honest
  reporting, and unrouts when the run ends. The DM feature reuses this shape — but the receipt
  channel is unknown.
- Story-viewing's capture source is the page document's SSR `data-sjs` blob (primary) with a
  GraphQL response as fallback (ADR 0024 addendum 2026-12-16). DM threads were ASSUMED to follow
  the same shape — the probe DISPROVED that: Direct messages arrive as a capturable GraphQL
  response, not in the page document (D3, probe-resolved).
- The browser is a visible Chromium in the user's own session (spec `browser-agent`); the
  dashboard is a separate React app. Doc_ids are live-Instagram facts and can change — they are
  probe-discovered, never hardcoded from memory.
- **The decisive unknown:** for stories the view-record is a GraphQL mutation (`viewSeenAt`).
  For Direct, the "Seen" receipt may ride a persistent WebSocket/MQTT channel instead — which
  `page.route()` (HTTP-only) cannot block. Playwright ≥1.49 offers `page.routeWebSocket()` (the
  repo pins 1.65), but frame-level MQTT blocking is more fragile and detectable. The probe
  decides which world we are in.

## Goals / Non-Goals

**Goals:**

- Validate the read-receipt block mechanism with a live probe before any feature code (hard gate).
- A visible-but-automatic agent run that blocks the read-receipt, captures recent messages, and
  renders them in a read-only dashboard viewer.
- Read-only inbox discovery (enumerate threads without opening them).
- Opt-in gating + per-run consent with ban-risk disclosure.

**Non-Goals:**

- Replying / sending messages (deferred — account-changing, separate feasibility wall).
- Full media download (playing videos in chat, downloading full images) — only the `xma`
  **preview thumbnail** is downloaded (D11); full media remains a future change.
- Loading older history (recent messages only; no scroll / pagination).
- Verifying suppression against the sender-side seen state at runtime (the feature reports the
  agent's block, never a confirmed fact).
- Headless / hidden browser operation.

## Decisions

### D1. Phase 0 live probe is a hard gate

No feature code until a throwaway probe (`job-tmp/dm-probe*.mjs`, gitignored — raw dumps removed
after, they carry message content) confirms, against the user's visible session:

1. **Receipt channel** — is the "Seen" receipt a GraphQL mutation, a WebSocket/MQTT frame, or
   both? Observe every `/api/graphql` POST (doc_id + structural vars) *and* every WebSocket frame
   (`page.on('websocket')` → `framessent`) while a thread opens.
2. **Blockability** — can the receipt be blocked? GraphQL → `page.route` structural abort.
   WebSocket → `page.routeWebSocket` frame drop, or is the whole connection the problem?
3. **No load side-effect** — does thread-loading itself mark the thread read, independent of the
   client receipt? If yes, blocking is moot and the feature is dead — stop here.
4. **Capture source** — are messages in the page document's SSR `data-sjs`, a GraphQL response,
   or DOM-only?
5. **Inbox discovery** — can `/direct/inbox/` enumerate threads (id, participant, preview, unread
   state) read-only, without opening a thread?
6. **Sender-side confirmation** — the user verifies from a second account that "Seen" did NOT fire
   (mirrors the story probe's author-side view-list check).

The probe is **read-only** — it sends nothing. Reply mechanics are NOT probed here (deferred).

**Why:** the mechanism is unproven and the receipt channel is the decisive unknown; if the receipt
is unblockable or load-marks-read, the approach changes (or the feature is abandoned) before we
invest. **Alternative:** build first, probe later — rejected (wasted work if the mechanism fails).

### D2. Read-receipt interception — mechanism follows the probe, matched STRUCTURALLY

If the receipt is a GraphQL mutation: reuse the story-viewing pattern — a `page.route` handler
registered before the thread opens, aborting the receipt POST matched **structurally** (never by
doc_id, which is unstable — ADR 0024 D2). If it rides a WebSocket: `page.routeWebSocket()` to drop
the receipt frame while forwarding others — more fragile and detectable, and the probe decides
whether it is viable at all. **Why:** structural matching survives doc_id churn; the mechanism
follows the probe's finding, not a prior assumption. **Alternative:** network-level blocking
(firewall/proxy) — rejected (too broad, affects every request, looks like evasion tooling).

### D3. Capture source — GraphQL response (probe-resolved; NOT page-document SSR)

The probe (D1.4) resolved this: Direct messages arrive as a **capturable GraphQL response**
(`get_slide_thread_nullable` → `slide_messages.edges`) — they do NOT ride the page document's SSR
`data-sjs` blob (unlike story-viewing, ADR 0024 addendum). The thread page document is a
client-rendered shell with obfuscated class names (no `data-testid` / `message` / `listitem`
hooks), so the GraphQL capture is the authoritative "messages loaded" signal. The capture is a
STRUCTURAL search (find any object carrying a messages array, depth-capped), never a fixed key
path. **Why:** the GraphQL response is what the user's own session already loaded (a read, not a
replication — it does not trip the request-authenticity layer); the structural search survives
shape drift. **Alternative (originally assumed):** page-document SSR primary with GraphQL
fallback — rejected by the probe (messages are not in the page document).

### D4. Visible-but-automatic browser

The run drives the existing visible Chromium; the user does not interact per thread, but the
window is not hidden. **Why:** matches the `browser-agent` spec and is the least detectable.
**Alternative:** headless — rejected (more detectable, departs from the visible-session invariant).

### D5. Read-only dashboard viewer (no reply controls)

A dashboard React screen renders captured messages grouped by thread (sender, text, timestamp).
v1 has NO reply / send / compose control. **Why:** reply is deferred (account-changing + the
authenticity wall); a read-only viewer keeps v1 inside the read-only interception carve-out.
**Alternative:** include reply now — rejected (deferred pending the probe).

### D6. Data model — messages in SQLite (text + media temp paths)

A `dm_messages` table (thread id, message id, sender, text, timestamp, captured_at — plus
`media_type` / `media_temp_path` / `media_title` for an `xma` preview). **Why:** DM text is small;
SQLite stays the source of truth for metadata and queries. Captures are SESSION-ONLY — the rows are
purged at startup (D8, amended 2026-12-19). A media row carries a LOCAL temp
path only — the signed fbcdn URL never reaches the database (D11).

### D7. Gating — global opt-in + per-run consent

A settings toggle (off by default) plus a per-run consent dialog restating the ban risk, in the
ADR 0013 disclosure style. Preparation and confirmation never open the browser or block a request.
**Why:** experimental feature; the user opts in twice (once globally, once per run).

### D8. Message retention — SESSION-ONLY (purged at startup), with a delete control

Captured messages are SESSION-ONLY: the `dm_messages` rows are purged at app startup alongside
the story-media purge and the temp-folder wipe (the story-media model), so a re-read never shows a
previous session's captures duplicated alongside the new one. WITHIN a session, re-reading a
thread UPDATES the existing rows by message identity (upsert on account + thread + message id —
the latest capture wins), so a re-read never duplicates either. A delete control removes a thread's
captures — a local-data management action, not gated by the opt-in, confirming before deleting —
for within-session management. **Why (amended 2026-12-19):** a live run surfaced the duplication
bug — persisted rows from a previous session re-appeared (and duplicated) when the thread was read
again after a restart; the user expects captured messages NOT to survive a restart, and re-reads
never to duplicate. Session-only
also aligns DM captures with story media (rows never outlive their session). **Alternative (the
original D8):** persist in SQLite so the chat viewer survives restart — rejected by live feedback
(the duplication it caused, and the user's expectation that captures die with the session).
Privacy note: DM content is sensitive — data files stay 0700/0600, and the startup purge bounds
accumulation (the delete control bounds it within a session).

### D9. Read-only inbox discovery

A separate agent method scans `/direct/inbox/` and enumerates threads (id, participant, preview,
unread state) WITHOUT opening a thread, marking anything read, or blocking any request. **Why:**
discovery must not trigger receipts; it mirrors story-tray-scan's read-only posture. The user
picks threads from the scan; only picked threads are opened during a run.

Each thread's preview is the OTHER participant's last message — never the logged-in user's own
(2026-12-19). The viewer is identified by a SET of known ids, because the LIVE mailbox's `users[]`
carries ONLY the OTHER participant (the viewer is NOT in it) and the preview nodes' `sender_fbid`
is the INTEROP messaging id (`viewer.interop_messaging_user_fbid`), NOT the user PK: the username
(read from the LIVE session — the nav bar's profile link, READ_SELF, the same identity source the
collect flow uses, authoritative even if the stored username went stale; falling back to the
account's stored Instagram username) matched case-insensitively against `users[]`, PLUS the
thread's `viewer_id`, `viewer.id`, and `viewer.interop_messaging_user_fbid` (ids normalized to
strings). The preview is the most-recent message whose `sender_fbid` is NOT in that set. (Username
matching ALONE never found the viewer live — the viewer is absent from `users[]` — so every preview
fell back to the most-recent message, the user's own: the live failure of 2026-12-19, fixed by the
viewer-id set.) When no id source matches (or all are absent), the preview falls back to the
most-recent message — never fabricate an identity. A thread whose only preview messages are the
user's own previews empty. Only the inbox preview is filtered; `readDMs` capture still records ALL
messages (the viewer shows the full conversation).

### D10. Sensitive content — message text never reaches logs

DM message text is sensitive. The agent's diagnostics — which for stories safely logged usernames
and `product_type` — must NOT log message bodies. Message content travels only to the dashboard
viewer and the local database. **Why:** stricter redaction than story-viewing; the secret scanner
and the agent's length-capped redaction treat message text as secret-adjacent.

### D11. Media display — server-side thumbnail download, session-only; tap-through link

Reel/GIF/link messages carry an `xma` rich-link preview (`content.xma.preview_image.url`, with
`xmaPreviewImage.url` as an alternate key, plus `header_title_text` and `target_url`). The agent
captures the preview URL + title and downloads the thumbnail **server-side** (Bun fetch, no browser)
into the per-run temp folder — the signed fbcdn URL never crosses the agent boundary (mirroring the
story-viewing downloader). The row carries a LOCAL temp path only. Media is **session-only**: the
temp files are purged at startup (like story media) — and the message rows themselves are too
(D8, amended 2026-12-19), so a capture never outlives its session. The viewer renders an
Instagram-style link-preview card (thumbnail + title); a message whose download failed shows a
placeholder.

The `target_url` (tap-through permalink) is captured too, but it is the thumbnail's opposite: a
PUBLIC Instagram permalink, so it MAY cross the agent boundary and PERSIST with the row. A host
guard stores it ONLY when it is an https instagram.com URL — a signed fbcdn URL or any other host
is rejected (never stored). The viewer renders the card as a link that opens the tap-through in a
new tab; a message without a safe tap-through renders a plain, non-clickable card.

A SECOND media shape surfaced on a live run (2026-12-19): GIFs/stickers sent from the GIF picker are
NOT `xma` link previews — they carry `content.animated_media` (an array) whose first item has
`attachment_webp_url` (the WebP), `preview_cdn_url` (a preview fallback), `attachment_mp4_url`,
`alt_text`, and `is_sticker`. The capture prefers the WebP (falling back to the preview) and uses
`alt_text` as the card title; there is no tap-through. The WebP is a SIGNED fbcdn URL downloaded
**server-side** exactly like the `xma` thumbnail (never crosses the agent boundary; session-only).
Before this, picker GIFs were invisible — the capture only looked at `content.xma`.

**Why:** signed URLs are secret-adjacent (the secret scanner); session-only media avoids persisting
expiring fbcdn bytes; the thumbnail card gives reel/GIF messages a recognizable preview without
full media download (deferred); the tap-through makes the card actionable (open the reel) without
downloading full media. **Alternatives:** persist media like text — rejected (signed URLs expire,
bytes accumulate, and it departs from the story-media temp model); render ONLY the tap-through link
(no thumbnail) — rejected (the preview card is the recognizable affordance); store the tap-through
unguarded — rejected (a signed fbcdn URL could slip in; the host guard keeps it a public permalink).

### D12. Emoji reactions — captured per item, riding the row, aggregated in the viewer

A reacted-to message carries `reactions` (an array); each item has `reaction` (the emoji),
`sender_fbid` (who reacted), `log_message_id`, and `reaction_timestamp_ms` (live shape 2026-12-19).
The capture records `{emoji, senderFbid}` per item — a reaction without a non-empty emoji is skipped
(never fabricated). Reactions are message metadata, so they ride the row (migration v10, a JSON
column — the operation-repo `payload` pattern): no separate storage, they live and die with the
capture (D8, amended 2026-12-19). They are NOT
sensitive like message text (D10): a reaction is an emoji + a user id, the same kind of identifier
the message sender already carries. The viewer aggregates them by emoji (a count when more than one
person reacted with it — the Instagram affordance).

**Why:** reactions are part of the message's content (they ride with the row, like the text); a JSON column
keeps them in one row (no join, cascade delete is automatic); aggregating by emoji in the viewer
matches Instagram's display without storing a derived count. **Alternatives:** a separate
`dm_message_reactions` table — rejected (more code for a small 1-to-many; the JSON column matches the
operation-repo precedent and keeps the row self-contained); store only an aggregated `{emoji, count}`
— rejected (loses the per-sender fidelity the probe captured); treat reactions as session-only media
— rejected (they are metadata, not expiring fbcdn bytes).

## Risks / Trade-offs

- [Receipt rides WebSocket, not GraphQL] → The probe (D1) decides; `routeWebSocket` frame-drop is
  the fallback but is more fragile/detectable. If unblockable, the feature is abandoned.
- [Thread-loading marks the thread read as a side effect] → The probe (D1.3) checks; if true the
  feature is dead — stop before investing.
- [Client retries the blocked receipt] → The probe measures retry behavior before we commit.
- [Client errors when the receipt is aborted] → The probe validates; a broken thread fails the
  item (reported), never assumed successful.
- [Telemetry reports the failed receipt to Instagram] → Residual risk accepted and disclosed
  (experimental, at the user's own risk).
- [Account suspension / restriction] → Opt-in + consent + risk disclosure; hard-stop on any
  challenge; no safe-volume claim anywhere.
- [Sender-side seen state is not readable at runtime] → Suppression is reported as the agent's
  best-effort block, never a confirmed fact (honest reporting).
- [Persisted DM content is sensitive] → 0700/0600 data files, loopback API, delete control, and
  no logging of message text (D10).
- [Probe needs a second account to confirm suppression] → The user provides one (mirrors the
  story probe's author-side confirmation).

## Migration Plan

- Additive only: a new `dm_messages` table (migration), new agent methods (inbox scan + `readDMs`),
  new API endpoints, a new dashboard screen, a new settings toggle. No existing behavior changes.
- The feature is opt-in (off by default), so existing users are unaffected until they enable it.
- Rollback: disable the opt-in setting; the additive migration and endpoints are inert.
- If the probe (D1) fails, the change is abandoned before any feature code — no migration lands.

## Open Questions

- **Reply mechanism (deferred):** if reply is ever pursued, a probe must answer whether an
  out-of-UI send trips the request-authenticity layer, and whether sending marks the thread read.
  Out of scope for this change.
- **Full media download (deferred):** the `xma` **preview thumbnail** is downloaded server-side and
  rendered as a link-preview card (D11). Downloading / playing full images and videos sent in chat
  remains a future change.