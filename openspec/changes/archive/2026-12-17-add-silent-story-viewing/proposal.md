# Proposal

## Why

Instagram records a view every time a user opens someone's story — the author sees who viewed
it, and there is no official incognito mode. The 2026-12-07 live investigation (feasibility
matrix §5.8) proved the view-receipt is a player-driven GraphQL mutation (doc_id
`26234228992942885`, an `xhr` POST to `/api/graphql`) fired ~300 ms after the story-items
bucket query (doc_id `39989351314045574`), and that the bucket is unreachable outside the
mounted player. The user wants to view followers' stories **without** triggering that receipt,
and to **download** the story media (image or video) while doing so.

This is an **experimental** feature. Blocking the receipt is a form of platform evasion that
Instagram may detect; the user accepts the account risk. It is opt-in, consented per run, and
disclosed as "at your own risk" — never presented as safe.

## What Changes

- **New experimental capability `story-viewing`:** a visible-but-automatic browser run that,
  for each user-selected account, opens the story viewer with the view-record mutation
  **blocked**, captures the story-items bucket, and **auto-downloads every item to a temp
  folder** immediately (before the signed media URLs expire). The dashboard gains a
  story-viewer screen that renders the temp media with swipe navigation and **Save / Save all**
  buttons (top-right) that copy items from temp to a user-chosen folder.
- **Gating:** a global opt-in setting (off by default) plus per-run consent restating the
  ban-risk, in the ADR 0013 disclosure style.
- **Targets:** the user's followers, followings, or free-text public usernames they do not
  follow. (A future change may sweep the home tray of all active stories; not in scope here.)
- **`browser-agent` modification:** a new requirement carving out experimental request
  interception (blocking the view-record mutation) — the first request-interception behavior in
  the agent, which today only navigates, reads, and trusted-clicks.
- **Hard gate:** a live probe (Phase 0) must validate the mechanism before any feature code —
  whether the block suppresses the view, whether the client retries / breaks / telemeters,
  whether video downloads cleanly, and whether non-followed public stories open.

**Account-changing behavior:** this feature does **not** change account state — it is read-only
plus a local download, and it *prevents* the view record rather than performing an account
action. It does, however, introduce request interception, so the `browser-agent` safety
posture is amended (below). The existing invariants are unchanged: no stealth / fingerprint
spoofing / proxies, hard-stop on any challenge, no auto-retry of a restricted request.

## Capabilities

### New Capabilities

- `story-viewing`: Experimental silent story viewing + media download — opt-in gating, per-run
  consent, the block-views / capture / auto-download-to-temp agent flow, temp storage, and the
  dashboard story-viewer (swipe, Save / Save all).

### Modified Capabilities

- `browser-agent`: adds an experimental request-interception requirement (block the
  view-record mutation for `story-viewing`), with the risk disclosure and the opt-in / consent
  preconditions. The existing Account-safety invariants are unchanged.

## Impact

- **Agent:** `packages/infrastructure/src/browser/playwright-agent.mjs` — first
  request-interception code (`page.route`), bucket-response capture, temp download, a
  `viewStories` method.
- **Application / domain / database:** new use case, `story_media` entities, a migration
  (metadata in SQLite, media files on disk).
- **API:** serve-temp-media + save endpoints (loopback, token-gated per `api-security`).
- **Dashboard:** a new story-viewer screen (owned by `story-viewing`; the `dashboard` spec's
  required-screens list is a minimum, so no dashboard delta is proposed).
- **Docs:** a new ADR (0024) recording the decision, risks, and experimental carve-out;
  feasibility matrix §5.8 amended with the probe outcome.
- **Risk:** account suspension / restriction is possible and is the user's. No change to
  credential handling, authentication, or the loopback / token security model.