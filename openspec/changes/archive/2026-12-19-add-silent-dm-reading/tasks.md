# Tasks

## 1. Phase 0 — live probe (hard gate)

- [x] 1.1 Write `job-tmp/dm-probe*.mjs` (throwaway, gitignored): open a real Direct thread while
  logging every `/api/graphql` POST (doc_id + structural vars) and every WebSocket frame
  (`page.on('websocket')` → `framessent`), capture the thread page document, and enumerate
  `/direct/inbox/` read-only. Verify: the script runs and writes a report to
  `job-tmp/dm-probe-out/`.
- [x] 1.2 The user runs the probe against their logged-in session; review the report. Verify: the
  receipt channel (GraphQL / WebSocket / both) is identified, the receipt is blockable,
  thread-loading does NOT mark the thread read as a side effect, the message capture source is
  identified, and the inbox is enumerable read-only. If any of these fails, STOP and revisit the
  approach (design D1) — or abandon the change — before any feature code.
  **Outcome (2026-12-18, thread 12345678901234567, `--block-only` run):** receipt channel =
  GraphQL ONLY (all 11 WS connections `sent: 0`); the receipt is TWO mutations —
  `xig_direct_item_seen_mutation_with_slide_messaging_response` (`data={item_id,message_id}`) and
  `xig_direct_mark_read_id_validation` (`data={message_id,message_timestamp_ms}`) — matched
  structurally on the `{data, metadata}` var pair (relay flags stripped), never doc_id.
  BLOCKABILITY CONFIRMED: both aborted in P3, zero client retries, thread rendered, messages
  captured. Capture source = GraphQL response (`get_slide_thread_nullable` → `slide_messages.edges`),
  NOT SSR data-sjs. Inbox enumerable read-only via `get_slide_mailbox_for_iris_subscription` →
  `threads_by_folder.edges` (80 threads, `receiptCandidates=0` — discovery is receipt-free).
  Sender-side "Seen" verdict: CONFIRMED SILENT (1.3).
- [x] 1.3 The user confirms from a second account that "Seen" did NOT fire during the probe.
  Verify: the sender-side check is recorded in the report.
  **Verdict (2026-12-18):** the user confirmed from the second account that "Seen" did NOT fire
  on the message sent before the `--block-only` run — the blocked receipt mutations were the only
  read-marking path. Phase 0 gate PASSED; feature code may proceed.
- [x] 1.4 Record the probe outcome in `docs/feasibility/instagram-capabilities.md` (a new DM
  section) and the `playwright-agent.mjs` file header. Verify: both carry the dated outcome.
  **Done (2026-12-18):** feasibility matrix row (p) + new §5.9 (Direct threads — inbox, thread
  load, and the "Seen" read-receipt mechanics); `playwright-agent.mjs` header bullet
  "DIRECT READ-RECEIPT MECHANICS (dm-probe, 2026-12-18)".

## 2. Decision record — ADR 0025

- [x] 2.1 Write `docs/adr/0025-silent-dm-reading.md` (decision, risks, the interception
  carve-out extension to `dm-reading`, the Phase 0 gate + outcome) and add it to the
  `docs/adr/README.md` index. Verify: the ADR exists, is linked from the index, and is referenced
  from `design.md`.
  **Done (2026-12-18):** ADR 0025 written (accepted; Phase 0 gate outcome folded in); index row
  added + carve-out paragraph extended; design.md header references ADR 0025. Design artifacts
  reconciled with the probe outcome: D3 (capture source = GraphQL response, NOT page-document
  SSR), the dm-reading spec delta's capture requirement, and task 3.3 updated to match.

## 3. Agent — inbox discovery, interception, capture

- [x] 3.1 Add the read-only inbox-scan method to
  `packages/infrastructure/src/browser/playwright-agent.mjs`: enumerate `/direct/inbox/` threads
  (id, participant, preview, unread state) without opening a thread or blocking any request.
  Verify: a fixture test drives the scan against a local inbox fixture.
  **Done (2026-12-18):** `scanDMInbox` (agent) + `captureDMInbox` (passive mailbox-response
  capture — NO interception, discovery is receipt-free) + session/port methods
  (`DMInboxScanOptions`/`DMInboxScanResult`). Fixture test `dm-reading.test.ts` drives it against
  a local mailbox fixture (`threads_by_folder.edges`): 2 threads extracted, `serverReceiptHits=0`.
