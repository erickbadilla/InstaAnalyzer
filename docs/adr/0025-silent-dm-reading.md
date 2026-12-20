# ADR 0025: Experimental silent DM reading via request interception

- **Status:** accepted
- **Date:** 2026-12-18

## Context

Instagram fires a "Seen" read receipt every time a user opens a Direct thread with unread
messages — the other participant sees the message was read, and there is no official incognito
DM viewing. The user wants to **read** Direct threads **without** firing the receipt.

Unlike story-viewing (ADR 0024), where the view-record was already proven to be a GraphQL
mutation, the Direct receipt channel was **unproven**: it could have ridden a persistent
WebSocket/MQTT channel, which `page.route()` (HTTP-only) cannot block. That was the decisive
unknown — the Phase 0 live probe (design D1) was a hard gate, and its outcome could abandon the
feature before any code landed.

This is an **experimental** feature. Blocking the receipt is a form of platform evasion that
Instagram may detect; the user accepts the account risk. It is opt-in, consented per run, and
disclosed as "at your own risk" — never presented as safe. DM message text is **sensitive**
content: it is never logged, and raw probe dumps live only in gitignored `job-tmp/` and are
deleted after review. Doc_ids are live-Instagram facts and can change; they are probe-discovered,
never hardcoded from memory.

## Decision

- **A new experimental capability `dm-reading`:** a visible-but-automatic browser run that, for
  each user-selected thread, opens it with the read-receipt mutations **blocked**, captures the
  recent messages, and renders them in a read-only dashboard viewer (no reply / send / compose
  control in v1). Read-only inbox discovery enumerates threads WITHOUT opening them.
- **Phase 0 live probe is a hard gate — and it PASSED (2026-12-18).** No feature code was written
  until a throwaway probe (`job-tmp/dm-probe.mjs`) confirmed, against the user's visible session:
  1. **Receipt channel = GraphQL, NOT WebSocket.** Opening a thread with unread messages fires two
     `/api/graphql` POSTs; every realtime WebSocket connection in the run sent **0 frames**.
  2. **Blockability CONFIRMED.** Both receipt mutations aborted via `page.route()`, with **zero
     client retries**, the thread still rendered, and messages were captured. Sender-side verdict:
     the second account confirmed "Seen" did **NOT** fire — the blocked mutations were the only
     read-marking path.
  3. **Thread-load marks read as a side effect.** The receipt fires when a thread with unread
     messages opens; an unblocked open fires it. The interception must therefore be active from
     the FIRST thread open.
  4. **Capture source = the GraphQL response** (`get_slide_thread_nullable` →
     `slide_messages.edges`), **NOT** the page document's SSR `data-sjs` — this DIFFERS from
     story-viewing (ADR 0024 addendum). The thread page document is a client-rendered shell with
     obfuscated class names (no `data-testid` / `message` / `listitem` hooks); the GraphQL capture
     is the authoritative "messages loaded" signal.
  5. **Inbox is enumerable READ-ONLY and receipt-free.** The thread list arrives via the
     `get_slide_mailbox_for_iris_subscription` GraphQL response → `threads_by_folder.edges` (NOT
     DOM `/direct/t/` links — 0 found). Loading the inbox fired zero receipt candidates.
- **Request interception via `page.route()`, matched STRUCTURALLY — never by doc_id.** The two
  receipt mutations (`xig_direct_item_seen_mutation_with_slide_messaging_response`,
  `xig_direct_mark_read_id_validation`) carry EXACTLY the variable pair `{data, metadata}` once
  `__relay_internal__*` relay flags are stripped — a distinctive signature. The nested `data`
  shape (`{item_id, message_id}` / `{message_id, message_timestamp_ms}`) is a deeper structural
  marker. **Gotcha that invalidated the first probe run:** the thread-messages query carries the
  relay flag `__relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider` whose NAME
  contains "Seen"/"ReadReceipts" — raw-substring markers matched it and aborted the MESSAGES
  QUERY (48×) instead of the receipt. Relay flags must be stripped before matching, and the
  messages query must never be flagged.
- **Gating: global opt-in + per-run consent.** A settings toggle (off by default) plus a per-run
  consent dialog restating the ban risk, in the ADR 0013 disclosure style. Preparation and
  confirmation never open the browser or block a request.
- **Honest suppression reporting.** The feature reports the receipt block as APPLIED by the agent
  (the mutations were aborted). It never claims suppression is externally verified — the
  sender-side seen state is not read at runtime, so suppression is the agent's best-effort block,
  not a confirmed fact.
- **Data model: messages in SQLite (text + media temp paths).** A `dm_messages` table (thread id,
  message id, sender, text, timestamp, captured_at — plus `media_type` / `media_temp_path` /
  `media_title` for an `xma` rich-link preview, and `media_target_url` for the tap-through
  permalink). Captures are SESSION-ONLY (amended 2026-12-19 — see the addendum): the rows are
  purged at startup alongside the temp media, so a re-read never duplicates a previous session's
  captures. The agent downloads the preview thumbnail server-side into the per-run temp folder
  (the signed fbcdn URL never crosses the agent boundary). The tap-through is a PUBLIC
  instagram.com permalink (host-guarded), so it rides the row. A per-thread delete control remains
  for within-session management (a local-data management action, not gated by the opt-in).
- **Sensitive content — message text never reaches logs.** The agent's diagnostics must NOT log
  message bodies; message content travels only to the dashboard viewer and the local database.
  Stricter redaction than story-viewing.
- **The carve-out is scoped and narrow.** This EXTENDS ADR 0024's request-interception carve-out
  to `dm-reading`. It occurs only for an opted-in, consented `dm-reading` run and intercepts no
  other request. It does NOT authorize stealth, fingerprint spoofing, proxy rotation, or challenge
  bypass; the Account-safety invariants are unchanged (no stealth / spoofing / proxies, hard-stop
  on any challenge, no auto-retry of a restricted request, loopback + token API).

## Alternatives considered

1. **Build first, probe later.** Rejected: the receipt channel was the decisive unknown — if it
   rode a WebSocket, `page.route()` could not block it and the approach would change after the
   investment. The Phase 0 gate de-risks before any feature code.
2. **WebSocket frame-drop (`page.routeWebSocket`).** Rejected by the probe: the receipt is not on
   the WebSocket (every realtime connection sent 0 frames). Frame-level MQTT blocking would also
   be more fragile and detectable.
3. **Network-level blocking (firewall / proxy).** Rejected: too broad — it would affect every
   request and look like evasion tooling, not a scoped feature.
4. **Match the receipt by hardcoded doc_id.** Rejected: doc_ids are live-Instagram facts and can
   change; structural matching (`{data, metadata}` after relay-flag stripping) cannot be defeated
   by a doc_id change. The first probe run's substring-marker failure proved raw matching is
   fragile in the other direction too.
5. **Page-document SSR extraction as the primary capture source (mirroring story-viewing).**
   Rejected by the probe: Direct messages do not ride the page document's `data-sjs` — they arrive
   as a capturable GraphQL response. The GraphQL response is the primary source.
6. **Reply / send controls in v1.** Rejected: reply is account-changing and hits the
   request-authenticity wall; deferred to a future change.
7. **Purge captured messages on startup (the story-media model).** Rejected: a chat viewer that
   empties on restart is surprising, and text is cheap to keep; a delete control bounds
   accumulation instead.

## Consequences

- The agent gains inbox-scan, receipt-interception, message-capture, and a `readDMs` method —
  reusing the story-viewing interception shape (`installStoryViewBlock` pattern) with a DM-specific
  structural match.
- The `browser-agent` safety posture is amended: the experimental request-interception carve-out
  (ADR 0024) now also covers `dm-reading`; the existing Account-safety invariants are unchanged.
- The feature is **opt-in (off by default)** — existing users are unaffected until they enable it.
  Rollback: disable the opt-in; the additive migration and endpoints are inert.
- **Account suspension / restriction is possible and is the user's.** The consent discloses the ban
  risk; there is no safe-volume claim anywhere. Telemetry still fires during a run — residual
  detection risk, accepted and disclosed.
- Suppression is reported as the agent's best-effort block, **never** as an externally verified
  fact.
- This does NOT extend the supervised account-changing chain (0008 → 0013 → 0014 → 0015 → 0023):
  dm-reading is read-only plus a local capture and *prevents* a read receipt rather than performing
  an account action. It extends the interception carve-out with a narrow, consented block.