- [x] 3.2 Add the read-receipt interception handler — mechanism per the Phase 0 probe (a
  `page.route` structural abort if GraphQL, or `page.routeWebSocket` frame-drop if WebSocket;
  never doc_id). Verify: the match/abort logic is unit-tested against the captured request shape;
  the live behavior is the Phase 0 probe's (1.2).
  **Done (2026-12-18):** `installDMReceiptBlock` (agent, mirrors `installStoryViewBlock`) +
  `dm-interception.ts` (structural `{data, metadata}` match, relay flags stripped — never doc_id).
  Unit tests `dm-interception.test.ts` 21/21 (incl. the relay-flag gotcha: the messages query is
  NEVER flagged). Fixture test confirms the receipt is aborted and never reaches the server.
- [x] 3.3 Add message capture: GraphQL response capture (the thread messages query →
  `slide_messages.edges`; probe-resolved — messages do NOT ride the page document's SSR `data-sjs`,
  ADR 0025), structural search, depth-capped. Verify: a unit test confirms messages are extracted
  from the captured shape, and message text is NEVER logged (design D10).
  **Done (2026-12-18):** `captureDMThreadMessages` (agent — passive response capture, filtered to
  `threadId ==` the thread being read) + `dm-capture.ts` (`extractDMMessages`/`extractDMThreads`,
  structural depth-capped search). Unit tests `dm-capture.test.ts` 19/19. Message text crosses the
  agent boundary for the local DB + dashboard ONLY — never logged (D10).
- [x] 3.4 Add the `readDMs` method (orchestrate: open thread with interception → capture → report
  the block as applied, never as externally verified). Verify: a fixture test drives the flow
  end-to-end against a local thread fixture.
  **Done (2026-12-18):** `readDMs` (agent — install block + capture BEFORE the thread opens, the
  receipt fires on open) + session/port methods (`DMReadOptions`/`DMReadResult`). Fixture test
  `dm-reading.test.ts`: thread opened, 2 messages captured, `blockApplied=true`,
  `abortedCount>=1`, `serverReceiptHits=0`, honest message (counts only — never message text).

## 4. Domain + database — dm_messages

- [x] 4.1 Add `dm_messages` domain entities (`packages/domain/src/`) and a migration
  (`packages/infrastructure/src/database/migrations.ts`) for the messages table (thread id,
  message id, sender, text, timestamp, captured_at) plus a `deleteByThread` repository method.
  Verify: the migration applies and a repository test round-trips a record and deletes by thread.
  **Done (2026-12-18):** `DmMessage` entity + `createDmMessage` (empty thread/message id throws —
  identity never fabricated); migration v7 `dm_messages` (+2 indexes); `DmMessageRepository` port +
  `SqliteDmMessageRepository` (create/listByThread/listByAccount/deleteByThread/deleteByAccount),
  wired into `DatabaseContext.dmMessages`. `database.test.ts`: schema v7 + 4 repo tests — 32/32.

## 5. Application — use case + gating

- [x] 5.1 Add the dm-reading use case (`packages/application/src/use-cases/`): thread selection
  from the inbox scan, the global opt-in gate (off by default), per-run consent, orchestration of
  the agent run, and `deleteCaptured` (removes rows; NOT gated by the opt-in). Verify: unit tests
  cover the gate, consent, selection, and delete.
  **Done (2026-12-18):** `DmReadingUseCase` (isOptedIn/setOptIn/scanInbox/prepare/execute/
  deleteCaptured) + `DM_READING_OPT_IN_KEY`/`DM_READING_CONSENT_MESSAGE` (ADR 0013 disclosure
  style); error codes `DM_READING_NOT_ENABLED`/`DM_READING_CONSENT_REQUIRED` (both 409 in the API
  error plugin); `MemoryDmMessageRepository` fake. Unit tests `dm-reading.test.ts` 20/20 (gate,
  consent, selection, inbox discovery, orchestration + challenge hard-stop, delete).

## 6. API — endpoints

- [x] 6.1 Add the inbox-scan, prepare-run, execute-run, list-messages, and
  `DELETE /api/dm-messages` endpoints (`apps/api/src/modules/`), loopback + token-gated per
  `api-security`. Verify: integration tests cover each endpoint, with path traversal rejected on
  delete.
  **Done (2026-12-18):** `dm-reading.ts` module (opt-in GET/POST, inbox-scan, prepare, execute) +
  `dm-messages.ts` module (list GET all/per-thread, DELETE all/per-thread). Schemas added; DM port
  inner arrays made mutable (Elysia response types). Delete rejects a `..` threadId segment
  (`INVALID_DM_THREAD_ID`, 400 — defensive; DM text has no temp files). Integration tests in
  `app.test.ts` cover every endpoint + the gate + consent + hard-stop + traversal + token-gating;
  schema-version health test bumped to 7. Full suite 770/770.

## 7. Dashboard — DM viewer + opt-in

- [x] 7.1 Add the read-only DM viewer screen (`apps/dashboard/src/screens/`): render captured
  messages grouped by thread (sender, text, timestamp) with NO reply / send / compose control.
  Verify: a component test covers the per-thread rendering and the absence of reply controls.
  **Done (2026-12-18):** `DirectMessages.tsx` screen — inbox-scan card (read-only discovery,
  thread selection with title/participants labels + unread/group badges) → prepare → consent →
  execute; viewer groups captured messages per thread (ARIA tabs, label from scanned metadata
  falling back to threadId) with sender/text/timestamp (null → "no timestamp"). No reply/send/
  compose control anywhere (v1 text-only). Route `#/direct-messages` + nav item; `.dm-*` styles.
  Component test `dm-viewer.test.tsx` 10/10 (per-thread tabs, metadata labels, read-only
  assertions).
- [x] 7.2 Add the global opt-in setting + per-run consent dialog (ban-risk disclosure, ADR 0013
  style) and a per-thread Delete control with a confirm dialog; i18n (en + es). Verify: component
  tests cover the opt-in gate, the consent dialog, and delete (per-thread, cancel).
  **Done (2026-12-18):** opt-in gate card (off by default, `consent-danger` disclosure) + Settings
  card (`set.dmReading*`); consent dialog shows the server's `consentMessage` verbatim (execute
  only on confirm, cancel never executes); per-thread + delete-all with confirm dialogs (counts
  stated, "cannot be undone"). i18n `dm.*` + `set.dmReading*` in en + es. Tests cover the gate,
  consent (confirm + cancel), delete per-thread + all + cancel.

## 8. Integration — gate + doc-sync

- [x] 8.1 Run the full gate from the repo root (`bun install && bun run typecheck && bun run lint
  && bun test && bun run build`). Verify: all pass.
  **Done (2026-12-18):** all pass — typecheck + lint clean (lint's `"type": "module"` warning is
  pre-existing), `bun test` 780/780 (770 + the 10 new dm-viewer component tests), dashboard build
  ok.
- [x] 8.2 Run the `doc-sync` skill. Verify: the docs agree with the code.
  **Done (2026-12-18):** security review §16 (DM-reading interception properties) + risk-table row
  + automated-coverage block + gate line (780); architecture ERD `dm_messages` entity + data-model
  note + account-delete cascade; AGENTS.md pending module row (linked to this change) + D10
  security invariant + DM gotcha; root README feature bullet + ADR count (25) + test count (780).
  ADR 0025 / feasibility §5.9 / agent header were already synced in tasks 1.4 + 2.1.
  `bunx openspec validate --all --strict` 18/18; frozen `docs/spec.md` untouched.

## 9. Media display (xma preview thumbnails)