- Captured DM content is sensitive: data files stay 0700/0600, the loopback API is token-gated,
  message text is never logged, and the startup purge bounds accumulation (the delete control
  bounds it within a session).

## Addendum (2026-12-18 — Phase 0 gate outcome)

The probe passed on thread `12345678901234567` (account `example.self`, visible session). Two
facts the probe surfaced are folded into the decisions above:

- **The first run was inconclusive** — its raw-substring receipt markers matched the messages
  query's relay flag (`IGDHideSeenWhenReadReceiptsOffGK…`) and aborted the MESSAGES QUERY (48×)
  instead of the receipt, so the receipt was never actually blocked. The fix — strip
  `__relay_internal__*` flags, then match the `{data, metadata}` pair — was verified against the
  captured data: it flags exactly the two receipt mutations and leaves all messages-query posts
  untouched.
- **The block test needs a fresh unread message.** The receipt fires only when a thread with
  unread messages opens, and an unblocked open marks the thread read — so a clean suppression test
  requires the interception active from the first thread open (`--block-only` run, fresh message
  from a second account). Result: both mutations aborted, zero retries, thread rendered, messages
  captured, sender-side "Seen" silent.

Raw probe dumps (which carried message text) were deleted after review; report metadata remains in
`job-tmp/dm-probe-out/report.json` (gitignored). Recorded in feasibility §5.9, the agent file-header
census, and the dm-reading spec delta.

## Addendum (2026-12-18 — media previews)

A post-probe shape diagnostic found that reel/GIF/link messages carry an `xma` rich-link preview
(`content.xma.preview_image.url`, alternate key `xmaPreviewImage.url`, plus `header_title_text`) —
there is NO `image_versions2` / `video_versions` / `gifv_versions` on these nodes. The viewer
renders them as Instagram-style link-preview cards (thumbnail + title); the thumbnail is downloaded
SERVER-SIDE (mirroring story-viewing) into the per-run temp folder, so the signed fbcdn URL never
crosses the agent boundary, and the media is session-only (purged at startup; the viewer degrades
to a placeholder). Full media download (playing videos, downloading full images) remains deferred.
Recorded as design D11 in the change; feasibility §5.9 and the agent file-header census carry the
same.

**Tap-through link (same session).** The `xma` node also carries `target_url` — the PUBLIC
`https://www.instagram.com/reel/…` permalink the card opens. Unlike the signed thumbnail, it MAY
cross the agent boundary and PERSIST with the row (migration v9 `media_target_url`), behind a host
guard that stores it ONLY when it is an https instagram.com URL (a signed fbcdn URL or any other
host is rejected, never stored). The viewer renders the preview card as a link that opens the
tap-through in a new tab; a message without a safe tap-through renders a plain, non-clickable card.
Recorded as design D11 (amended) in the change.

**GIF-picker GIFs/stickers — `animated_media` (2026-12-19).** A live run revealed a SECOND media
shape: a GIF sent from the picker is NOT an `xma` link preview — it carries `content.animated_media`
(an array) whose first item has `attachment_webp_url` (the WebP), `preview_cdn_url` (a preview
fallback), `attachment_mp4_url`, `alt_text`, and `is_sticker`. The capture prefers the WebP (falling
back to the preview) and uses `alt_text` as the card title; there is no tap-through. The WebP is a
SIGNED fbcdn URL downloaded SERVER-SIDE exactly like the `xma` thumbnail (never crosses the agent
boundary; session-only). Before this, picker GIFs were invisible (the capture only looked at
`content.xma`). Recorded as design D11 (amended) in the change; feasibility §5.9 and the agent
file-header census carry the same.

**Emoji reactions (2026-12-19).** A reacted-to message carries `reactions` (an array); each item has
`reaction` (the emoji), `sender_fbid` (who reacted), `log_message_id`, and `reaction_timestamp_ms`.
The capture records `{emoji, senderFbid}` per item (a reaction without a non-empty emoji is skipped —
never fabricated). Reactions are message metadata, so they ride the row (migration v10, a JSON
column — message metadata, not a separate store); they are not sensitive like message text (D10) — a user id, the
same kind the message sender already carries. The viewer aggregates them by emoji (a count when more
than one person reacted with it). Recorded as design D12 in the change; feasibility §5.9 and the
agent file-header census carry the same.