- [x] 9.1 Capture the `xma` preview media (thumbnail URL + card title) from message nodes.
  Verify: unit tests cover `preview_image.url` / `xmaPreviewImage.url` extraction, a minimal xma
  node (no preview → null URL), and an empty title.
  **Done (2026-12-18):** `mediaOf`/`previewUrlOf` (dm-capture.ts) + `CapturedDMMessage.mediaUrl`/
  `mediaTitle`. Unit tests `dm-capture.test.ts` (xma extraction, alternate key, minimal node, empty
  title, no-xma → null).
- [x] 9.2 Download the preview thumbnail SERVER-SIDE to the per-run temp folder (the signed fbcdn
  URL never crosses the agent boundary). Verify: a local-server test confirms the thumbnail lands
  in temp with the expected name; failures are silent; a text-only thread creates no folder.
  **Done (2026-12-18):** `downloadDMPreviews` (dm-capture.ts, mirrors the story downloader) +
  agent `readDMs` downloads + transforms to `finalMessages` (mediaType/mediaTempPath/mediaTitle).
  Local-server tests `dm-capture.test.ts` (success, silent failure, no folder, maxBytes).
- [x] 9.3 Persist the media temp path (migration v8) + serve the thumbnail via a loopback endpoint.
  Verify: the migration applies; the file endpoint serves real bytes, rejects path traversal, and
  404s when the file is gone / the message has no media.
  **Done (2026-12-18):** migration v8 `dm_messages_media` (media_type/media_temp_path/media_title);
  `DmMessageRepository.getById`; `GET /api/dm-messages/:id/file` (resolveUnderRoot, 404/403). API
  tests `app.test.ts` (serve, traversal, gone, text-only, token-gating).
- [x] 9.4 Render media as Instagram-style link-preview cards in the viewer (thumbnail + title),
  degrading to a placeholder when the session-only temp file is gone. Verify: i18n (en + es).
  **Done (2026-12-18):** `DmMediaCard` (DirectMessages.tsx) + `.dm-media-card` styles +
  `dm.mediaCard`/`dm.mediaUnavailable` i18n (en + es).
- [x] 9.5 Re-run the full gate with the media code. Verify: all pass.
  **Done (2026-12-18):** typecheck + lint clean; `bun test` 807/807; dashboard build ok.

## 10. Tap-through link (clickable preview card)

- [x] 10.1 Capture the `xma` tap-through permalink (`target_url`) behind a host guard — store it
  ONLY when it is an https instagram.com URL (a signed fbcdn URL or other host is never stored).
  Verify: unit tests cover a safe permalink (kept), a signed fbcdn / external / lookalike host
  (rejected), a non-https + malformed URL (rejected), and a missing `target_url` (null).
  **Done (2026-12-18):** `safeTargetUrl` + `mediaOf` (dm-capture.ts) + `CapturedDMMessage.
  mediaTargetUrl`. Unit tests `dm-capture.test.ts` (safe permalink, fbcdn/external/lookalike
  rejected, non-https/malformed rejected, missing → null).
- [x] 10.2 Persist the tap-through link (migration v9 `media_target_url`) through the domain, port,
  repo, use case, agent, and API schema. Verify: the migration applies (schema v9); the message list
  returns `mediaTargetUrl`.
  **Done (2026-12-18):** migration v9 `dm_messages_target_url`; `DmMessage.mediaTargetUrl` +
  `CreateDmMessageInput`; port `DMMessage.mediaTargetUrl`; repo column + mapRow + INSERT; use case
  mapping; agent `finalMessages.mediaTargetUrl`; API `dmMessageSchema.mediaTargetUrl`. Migration/
  health tests bumped 8 → 9.
- [x] 10.3 Render the preview card as a link that opens the tap-through in a new tab; a message
  without a safe tap-through renders a plain (non-clickable) card. Verify: component tests cover the
  clickable card (href + target) and the non-clickable card.
  **Done (2026-12-18):** `DmMediaCard` wraps in `<a class="dm-media-link" target="_blank">` when
  `mediaTargetUrl` is set (DirectMessages.tsx) + `.dm-media-link` styles. Component tests
  `dm-viewer.test.tsx` (clickable card, non-clickable card).
- [x] 10.4 Re-run the full gate with the tap-through code. Verify: all pass.
  **Done (2026-12-18):** typecheck + lint clean; `bun test` 813/813; dashboard build ok.