## Addendum (2026-12-19 — session-only retention)

A live run surfaced a duplication bug: messages captured in a previous session persisted (the
original D8 — text has no expiry, so it persisted) and showed alongside the new capture when the
thread was read again after an app restart. The user's expectation: captured messages SHALL NOT
survive a restart. **Decision (amends D8):** DM captures are SESSION-ONLY — the `dm_messages` rows
are purged at startup alongside the story-media purge and the temp-folder wipe (rows BEFORE the
folders, so a crash mid-cleanup can only orphan files, never leave phantom rows). WITHIN a session,
re-reading a thread UPDATES the existing rows by message identity (upsert on account + thread +
message id — the latest capture wins), so a re-read never duplicates either. The per-thread
delete control remains for within-session management. The original D8 rationale (a chat viewer that
empties on restart is surprising) was superseded by live feedback. Recorded as design D8 (amended)
in the change; the spec delta carries the "Session-only captured messages" + "Re-read dedup within
a session" requirements.

## Addendum (2026-12-19 — inbox preview excludes the user's own messages)

Live feedback: the Discover-threads preview showed the logged-in user's OWN last message. **Decision
(amends D9):** each thread's inbox preview is the OTHER participant's last message. The viewer is
identified by a SET of known ids, because a live shape census (2026-12-19) showed the mailbox's
`users[]` carries ONLY the OTHER participant (the viewer is NOT in it) and the preview nodes'
`sender_fbid` is the INTEROP messaging id (`viewer.interop_messaging_user_fbid`), NOT the user PK:
the username (read from the LIVE session — the nav bar's profile link, READ_SELF, the same identity
source the collect flow uses, authoritative even if the stored username went stale; falling back to
the account's stored Instagram username) matched case-insensitively against `users[]`, PLUS the
thread's `viewer_id`, `viewer.id`, and `viewer.interop_messaging_user_fbid` (ids normalized to
strings, since Instagram sends large ids as strings). The preview is the most-recent message whose
`sender_fbid` is NOT in that set. (Username matching ALONE never found the viewer live — the viewer
is absent from `users[]` — so every preview fell back to the most-recent message, the user's own:
the live failure, fixed by the viewer-id set.) When no id source matches (or all are absent), the
preview falls back to the most-recent message — never fabricate an identity; a thread whose only
preview messages are the user's own previews empty. Only the inbox preview is filtered — `readDMs`
capture still records ALL messages (the viewer shows the full conversation). Recorded as design D9
(amended) in the change; the spec delta carries the "Read-only inbox discovery" requirement +
scenario.

## Addendum (2026-12-19 — voice message audio)

A live shape diagnostic (2026-12-19, user's run) revealed a THIRD media shape: voice messages
carry `content.audio_attachments` (an array) whose first item has `attachment_cdn_url` (the audio
— a signed fbcdn URL), `waveform_data` (an array of amplitudes), and `playable_duration_ms`.
Before this, voice messages were invisible (the capture only looked at `content.xma` and
`content.animated_media`). The audio is downloaded SERVER-SIDE exactly like the `xma` thumbnail
and the `animated_media` WebP — the signed URL never crosses the agent boundary / DB / logs / API,
the row carries a local temp path only, and the media is session-only (purged at startup; a failed
download is silent). The waveform amplitudes and the playable duration are message metadata (like
reactions), so they ride the row (migration v11, `audio_waveform` JSON + `audio_duration_ms`);
the capture validates them (an array of finite numbers capped at 256 entries; a finite duration
≥ 0 — malformed/absent → null, never fabricated) and the repo re-validates on read. The viewer
renders an Instagram-style audio card: play/pause + waveform bars (height = amplitude / max,
progress fill, click-to-seek) + a duration label, backed by a hidden `<audio>` on the tokenized
local file URL (the `/:id/file` endpoint is unchanged — the extension derivation learned the
audio content-types); a neutral waveform placeholder when the capture carried no usable
amplitudes (the card still plays; the duration falls back to the audio element's own metadata).
Recorded in the change `add-dm-voice-audio` (design D1–D6); feasibility §5.9 and the agent
file-header census carry the same.