## 11. GIF-picker media (animated_media)

- [x] 11.1 Capture the `animated_media` WebP — GIF-picker GIFs/stickers are a SECOND media shape
  (NOT `xma`): `content.animated_media[0]` carries `attachment_webp_url` / `preview_cdn_url` /
  `attachment_mp4_url` / `alt_text` / `is_sticker`. `mediaOf` prefers the WebP (fallback
  `preview_cdn_url`) and uses `alt_text` as the title; no tap-through. The WebP is a SIGNED fbcdn
  URL downloaded server-side like the xma thumbnail. Verify: unit tests cover the WebP capture, the
  preview fallback, and a no-URL node → null.
  **Done (2026-12-19):** `mediaOf` animated_media branch + `nonEmptyString` helper (dm-capture.ts).
  Unit tests `dm-capture.test.ts` (WebP capture, preview_cdn_url fallback, no-URL → null). No agent/
  API/viewer change needed (the GIF flows through the existing `mediaType: "image"` path).
- [x] 11.2 Re-run the full gate with the animated_media code. Verify: all pass.
  **Done (2026-12-19):** typecheck + lint clean; `bun test` 816/816; dashboard build ok.

## 12. Emoji reactions

- [x] 12.1 Capture the emoji reactions — a reacted-to message carries `reactions` (an array); each
  item has `reaction` (the emoji) + `sender_fbid` (who reacted) (live shape 2026-12-19). `reactionsOf`
  records `{emoji, senderFbid}` per item (a reaction without a non-empty emoji is skipped — never
  fabricated). Verify: unit tests cover the capture (emoji + sender), a no-emoji item skipped, and a
  no-reactions message → empty array.
  **Done (2026-12-19):** `reactionsOf` + `DmCapturedReaction` + `CapturedDMMessage.reactions`
  (dm-capture.ts); the agent passes `reactions` across the boundary (playwright-agent.mjs readDMs).
  Unit tests `dm-capture.test.ts` (capture, no-emoji skipped, empty array).
- [x] 12.2 Persist the reactions with the row (migration v10 `reactions`, a JSON column — message
  metadata, not session-only media) through the domain (`DmReaction` + `DmMessage.reactions`), the
  repo (serialize/parse), and the use case. Verify: the repo round-trip test preserves the reactions
  (order + duplicates) and a no-reactions message reads back as an empty array.
  **Done (2026-12-19):** migration v10 (migrations.ts); `DmReaction` + `DmMessage.reactions`
  (domain); `parseReactions` + serialize (dm-message-repo.ts); pass-through (dm-reading.ts use case).
  Tests `database.test.ts` (round-trip) + `dm-reading.test.ts` (pass-through).
- [x] 12.3 Render the reactions in the viewer — aggregated by emoji (a count when more than one
  person reacted with it). Verify: the component test covers the aggregated chips (count) and a
  no-reactions message renders none.
  **Done (2026-12-19):** `DmReactions` component + `.dm-reactions`/`.dm-reaction` styles +
  `dm.reactionsLabel` i18n (en + es) (DirectMessages.tsx). Component test `dm-viewer.test.tsx`
  (aggregated chips, count, none when empty).
- [x] 12.4 Re-run the full gate with the reactions code. Verify: all pass. (2026-12-19: lint clean, `bun test` 822/822, dashboard build ok.)

## 13. Bug fix — session-only DM retention (2026-12-19)

Live feedback: messages duplicated on the same chat after an app restart — rows captured in a
previous session persisted (the original D8) and showed alongside the new capture. User decision:
captured DMs SHALL NOT survive a restart (session-only, like story media).

- [x] 13.1 Purge `dm_messages` rows at startup. `deleteAll()` on the `DmMessageRepository` port +
  `SqliteDmMessageRepository` (mirrors story-media `deleteAll`); wired into the startup cleanup in
  `apps/cli/src/commands/start.ts` (rows BEFORE the folder wipe — same crash-safety invariant).
  Verify: repo test "deleteAll removes every row across ALL accounts (startup purge)".
- [x] 13.2 Revise design D8 (session-only retention) + the spec delta ("Session-only captured
  messages" requirement) + ADR 0025 addendum + doc-sync (AGENTS.md gotcha, security review §16,
  architecture ERD note). Verify: `openspec validate --all --strict` passes.
- [x] 13.3 Re-run the full gate with the retention fix. Verify: all pass. (2026-12-19: typecheck +
  lint clean, `bun test` 823/823, dashboard build ok.)
- [x] 13.4 Within-session dedup (user follow-up): `upsert` on the `DmMessageRepository` port +
  SQLite repo + test fake — re-capturing a message UPDATES the existing row by (account, thread,
  message id) identity (latest capture wins) instead of inserting a duplicate; the use case calls
  `upsert`. Verify: repo test (re-capture updates, new id inserts) + use-case test (re-read twice
  → one row).
- [x] 13.5 Re-run the full gate with the dedup code + `openspec validate --all --strict`.
  Verify: all pass. (2026-12-19: typecheck + lint clean, `bun test` 825/825, dashboard build ok,
  `openspec validate --all --strict` 18/18.)

## 14. Inbox preview — the other participant's last message (2026-12-19)

Live feedback: the Discover-threads preview showed the logged-in user's OWN last message. The
preview must be the OTHER participant's last message (design D9, amended).

- [x] 14.1 Filter the inbox preview by sender. `extractDMThreads(responseJson, accountUsername?)`
  matches the username (case-insensitive) against the thread's `users[]` participants → own
  participant id (PK; ids normalized to strings — Instagram sends large ids as strings); the
  preview is the most-recent message whose `sender_fbid` differs. Fallback: most-recent message
  when the username matches no participant/absent (never fabricate); empty when every message is
  the user's own. Only the inbox preview is filtered — `readDMs` capture records all messages.
  Verify: 5 dm-capture tests (own-newest excluded, case-insensitive, fallback ×2, all-own empty).
- [x] 14.2 Thread the username through the boundary: `DMInboxScanOptions.username` (ports.ts) →
  `playwright-session.ts` → agent `scanDMInbox`/`captureDMInbox` → `extractDMThreads`; the use
  case passes `account.instagramUsername`. Verify: use-case contract test (ScriptedDmBrowser
  captures the options; `scanInbox` passes the account's username).
- [x] 14.3 Doc-sync: spec delta (inbox-discovery requirement + scenario), design D9, ADR 0025
  addendum, feasibility §5.9, AGENTS.md gotcha, agent file-header census. Verify:
  `openspec validate --all --strict` passes.
- [x] 14.4 Re-run the full gate with the preview code. Verify: all pass. (2026-12-19: typecheck +
  lint clean, `bun test` 831/831, dashboard build ok, `openspec validate --all --strict` 18/18.)

## 15. Inbox preview — live-session identity (READ_SELF) (2026-12-19)

Live feedback (screenshot): the preview STILL showed the user's own message ("Valery" thread →
"Que es esto señorita? 😂😭"). Root cause: `account.instagramUsername` is set manually (dashboard
account form) or from an import — never auto-detected; when it is null or matches no participant,
the v1 filtering silently fell back to the user's own message. The identity must come from the
LIVE session, not the stored username.

- [x] 15.1 Read the logged-in viewer's username from the live session. `readSelfUsername(session,
  timeoutMs)` (agent) evaluates `READ_SELF` (the nav bar's profile link — the SAME identity source
  the collect flow's `resolveProfile` uses, authoritative even if the stored username went stale)
  as a bounded poll (250ms interval, `DM_INBOX.selfTimeoutMs: 2_000` — the nav hydrates with the
  page, never a one-shot read). Null past the bound → fall back to the stored `account.instagramUsername`
  (never fabricate). Verify: fixture inbox page links the viewer's own profile (`/me/`), so the
  scan reads the identity from the live session.
- [x] 15.2 Restructure the capture to settle on the RAW mailbox response. `captureDMInbox(page)`
  resolves with the raw mailbox JSON; `scanDMInbox` reads the identity AFTER the mailbox settles
  (the page is loaded by then), then `extractDMThreads(mailbox, detected || accountUsername)`.
  The settle is STRICT — only a response that ACTUALLY yields threads (`extractDMThreads(parsed).
  length > 0`) settles it. (A first cut settled on a loose structural check — any `threads`-shaped
  edges array — which live settled on an earlier response with NO real thread nodes and reported
  "no threads found"; corrected 2026-12-19.) Verify: dm-reading fixture tests — thread-1 carries
  alice's older message + "me"'s newest, so the preview is the OTHER participant's ("older from
  alice"), pinning the live-session identity path; plus a regression test where an earlier
  threads-shaped response (no real threads) precedes the mailbox.
- [x] 15.3 Doc-sync: agent file-header census, spec delta (inbox-discovery requirement), design D9,
  ADR 0025 addendum, feasibility §5.9, AGENTS.md gotcha. Verify:
  `openspec validate --all --strict` passes.
- [x] 15.4 Re-run the full gate with the live-identity code. Verify: all pass. (2026-12-19: typecheck +
  lint clean, `bun test` 832/832, dashboard build ok, `openspec validate --all --strict` 18/18 — the
  inbox-discovery requirement was split so the identity-source detail lives in a scenario.)

## 16. Inbox preview — viewer identified by the interop id (2026-12-19)

Live feedback (screenshot, after 15): the preview STILL showed the user's own message for the
"Valery" thread. A read-only live shape census (`job-tmp/dm-shape-probe.mjs`, gitignored — key
names + types + booleans + user PKs only, never message text) found the root cause: the LIVE
mailbox's `users[]` carries ONLY the OTHER participant (the viewer is NOT in it — `selfMatchedInUsers`
was false for every thread), and the preview nodes' `sender_fbid` is the INTEROP messaging id
(`viewer.interop_messaging_user_fbid`), NOT the user PK (`viewer_id`). Username matching alone
therefore never found the viewer, so every preview fell back to the most-recent message — the user's
own.

- [x] 16.1 Identify the viewer by a SET of known ids. `ownParticipantIds(thread, accountUsername)`
  (dm-capture.ts) returns the username-matched `users[]` id (the probe-captured shape carries the
  viewer there, `sender_fbid` = the PK) PLUS `viewer_id`, `viewer.id`, and
  `viewer.interop_messaging_user_fbid` (the LIVE shape — `sender_fbid` = the interop id). The
  preview skips a message whose `sender_fbid` is in the set; empty set → fall back to the most-recent
  message (never fabricate). Verify: dm-reading fixture test "scanDMInbox identifies the viewer via
  the viewer interop id when users[] excludes the viewer" — a live-shape mailbox (users[] = [alice]
  only, viewer interop id on the newest message) previews the OTHER participant's message.
- [x] 16.2 Verify against the LIVE shape. The shape census re-run with the fixed extractor: 0
  mismatches across all 15 threads — `ownSenderNodeCount` > 0 where the user sent messages (the
  interop id matches), and the extractor's preview agrees with the independent viewer-id computation
  everywhere. Threads whose only preview messages are the user's own preview empty (honest — the
  other participant's last message is outside the preview window).
- [x] 16.3 Doc-sync: feasibility §5.9, AGENTS.md gotcha, spec delta identity scenario, design D9,
  ADR 0025 addendum, agent file-header census. Verify: `openspec validate --all --strict` 18/18.
- [x] 16.4 Re-run the full gate with the interop-id code. Verify: all pass. (2026-12-19: typecheck +
  lint clean, `bun test` 833/833, dashboard build ok, `openspec validate --all --strict` 18/18.)
- [x] 16.5 Spec is the source of truth: the false-negative robustness of the inbox scan (the
  "No threads found" fix of §15.2) is now a spec scenario, not just a regression test —
  "Existing threads are never reported as absent" (the scan waits for the response that actually
  carries the thread list; it does not report "no threads" from an earlier response with no real
  thread data). Verify: `openspec validate --all --strict` 18/18.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied
  (`bunx openspec archive add-silent-dm-reading`), then run `doc-sync` (archive merges the spec
  deltas only; it does not touch the ADR index / feasibility / security review).