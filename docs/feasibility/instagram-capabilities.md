# Instagram Platform Capabilities — Feasibility Matrix

**Product:** InstaAnalyzer (local-first desktop app; Bun + Elysia + React + Playwright)
**Prepared:** 2026-11-13 **Scope:** What Instagram officially allows a third-party application to
read and do, and what it does not.

---

## ⚠️ Verification status — read first

**Live verification was not possible during the preparation of this document.** The web research
tooling (search and URL fetch) was continuously unavailable on 2026-11-13 due to a tool
infrastructure failure (repeated timeouts; zero requests succeeded). Consequently:

- Every claim below is labeled with one of:
  - **[STABLE]** — long-standing official documentation, high confidence it has not materially
    changed; still to be re-confirmed.
  - **[NEEDS-VERIFICATION]** — known from prior official documentation, but the specific detail is
    volatile (UI, export layout, API version) and must be re-confirmed against the live page before
    implementation relies on it.
  - **[UNVERIFIED]** — could not be confirmed from any official source available to this session; do
    not build on it.
- **No endpoint, selector, or field name in this document was invented.** Anything the application
  will parse (e.g., export JSON fields) must be confirmed against a real, current Instagram export
  produced by the user's own account before the import parser is finalized (2026-12-01, ADR 0017:
  the import parser was removed with the official-export import — the export facts in this document
  are retained for historical reference; the browser collection is the sole data path).
- **Re-verification checklist:** see §8. Fetch every URL listed there when web access is restored,
  and update the "Verified" cells accordingly.

Classification semantics used in the matrix:

| Classification                                | Meaning for this product                                                                                                                                          |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Officially supported                          | Available through an official API/integration with no material restriction.                                                                                       |
| Officially supported with restrictions        | Instagram officially provides the capability, but with material constraints (account type, scope, product-level limits, or manual-only execution).                |
| Supported through local data processing       | The app implements it locally from officially exported data or local computation; no external Instagram action is needed.                                         |
| Available as native Instagram manual workflow | The user can do it manually in Instagram's own UI (web or app). The app may prepare, guide, and verify — but cannot execute it through any authorized automation. |
| Unsupported                                   | Instagram provides no such capability in any form.                                                                                                                |
| Requires additional authorization             | Requires a specific user grant or setup (e.g., developer app registration, business account) before it is available.                                              |

---

## 1. Feasibility matrix

| #   | Feature                                                                   | Classification                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Evidence (official doc)                                                                                                                                                                                                                                                                                                                                                | Verified                                                                                                                                    |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| a   | Read follower list                                                        | **Supported through local data processing** — data source is the official "Download your information" export (an officially supported, restricted read path: point-in-time snapshot, asynchronous delivery). No official API exposes a follower _list_ (counts only, business accounts).                                                                                                                                                                                                                                                                                                                                  | Instagram Help Center: "Download your information" (`https://help.instagram.com/273933864637406` [NEEDS-VERIFICATION]); Meta for Developers: Instagram Platform (`https://developers.facebook.com/docs/instagram-platform` [STABLE]); Instagram API permissions list (`https://developers.facebook.com/docs/instagram-platform/permissions-list` [NEEDS-VERIFICATION]) | 2026-11-13 — capability absence [STABLE]; export layout/fields [NEEDS-VERIFICATION]. **2026-12-01 (ADR 0017)** — the app no longer consumes the export: browser collection is the sole data path (the export facts remain platform facts)                                                         |
| b   | Read following list                                                       | **Supported through local data processing** — same as (a); the export's `following.json` is the only official list source.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Same as (a).                                                                                                                                                                                                                                                                                                                                                           | 2026-11-13 — capability absence [STABLE]; export layout/fields [NEEDS-VERIFICATION]. **2026-12-01 (ADR 0017)** — the app no longer consumes the export: browser collection is the sole data path (the export facts remain platform facts)                                                         |
| c   | Compute non-reciprocal relationships (not following back / fans / mutual) | **Supported through local data processing** — pure set algebra over imported snapshots; no external Instagram interaction required. No doc needed; this is application logic.                                                                                                                                                                                                                                                                                                                                                                                                                                             | n/a (local computation over data from (a)/(b)).                                                                                                                                                                                                                                                                                                                        | 2026-11-13 — [STABLE]                                                                                                                       |
| d   | Individual unfollow                                                       | **Available as native Instagram manual workflow** — no official API performs unfollows (no such endpoint exists in any Instagram API [STABLE]). Native web flow: profile → "Unfollow" button. App may prepare/guide; automated execution is **not** authorized by any integration.                                                                                                                                                                                                                                                                                                                                        | Instagram Help Center: "How to unfollow someone" (Help Center topic [NEEDS-VERIFICATION — confirm current URL]); Instagram Terms of Use `https://help.instagram.com/581066165586110` [NEEDS-VERIFICATION]                                                                                                                                                              | 2026-11-13 — API absence [STABLE]; exact web flow details [NEEDS-VERIFICATION]                                                              |
| e   | Batch unfollow                                                            | **Available as native Instagram manual workflow — one account at a time.** Instagram provides **no** bulk-unfollow UI and **no** bulk API. The app's batch capability is local preparation (selection, review, ordered queue) that the user then executes manually, one per action.                                                                                                                                                                                                                                                                                                                                       | Same as (d); absence of any bulk endpoint [STABLE].                                                                                                                                                                                                                                                                                                                    | 2026-11-13 — [STABLE] for API absence; web flow details [NEEDS-VERIFICATION]                                                                |
| f   | Remove follower                                                           | **Officially supported with restrictions** — Instagram officially provides follower removal, **restricted to private accounts**, executed per-follower in the native UI; no API exists for it. App prepares/guides; automated execution not authorized.                                                                                                                                                                                                                                                                                                                                                                   | Instagram Help Center: "How to remove a follower / How to stop someone from following you" (topic [NEEDS-VERIFICATION]); Instagram Terms of Use (as above) [NEEDS-VERIFICATION]                                                                                                                                                                                        | 2026-11-13 — private-account restriction [STABLE]; exact web flow [NEEDS-VERIFICATION]                                                      |
| g   | Hide story from selected people                                           | **Officially supported with restrictions** — official story-privacy control ("Hide story from…") exists in the product and maintains a **global** exclusion list applied to all future stories. No API. The standalone settings page (live-verified 2026-11-19, §5.1) lists **followers only** and **each row click commits immediately** (no Done bar in the pristine page); non-followers cannot be hidden this way. The story-composer audience modal is a separate, unverified flow. Because this global list is the only per-person story-privacy control, **story inclusion** is expressible as its complement — see (l).                                                                                                                                                                                                                   | Instagram Help Center: "Hide your story from specific people" (topic [NEEDS-VERIFICATION — confirm current URL]); Instagram Terms of Use (as above) [NEEDS-VERIFICATION]; live-page census 2026-11-19 (artifact in `packages/infrastructure/job-tmp/`)                                                                                                                                                                                                                      | 2026-11-13 — feature existence [STABLE]; 2026-11-19 — settings-page web UI semantics verified against the live product [STABLE until re-verified]                                          |
| h   | Hide story from **all** followers                                         | **Unsupported** — there is no direct "hide from everyone" control (it would leave zero viewers). Closest official alternative: set the story audience to **Close Friends** (which hides stories from all non-Close-Friends followers) — that is a different, coarser operation.                                                                                                                                                                                                                                                                                                                                           | Instagram Help Center: story audience / Close Friends (topic [NEEDS-VERIFICATION]); absence of a per-story mass-exclusion control [STABLE]                                                                                                                                                                                                                             | 2026-11-13 — [STABLE]                                                                                                                       |
| i   | Post/Reel audience restriction on **existing** content                    | **Officially supported with restrictions** — existing posts/Reels can be re-audience'd at the _level_ granularity: Public ↔ Private account ↔ Close Friends. **No per-person exclusion exists for existing posts/Reels.** Distinct mechanisms: _Restrict_ (per-person: hides their comments from others, DMs to Requests — does **not** hide your content) and _Block_ (per-person: hides **all** of your content from them).                                                                                                                                                                                             | Instagram Help Center: "How to change your audience / Close Friends" and "Restrict" articles (topics [NEEDS-VERIFICATION]); Instagram Terms of Use (as above) [NEEDS-VERIFICATION]                                                                                                                                                                                     | 2026-11-13 — audience-level switching [STABLE]; per-person exclusion absence [STABLE]; exact web Edit-UI path [NEEDS-VERIFICATION]          |
| j   | Multi-account support                                                     | **Supported through local data processing** — application-level capability: independent per-account snapshots, privacy lists, operation history, and browser profiles. Each account's _data_ still flows through that account's official channels (data download per account).                                                                                                                                                                                                                                                                                                                                            | n/a (application capability); per-account data download as in (a).                                                                                                                                                                                                                                                                                                     | 2026-11-13 — [STABLE]                                                                                                                       |
| k   | OAuth authentication                                                      | **Officially supported with restrictions** — user-level OAuth exists (Instagram Login / "Instagram API with Instagram Login" for any account; business accounts via Facebook/Instagram Login + Instagram Graph API). **However:** the grantable scopes cover profile info, media, and (business) engagement counts/comments/DMs/publishing only. **No scope grants follower/following lists, and no scope grants any relationship or privacy mutation.** OAuth therefore does **not** unblock this product's core features; it is at most a read channel for profile/media. App registration + review requirements apply. | Meta for Developers: Instagram Platform overview (`https://developers.facebook.com/docs/instagram-platform` [STABLE]); permissions list (`https://developers.facebook.com/docs/instagram-platform/permissions-list` [NEEDS-VERIFICATION]); Instagram Login product docs (`https://developers.facebook.com/docs/instagram-login` [NEEDS-VERIFICATION])                  | 2026-11-13 — scope coverage [NEEDS-VERIFICATION for the 2026 API generation]; no relationship-data scope [STABLE for all known generations] |
| l   | Ensure specific people can see your stories (story **inclusion**)          | **Officially supported with restrictions — derived mechanism.** Instagram offers **no per-person "include" control**: story visibility is "all followers minus the global hidden list" of (g). Inclusion is therefore the **complement** of that list — hide every follower, then un-hide the included people. **Followers only** (non-followers cannot be included this way); the result is **global** (applies to all future stories). The app performs the complement as a supervised, human-paced, resumable whole-list reconciliation on the same settings page (ADR 0014) — the same page semantics as (g). | The mechanism is (g)'s; the absence of any include/whitelist control [STABLE — the product's story-privacy surface is the per-story audience level plus the single global hidden list]. | 2026-11-20 — complement derivation (product design, ADR 0014); underlying page semantics as (g) [STABLE until re-verified] |
| m   | Close Friends list — read, add, remove (web page + export)                | **Officially supported with restrictions.** Instagram keeps **one global Close Friends list per account** — a whitelist defining the "Close Friends" audience level for content shared to it (membership does not affect content shared to "Followers"). It is managed in the standard web settings page (`accounts/close_friends/`), the **HTML export** contains a point-in-time Close Friends people page, and the list is capped (5,000 [NEEDS-VERIFICATION]). No API. **The web page layout is live-verified (census 2026-11-22, §5.6):** a checklist of the people the account FOLLOWS (per-row checkbox state; hard 200-row render cap — un-rendered targets are reached via the in-panel GLOBAL people search, which is not an in-list filter and can surface arbitrary accounts), immediate-commit affordance (no Done bar) — the ADR 0015 gate passes, and the app's Close Friends apply is a supervised, human-paced, resumable whole-list reconciliation on it (spec §13.5). | Instagram Help Center: "How to use Close Friends" (topic [NEEDS-VERIFICATION]); the import parser's fixtures already model the export's `connections/…/close_friends.html` (a fresh-export confirmation is on the §8 checklist). | 2026-11-21 — feature existence and audience-level semantics [STABLE]; list cap [NEEDS-VERIFICATION]; web-page layout [UNVERIFIED — census required]; export file [NEEDS-VERIFICATION vs. a fresh export]. **2026-11-22 — web-page layout census complete [VERIFIED, §5.6]**: page composition = the following list (live followers-modal cross-check), 200-row RENDER cap [VERIFIED — the 5,000 membership cap remains [NEEDS-VERIFICATION], no on-page counter]; export file still [NEEDS-VERIFICATION vs. a fresh export]. **2026-11-23 — the import parser now consumes the Close Friends file** (`close_friends.json` / `close_friends.html`, by basename; §4.2), so a fresh export is no longer a gate on the feature — only on the confidence of that one file's presence/shape |
| n   | Block / unblock accounts (web)                                         | **Available as native Instagram manual workflow — one account at a time.** Instagram provides **no** bulk block/unblock UI and **no** bulk API. Native web flows: profile → ⋯ → **Block**, or the blocked-accounts settings page's per-row **Unblock** — both commit on click; **no confirm dialog was observed** in the live supervised runs (2026-12-07, §5.7). The app's batch capability is **supervised visible-browser execution** of those per-person flows with per-item read-back (ADR 0023): block via the profile ⋯ menu ("Block" vs "Unblock" item is the state oracle), unblock via rows on `accounts/blocked_accounts/`. The blocked list is collected as a third channel of the full collect and stored as snapshot data; blocked rows are absent from both relationship lists (full-modal cross-check, §5.7). | Instagram Help Center: "How to block someone on Instagram" (topic [NEEDS-VERIFICATION]); Instagram Terms of Use (as above) [NEEDS-VERIFICATION]; live-page census 2026-12-07 (§5.7). | 2026-12-07 — feature existence, blocked-page layout, and the ⋯ menu oracle in BOTH states [VERIFIED, §5.7]; blocked-list disjointness from followers/following [VERIFIED]; **supervised round-trip (block → re-collect → unblock) [VERIFIED — every step read back and externally verified; no confirm dialogs observed, both actions commit on click; the ⋯ anchor's tag varies by page variant (§5.7)]**; empty state + render cap above 166 [NEEDS-VERIFICATION]; bulk absence [STABLE] |
| o   | View followers' stories (carousel) — with or WITHOUT a view receipt    | **Viewing is available as a native Instagram workflow; the view receipt is unavoidable.** Story items are only served to the story player's own request chain (the internal `reels_media` bucket query); opening the player records a view to the author — the record is a player-driven mutation fired ~300ms after the bucket query (live-verified 2026-12-07, §5.8). **Private viewing (no receipt) is NOT achievable:** [AMENDED 2026-12-15/16 — probe v9 blocks the record mutation while the player is mounted, so silent viewing IS achievable; §5.8] the bucket query cannot be replicated outside the player — Instagram's request-authenticity layer rejects every replication tried (replayed one-time nonce → app-shell HTML; nonce stripped → session error 1357004; 7 variants across probes v5–v7, §5.8). Replicating past that layer means reverse-engineering Instagram's anti-bot nonce minting = stealth, which is forbidden (spec `browser-agent`; ADR 0013). What IS clean: **discovery** — the home page's SSR ships a `"tray"` of active-story users with seen-state, and profile visits / tray hovers record nothing and serve no items (§5.8). The honest mechanism is therefore normal-mode viewing (viewer opens; view recorded as usual), with the dashboard carousel rendering from the bucket response the viewer itself fetches. | Live-page census 2026-12-07 (§5.8; probe scripts in `packages/infrastructure/job-tmp/story-probe*.mjs`, gitignored — raw dumps removed 2026-12-16, they carried signed URLs). Instagram offers no incognito story viewing [STABLE]. | 2026-12-07 — tray discovery + viewer/record mechanics [VERIFIED, §5.8]; bucket-query replication failure [VERIFIED — 7 variants, three probe generations]; story-page SSR meta-only + `?__a=1` wall [VERIFIED — v8]; server-side media-URL fetch [VERIFIED — 200 image/jpeg]; author-side confirmation of the receipt [CONFIRMED 2026-12-16 — author-side view list empty on a non-followed account]; **2026-12-15/16 — AMENDED by probe v9 (§5.8): the view-record CAN be blocked (structural viewSeenAt match), so silent viewing IS achievable; bucket doc_id UNSTABLE (match structurally via reel_ids_arr); EXPERIMENTAL opt-in carve-out (ADR 0024)**; **2026-12-16 — probe v10 (§5.8): the bucket moved into the story-viewer page document's SSR `data-sjs` blob (no longer a capturable GraphQL response) — page-HTML extraction is the primary capture source**; **2026-12-17 — tray re-census (§5.8): shape unchanged (additive keys only); seen-state = `seen===0 || seen<latest_reel_media`; the DOM mirror renders only the first 12 items — SSR is the complete source; receipt-free re-confirmed (viewSeenAt=0, no interception)** |
| p   | Read Direct threads — with or WITHOUT the "Seen" read receipt          | **Viewing is available as a native Instagram workflow; the read receipt is BLOCKABLE (experimental).** The "Seen" receipt is TWO GraphQL mutations fired when a thread with unread messages opens (live-verified 2026-12-18, §5.9) — NOT a WebSocket frame (every realtime connection sent 0 frames). Aborting both mutations structurally (`page.route`, never doc_id) suppresses the receipt: the sender-side "Seen" did NOT fire, the thread still rendered, and messages were captured from the GraphQL response. The inbox thread list is enumerable READ-ONLY via a GraphQL response (discovery is receipt-free — no thread opened, no receipt fired). No official API exposes Direct thread reads for a general account (the Graph API messaging scope is business-account scoped). EXPERIMENTAL opt-in carve-out (ADR 0025). | Live-page probe 2026-12-18 (§5.9; probe script `packages/infrastructure/job-tmp/dm-probe.mjs`, gitignored — raw dumps removed after review, they carried message text). No official DM-read API for general accounts [STABLE]. | 2026-12-18 — receipt channel (GraphQL, two mutations), blockability (both aborted, zero client retries), capture source (GraphQL response, not SSR), inbox enumeration (read-only, receipt-free) [VERIFIED, §5.9]; sender-side "Seen" silence [CONFIRMED 2026-12-18 — second-account check after a blocked run] |

---

## 2. Instagram Graph API — current state (Q1)

### 2.1 API families

| API                                    | Account requirement                                    | What a third-party app can access                                                                                                                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Instagram API with Instagram Login** | Any Instagram account (no business requirement)        | Read: user profile (id, username, profile picture), media list/detail, likes/comments counts on the user's **own** content. Follower/following **counts** may be exposed. **Never lists.** [STABLE for "no lists"; exact 2026 field set NEEDS-VERIFICATION]                                                                                          |
| **Instagram Graph API** (business)     | Business/Creator account **linked to a Facebook Page** | Read: profile, `followers` (count), `follows` (count), media, comments, insights; write (scoped): publish content (`instagram_content_publish`), manage comments (`instagram_manage_comments`), Direct Messaging (`instagram_manage_messages`), ads (`ads_management`). **No relationship lists, no follow/unfollow, no privacy settings.** [STABLE] |
| **Instagram Basic Display API**        | Any account (historically)                             | Was the old user-level read API (counts + media). **Retired/sunset** by Meta in favor of the Instagram Login-based API. Exact final shutdown date [NEEDS-VERIFICATION]. It never exposed lists either. [STABLE for "never lists"]                                                                                                                    |

### 2.2 Critical answers

- **Follower/following _lists_ via any official API: NO.** Across every known API generation (Basic
  Display, Business Graph API, the newer Instagram Login-based API) the platform has exposed
  follower/following **counts** at most — never the lists. The only official channel for the lists
  is the **user data download** (§4). [STABLE]
- **Unfollow / remove-follower via API: NO such endpoints exist.** [STABLE]
- **Hide-story / audience changes via API: NO such endpoints exist.** The Content Publishing API can
  publish/delete content (business accounts) but has no audience or privacy parameter. [STABLE]
- **Permissions that do exist (Business Graph API):** `instagram_basic`,
  `instagram_manage_comments`, `instagram_manage_messages`, `instagram_content_publish`,
  `ads_management` / `ads_read`, plus Facebook Page permissions required for the linked Page.
  [STABLE; current list NEEDS-VERIFICATION]
- **Practical consequence for this product:** the Graph API is **not** the data backbone for
  relationship analytics or for any write action. The official data backbone is the **data
  download** (§4). OAuth (§3) is a secondary read channel only.

---

## 3. Instagram OAuth for user accounts (Q2)

- **Flow:** Instagram/Facebook Login OAuth (authorization-code flow). For the current user-account
  API generation, the documented flow uses Instagram Login; the exact authorization URL, scope
  strings, and Graph API version for 2026 are [NEEDS-VERIFICATION]. [Historically stable:
  `https://www.facebook.com/v{ver}/dialog/oauth` or the Instagram-native login; confirm current
  form.]
- **Scopes / permission coverage:**
  - User-level (Instagram Login-based): profile, own media, engagement counts.
  - Business-level: `instagram_basic`, `instagram_manage_comments`, `instagram_manage_messages`,
    `instagram_content_publish`, `ads_management`, plus Page permissions. [NEEDS-VERIFICATION for
    2026]
- **Is there ANY officially authorized path for account relationship data (followers/following
  lists)? NO.** No OAuth scope in any known generation grants relationship data. [STABLE]
- **Product implication:** do not design the app around OAuth as the primary integration. If
  included at all, OAuth should be an _optional, read-only_ channel (profile + media metadata),
  clearly documented as insufficient for the core relationship/privacy features, and it requires
  Meta developer-app registration and review. The primary read channel is the data download.

---

## 4. Instagram data download — "Download your information" (Q3)

### 4.1 Where it is requested

- **Web (documented path):** Instagram.com → profile → **≡ (menu) → "Settings and privacy" →
  "Download your information"** (managed through Meta's Accounts Center) → select the Instagram
  account → **Request a download** → choose _Full copy_ or _Some of your information_ → choose date
  range (all time / custom) → choose format (**HTML** or **JSON**) → request. [NEEDS-VERIFICATION
  for 2026 menu labels]
- **Official Help Center article:** "How to download a copy of your information" —
  `https://help.instagram.com/273933864637406` [NEEDS-VERIFICATION — confirm this ID is still the
  canonical article].
- **Delivery:** asynchronous — a download link is sent by e-mail once the export is ready (typically
  within hours; Meta documents that it can take up to ~2 days). The link is **time-limited**
  (commonly ~30 days; [NEEDS-VERIFICATION]). The download is a **ZIP archive**.

### 4.2 Export structure and exact JSON fields

**Record-level fields** — widely documented across the classic export format [STABLE for field
names; re-verify against a fresh 2026 export]:

`followers.json` and `following.json` share the same shape:

```json
{
  "title": "Followers",
  "media": [
    {
      "username": "some_user",
      "full_name": "Some User",
      "profile_pic": "https://scontent.cdninstagram.com/t51.2885-19/…/s150x150.jpg",
      "id": "15144940829",
      "type": "profile",
      "timestamp": 1590000000
    }
  ]
}
```

| Field         | Meaning                                                                                 | Confidence                                                          |
| ------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `username`    | Current username (lower-case as delivered)                                              | High — but **not** a stable key across renames                      |
| `full_name`   | Display name; may be absent/empty                                                       | High                                                                |
| `profile_pic` | CDN URL; **signed and expiring** — do not persist as identity                           | High (signed-URL nature); exact host/path format NEEDS-VERIFICATION |
| `id`          | Numeric Instagram user ID — **stable across username changes; use as the identity key** | High                                                                |
| `type`        | `"profile"` in follower/following files                                                 | Medium [NEEDS-VERIFICATION]                                         |
| `timestamp`   | Capture timestamp (epoch seconds)                                                       | Medium [NEEDS-VERIFICATION]                                         |

**Top-level archive layout:** historically the ZIP contained a folder (classic name:
`your instagram/`) holding `followers.json`, `following.json`, `media.json`, `profile.json`,
`tagged.json`, `videos.json`, a `messages/` area, etc. **Meta has reorganized export layouts before;
the exact 2026 folder structure is [NEEDS-VERIFICATION].** The import parser must be written
tolerant of layout changes (locate `followers.json`/`following.json` by filename recursively,
validate shape, fail with a clear error otherwise).

Other files relevant to this product: `media.json` (own posts), `profile.json` (own account),
`videos.json`, `tagged.json` [NEEDS-VERIFICATION for presence in 2026]. Also relevant to the
Close Friends feature (spec §13.5): the **HTML** export's connections area has historically
included a Close Friends people page (`close_friends.html`, in `connections/followers_and_
following/`); its presence and shape in the 2026 layout are [NEEDS-VERIFICATION] (§8, item 14).
**The parser now consumes the file** (2026-11-23): it locates `close_friends.json` /
`close_friends.html` (including `close_friends_N.html`) by basename anywhere in the archive and
extracts them as `close_friend` entries — absence is a no-op, so an export whose layout no longer
includes the file imports cleanly without a Close Friends section.

### 4.3 Known limitations

- **Point-in-time snapshot:** the export reflects account state at the moment the export is produced
  — it is **current, not historical**. Time series (spec §11) require repeated downloads. [STABLE]
- **Asynchronous + link expiry:** data may already be stale by the time the user downloads it; the
  UI must display the snapshot timestamp and warn about staleness. [STABLE for async; expiry window
  NEEDS-VERIFICATION]
- **Completeness:** no known cap on the number of follower/following entries in the export
  [NEEDS-VERIFICATION — assume complete, verify with a large account].
- **Deleted/deactivated accounts:** expected to disappear from lists on later exports
  [NEEDS-VERIFICATION]; the app must treat entries missing between snapshots as "deleted or no
  longer following" (indistinguishable without further data).
- **Identity:** use the numeric `id`, not username, as the primary key (usernames change).

---

## 5. Instagram Web UI behaviors (Q4)

> All web-UI details below are **[NEEDS-VERIFICATION]** for 2026 (UIs change frequently). Feature
> _existence_ is [STABLE]. These describe the documented/known behavior as of the last time these
> flows were confirmed against official documentation; each must be re-confirmed before any
> Playwright page-adapter depends on it. Do not hardcode selectors from memory.

### 5.1 "Hide story from…" (story privacy)

> The standalone **settings page** was verified against the live product on
> **2026-11-19** (read-only census; HTML artifact:
> `packages/infrastructure/job-tmp/hidestory.html`). The page ships in the
> obfuscated **"wbloks"** class layout — never key selectors off `wbloks_*`
> names; match by structure (inline styles, roles, aria-labels, icon-mask
> tokens), the way the agent's probes do. The story-composer audience modal
> is a **separate, unverified** flow.

- **Location (web):** direct URL `https://www.instagram.com/accounts/hide_story_and_live_from/`
  (also reachable via Settings → Privacy → Story → "Hide story from").
- **List content:** the page lists the account's **followers** (census: 90
  hidden + 67 visible rows). People who do **not** follow the account are
  **absent from the list** — they cannot be hidden from stories through this
  page. The agent reports them as `not_found`, never as a success.
- **Row structure:** each row is a clickable `div` (inline
  `pointer-events: auto; cursor: pointer; justify-content: space-between`).
  The username is a **bold `<span>`** (font-weight 600) — **not** a link.
  The row's right side is a `div[role="button"][aria-label="Toggle checkbox"]`;
  the **row**, not the toggle, is the click target (the toggle carries
  `pointer-events: none`).
- **Hidden-state rendering:** the toggle paints its state icon via a CSS mask
  whose URL encodes the state: `…circle-check__filled__24-4x…` with indigo
  `rgb(74,93,249)` = **hidden**; `…circle__outline__24-4x…` with gray
  `rgb(219,219,219)` = **visible**. Any other mask = unknown → treat the
  state as unread, not as visible.
- **Save semantics:** the pristine page has **no Done/Save control** (census:
  zero Done/Save/Confirm buttons) — **each row click commits immediately**.
  The agent's Done-bar probe is a fallback for layouts where a commit bar
  appears, not the primary path.
- **Search:** the page has `input[placeholder="Search"]` boxes (top bar and
  in-list); the in-list box filters rows live. Filtering to **zero rows** is
  how the agent distinguishes "not a follower" from "not scrolled into view
  yet".
- **Lazy loading + shell race:** rows hydrate **~3.5 s after
  `domcontentloaded`** (0 → ~52 rows) and the list lazy-loads on scroll.
  Every read needs a bounded wait; the agent polls instead of one-shot reads.
- **Scope of effect:** the hidden list is **global** — it applies to **all
  future stories**. There is no documented per-story individual-exclusion list
  separate from the global one. [NEEDS-VERIFICATION for per-story nuance]

### 5.2 Unfollowing (web)

- **Flow:** open the other person's **profile** → click the **"Following"** button → it changes to
  **"Follow"**. Alternative: own profile → **Following** count → grid → open a profile → Unfollow.
  Since 2026-11-20 the agent reaches the profile through the **global search box** when available
  (§5.5): type the username, click the exact result, route client-side — no document reload per
  item. The button click and its read-back are unchanged (§5.2 below; ADR 0013).
- **Confirmation:** the web action is immediate; no confirmation dialog is documented
  [NEEDS-VERIFICATION]. No notification is sent to the unfollowed account. [STABLE]
- **Limits:** Instagram enforces unpublished per-period action limits on follow/unfollow activity;
  no official numbers are published. Do not invent thresholds. [STABLE]

### 5.5 Global search box and results (web)

> Verified against the live product on **2026-11-20** (read-only census in the user's own
> session; artifacts: `packages/infrastructure/job-tmp/probe-searchbox-*.mjs` + screenshots).
> The modern ("wbloks-era") web layout — never key selectors off obfuscated class names.

- **Entry point:** feed and profile pages show **no search text box** — only the
  magnifying-glass icon in the left sidebar (`svg[aria-label="Search"]` inside a clickable
  ancestor). Clicking the icon reveals the real top-bar
  `<input placeholder="Search" aria-label="Search input">` (~y=24, ~524 px wide).
- **Persistence:** the revealed input **survives client-side (SPA) navigations** and is gone
  again after a full document reload. The agent's fast path exploits this: after the first item
  the box is already open, so the next item just re-focuses and types.
- **Results:** typing fires a network search (~624 ms in the census); the dropdown appears below
  the box (rows ~524×60; each row an avatar link + username link, both `href="/username/"`, the
  row is the clickable unit). The **exact match ranks first**, immediately followed by
  **lookalikes** (`janedoe_` → `jane__doe`, `jane_doe`, …) — results must be
  matched by exact username, never by position.
- **No match ≠ empty:** a query matching nobody renders **suggestions** (people you follow),
  never an empty list. "The dropdown is non-empty" is therefore *not* a success signal; only an
  exact-username row is. The agent waits (bounded) for an exact row and otherwise falls back to
  the direct profile URL (ADR 0013 amendment).
- **Navigation kind:** clicking a result is a **client-side route** (URL flipped ~22 ms after
  the click; a window flag survived it — no document reload). This is the speed win over a full
  `page.goto` per item.
- **Region hazard:** the left sidebar's own profile link shares a result's href and is
  full-height; a loose row-climb latched onto it and mis-navigated during the census. The agent
  restricts result rows to the dropdown region (below the top bar, right of the sidebar) and
  re-verifies the landed URL's first path segment against the intended handle before any
  account-changing gesture (spec §12.5).

### 5.3 Removing a follower (web)

- **Requirement:** the account must be **private**. Public accounts cannot remove followers (they
  can only block). [STABLE]
- **Flow (web):** own profile → **Followers** count → list of followers → select a person →
  **Remove**; a settings path (Accounts → Privacy → "Remove followers") also exists
  [NEEDS-VERIFICATION for current layout].
- **Effect:** the person is removed; they can only follow again if you approve their request
  (private account). [STABLE]

### 5.4 Post / Reel audience for EXISTING content

- **What exists (web, edit flow):** post or Reel → **⋯ → Edit** → audience selector with **Public**,
  **Private account**, **Close Friends** [NEEDS-VERIFICATION for exact 2026 UI]. This is the only
  per-post audience control: it switches the whole audience level.
- **What does NOT exist:** hiding an existing post/Reel from _specific individuals_. [STABLE]
- **Adjacent, distinct mechanisms (do not conflate):**
  - **Close Friends:** list-based audience level (a post/Reel/story shared to CF is visible to CF
    members only — it is _not_ "everyone except X").
  - **Restrict** (Settings → Privacy → Interactions): per-person; the restricted person still sees
    your content, but their comments are visible only to them and DMs route to Requests. Does
    **not** hide your posts.
  - **Block:** per-person; hides **all** of your content (posts, Reels, stories) from the blocked
    person and vice versa. The only way to make a specific person see nothing.
- **Story audience:** Followers / Close Friends / (global) hidden list — as §5.1.

### 5.6 Close Friends list page (`accounts/close_friends`)

> **Live-verified by read-only census 2026-11-22** (ADR 0015, Phase 11 step 1; the account's own
> logged-in session, no account-changing click). The agent file header carries the same census.
> What a read-only census CANNOT verify: row-click commit semantics and the in-panel search's
> settling behavior — the supervised flow's per-click read-backs cover the former live.
>
> **Re-verified 2026-12-06** (read-only census, fresh profile run — the user questioned the
> 2026-11-22 result, so it was re-checked): the row pool is still FOLLOWING-based. 203 rows
> rendered; 203/203 (100%) within the following snapshot (2026-12-05: 239 followed); zero
> follower-not-followed rows on the page; 45 followed-not-followers present; 54 real followers
> absent. No change to the model. (This run rendered 203 rows vs the 200 recorded 2026-11-22 —
> the ~200 render cap is approximate.)

- **Location (web):** `https://www.instagram.com/accounts/close_friends/` (also reachable via
  Settings → Privacy → Close Friends). Live-verified.
- **Semantics:** the account's **single global Close Friends list** — a whitelist defining the
  "Close Friends" audience level for content shared to it (stories, posts, Reels). Membership
  does not affect content shared to "Followers".
- **Cap:** the list holds at most **5,000** people [NEEDS-VERIFICATION — the page shows NO
  counter; the app enforces 5,000 as a local rule].
- **What the page actually is (census 2026-11-22):** a **checklist of the people the account
  follows** — Close Friends is the platform's whitelist over the *following* list (the
  long-standing web model: you make Close Friends the people you follow), NOT the followers
  list. Verified two ways the same day: the 200 rendered rows were 199 in the account's
  following snapshot (the 1 outlier is a follow made after that snapshot; it follows back to
  nobody — it is one-way either way), and against the account's **live followers modal** (212
  rows, the collect's stock read) the page overlaps by 158 — 42 page rows are one-way
  follows (press/public accounts), 54 real followers are absent from the page, and ZERO page
  rows are followers the account does not follow. (The mobile app's Close Friends picker is
  follower-based; the web settings page is a different surface and follows the older model —
  a user who formed their expectation in the app can be surprised by this.)
- **Render cap: AT MOST 200 rows (2026-11-22, verified).** The account follows 237; the page
  renders 200 rows (634×60 each: avatar, BOLD username span — NOT a link —, gray display
  name, a 24px `role="button"` "Toggle checkbox" circle at the row's right) and NOTHING loads
  the remainder: the settings panel scrolls in an inner app-shell div (NOT the window — window
  scroll APIs no-op on settings pages), and scrolling that container to the bottom (scrollTop
  11,521 of 12,421) twice changes nothing — no spinner, no load-more affordance, count stable
  at 200. So the 37 followed accounts beyond the cap never render as rows. The reconciliation
  must route ANY target the rendered 200 omits — a member to add OR a current CF member to
  remove in the un-rendered tail — through the exact-username search fallback below; on a
  large account (thousands followed) most of the list lives there. Same wbloks layout family
  as "Hide story from" (§5.1) — the same affordances, a DIFFERENT state.
- **State encoding:** the circle's icon-mask token: `circle-check__filled` (indigo background)
  = **IS** a Close Friend; `circle__outline` (gray) = is not.
- **The "add" flow:** making someone a Close Friend is CHECKING their row. For a person whose
  row does not render (past the 200 shown), the panel's Search box reaches them — but the box
  is a **GLOBAL people search, not an in-list filter** (unlike the "Hide story from" page's
  box): typing debounces ~0.5 s, the list unmounts to a spinner (~1–3 s), then matches render
  from the whole platform — the census query for the followed top row's username returned 46
  rows (the exact match first, then lookalikes such as janedoe845 / jane.doe,
  none of them followers of the account). A no-match query settles to a SILENT EMPTY list (0
  rows, no spinner, no "no results" text); clearing (Ctrl+A, Delete) runs the same debounce →
  spinner and restores the full list (~1.5 s). Because the results can be arbitrary global
  accounts, a search-result row is clicked only on an EXACT username match, with the row's
  username read back after the click; in the unfiltered list, every row is a followed
  account, and row re-finding after a re-render is a RE-SCAN, never the search box.
- **Remove affordance / commit semantics:** unchecking the circle; the pristine page renders NO
  Done/Save bar, and the subtitle ("We don't send notifications when you edit your close
  friends list") states no commit bar exists — consistent with the wbloks immediate-commit
  pattern (§5.1). The census never clicks a row; the supervised flow's read-back confirms.
- **No cap display** on the page (no "N of 5,000" counter found in the census).
- **Hydration:** rows + search box rendered ~2 s after domcontentloaded on the census run (the
  §5.1 ~3.5 s story-page figure is a typical, not a maximum — bounded poll, never one-shot).
- **Members who no longer follow the account:** indistinguishable in the census (a CF
  non-follower would render like any other row); the reconciliation's target function (in list →
  keep, not in list → uncheck) covers both cases.
- **In-panel search lifecycle (follow-up probes 2026-11-22):** the first census's final state
  (a list-area LOADING SPINNER after a no-match query + clear) is explained: every keystroke
  sequence — a matching query, a no-match query, or a clear — debounces ~0.5 s, swaps the list
  for a spinner, and re-fetches. Settled states: the filtered result (the census's match query
  settled to 46 global rows at ~3.5 s) or a silent empty list (no-match: 0 rows, no message
  text); a clear restores the full list in ~1.5 s. Bounded polls with a ~15 s deadline cover
  the observed range.

### 5.7 Blocked-accounts page (`accounts/blocked_accounts`) and the profile ⋯ menu

> **Live-verified by read-only census 2026-12-07** (ADR 0023 Phase 0; the account's own logged-in
> session, no account-changing click) **and by the Phase-5 supervised round-trip the same day**
> (block → re-collect → unblock against a real profile, every step read back and `externally
> verified`; the instrumented runs also settled the confirm-dialog question — see below). The
> agent file header carries the same census. Still unobserved: the blocked list's **empty state**
> (the test account had 165/166 blocked accounts throughout).

- **Location (web):** `https://www.instagram.com/accounts/blocked_accounts/` (also via the
  settings sidebar's "Blocked"). Direct navigation — no redirect, no login wall on a valid
  session. Live-verified.
- **Page composition:** the wbloks settings shell (same family as §5.1/§5.6): "Settings" sidebar
  plus a "Blocked accounts" panel that scrolls in an **inner div** (overflowY auto; the window
  never scrolls). **NO search box in the panel** — the sidebar's settings "Search" is a different
  input, not an in-list filter — and **no counter**: the panel's own text is the heading alone.
- **Hydration:** the heading renders ~0.3 s but the rows appear ~0.8–1.2 s after
  `domcontentloaded`, behind a spinner — a readiness gate must key on ROWS, never the heading.
- **Row anatomy (NO anchors at all):** the username is a **bold span** (fontWeight 600, black);
  the subtitle a gray span (fw 400 — e.g. "Includes other accounts they may have or create"); the
  avatar a background-image div. Inner divs carry `pointer-events: none` (the row is the clickable
  unit — the wbloks family of §5.1). The Unblock control is `div[role='button']` with
  `aria-label="Unblock"` (inner span fw 700).
  **AMENDED 2026-12-17 (probe `job-tmp/blocked-avatar-probe.mjs`):** the row avatar is a **native
  `<img>`** (44×44, signed fbcdn `src`, host `*.fna.fbcdn.net`) on all 166 rows — the
  "background-image div" note above is **stale** (superseded; the agent file header carries the
  same correction). The collect run reads the `<img>` src (CDN-host allowlist) and downloads the
  picture server-side at capture time (spec `data-collection`: profile pictures).
- **Render cap:** all rows render at once (165 on the census run); incremental bottom-scrolls add
  nothing (no lazy-load). Whether a cap exists above the list length is **unobserved** (the CF
  page's ~200 render cap, §5.6, suggests one may exist; 165 < 200 cannot tell).
- **Network census — NO REST endpoint (probe 2026-12-29, `job-tmp/probe-blocked-endpoint.mjs`,
  read-only, visible window, 166-row list):** the page does **not** fetch the blocked list via a
  REST endpoint. No `/api/v1/` GET call carries the list — the friendships endpoint behind the
  followers/following modals (§5.10) has **no blocked-list counterpart**. All 36 XHR/fetch calls
  observed during load are unrelated (settings dependencies, share-sheet, quick-promo, DM mailbox,
  reels tray, timeline, screen-time). The list renders client-side from the page document (SSR /
  wbloks shell, `PolarisBlockedAccountsSettingsRoute`); the wbloks framework loads the screen via
  `/async/wbloks/fetch/` (appid `com.instagram.portable_settings.privacy.blocked_accounts_v2` + a
  `blocked_accounts_reloader` action), not a data endpoint. Scrolling the inner div fires **no**
  data requests (all 166 rows already in the DOM; scrollHeight 1981px / clientHeight 900px).
  **Conclusion:** no REST fast path exists for the blocked channel — the DOM read (single-pass, all
  rows at once) is the only route, and it is already efficient (no scroll loop). The >166 render-cap
  question stays unobserved (the list length is below any suspected cap).
- **Blocked rows are absent from both relationship lists:** full modal scans on the census day —
  212 follower usernames + 239 following usernames, **zero overlap** with the 165 blocked.
  Blocking severs the follow both ways, so the blocked list is disjoint from followers and
  following; the app stores it as a third snapshot channel and never folds it into a direction.
- **Profile ⋯ menu (the block-state oracle):** the anchor's accessible text is "Options"
  (icon-only, NO aria-label) next to the username — but **the tag varies by page variant**: the
  Phase-5 run (/eminem/, 2026-12-07) found a `div[role='button']` (32×32; the text comes from an
  inner `svg[role='img']` titled "Options"), NOT a native `<button>` — a button-only anchor query
  timed out there on the first supervised attempt. Anchor queries must match
  `button, div[role='button']`. A trusted mouse click
  at a PREVIOUSLY measured center did NOT open it (layout shift between measure and click); an
  actionability-checked `ElementHandle.click()` opened it reliably. The menu is a plain div with
  **NO `role="menu"`/`role="menuitem"`** — the profile's links widget IS `role=menu` and must
  never be confused with it. Items are `div[role='button']` with plain text:
  - not blocked: **Block**, Restrict, Report, Share to..., About this account.
  - blocked: **Unblock**, Restrict, Report, Share to..., About this account.
  A blocked profile ALSO shows a native `<button>` "Unblock" in the action row (a not-blocked
  profile shows Follow) — a second read-back signal. Escape closes the menu.
- **Confirm dialogs — NONE OBSERVED (resolved by the Phase-5 supervised run, 2026-12-07):** the
  instrumented run (CONFIRM_DIALOG returning the matched button text) confirmed **zero dialogs in
  either direction** — the ⋯ menu's "Block" click and the blocked-page row's "Unblock" click both
  **commit directly** (the menu read-back flipped to "Unblock" and the row vanished with no
  dialog confirmed in between; the round-trip ran twice per direction, all verified). The
  app's dialog-settling machinery (verb-matched, post-click-only) stays as a safety net for
  layout variants; the read-back remains the decider. If a future layout reintroduces dialogs,
  the matched button text lands in the item result message — the durable history shows it.

---

### 5.8 Story viewing — tray, viewer, and view-receipt mechanics (web)

> **Live-verified by read-only probes 2026-12-07** (probe generations v3–v7;
> account `example.self`; targets `example.followed` + the home tray; probe scripts
> in `packages/infrastructure/job-tmp/story-probe*.mjs`, gitignored — the raw
> output dumps were removed 2026-12-16 because they carried signed fbcdn URLs;
> the findings below are the record). This is
> the census behind the story-viewing feasibility investigation (matrix row o):
> can a follower's stories be viewed WITHOUT triggering the view receipt?

- **Home tray = discovery source, zero receipts.** The home page's SSR ships a
  `"tray":[…]` array in its embedded JSON (~975 KB into the document): per user
  `{id, reel_type:"user_reel", seen (0 | timestamp), latest_reel_media,
  expiring_at, ranked_position, user:{pk, username, profile_pic_url}}` — i.e.
  WHICH users have active stories plus the viewer's seen-state, but NO story
  items. DOM mirror: `DIV[aria-label="Story by <username>, not seen|seen"]` in
  the top strip (divs, not anchors — anchor-based selectors find nothing).
  Hovering a tray item does NOT preload items (no bucket query fires; v6).
- **Profile visit (no click) = zero receipts, no items.** The profile page's
  SSR (1.2 MB) contains no story bucket, and neither do its ~15 GraphQL XHRs
  (v4: 15 doc_ids, none the bucket query, none story content). The active-story
  indicator is the RINGED avatar: a `SPAN` with `cursor:pointer` wrapping the
  150×150 `img[alt="<user>'s profile picture"]`. The profile SSR embeds
  `"profile_id":"<user id>"` (page_logging params) — the stable user-id anchor
  (the `"pk"` form does not appear; `"id"` appears only deep in render props).
- **Opening the viewer records the view — the record is player-driven.** A
  trusted click on the ringed-avatar wrapper navigates to `/stories/<user>/`
  and mounts the player (video via `blob:`/MSE over signed fbcdn segments;
  images via fbcdn URLs). The request chain (v4 timeline): bucket query
  `xdt_api__v1__feed__reels_media` (doc_id 39989351314045574, vars
  `{reel_ids_arr:[<user id>]}`) → ~300 ms later the RECORD mutation (doc_id
  26234228992942885, vars `{reelId, reelMediaId, reelMediaOwnerId,
  reelMediaTakenAt, viewSeenAt}`) fires PER STORY ITEM while the player is
  mounted. The bucket response carries the full items: `{pk, media_type
  (1=image, 2=video), product_type:"story", taken_at, video_duration,
  image_versions2.candidates[].url, video_versions[].url}` — signed fbcdn URLs
  that expire. `ajax/bulk-route-definitions` lists every item's route
  (`/stories/<user>/<mediaId>/`); `video/unified_cvc` is playback telemetry
  (it also fires on home-feed video previews) — NOT a receipt. Across every
  probe run that never opened the viewer (v3 P1, v5, v6, v7): ZERO record
  mutations — profile visits, hub visits, and failed bucket fetches are all
  receipt-free.
- **The bucket is unreachable outside the player — this is the wall.** The
  bucket query was replicated from the page context across 7 variants (v5–v7):
  bare/subset fetches (with or without the embedded `csrf_token` as `fb_dtsg`,
  with or without the trailing-slash-free path) → a 632 KB app-shell HTML
  (routing rejection); the FULL field passthrough (all 27 form fields the site
  sends — `av, __user, __req, fb_dtsg, jazoest, lsd, __csr, __dyn,
  server_timestamps, …` — plus every settable captured header) → the same HTML
  shell when the captured one-time `x-fb-entry-nonce` was replayed, and
  GraphQL error 1357004 ("Please try closing and re-opening your browser
  window") when the nonce was stripped. Instagram patches `window.fetch` in
  its own bundle and mints a fresh per-request nonce; getting past that layer
  means reverse-engineering their anti-bot request minting — which is stealth,
  forbidden by the `browser-agent` spec and ADR 0013. **Verdict: no honest
  mechanism surfaces story items without mounting the player.**
- **No incognito surface exists.** The `/stories/` hub served no story items
  (SSR scan: no `product_type:"story"`; the probe's ring selectors matched 0
  elements — hub rendering not investigated further), and no tray/hub/profile
  interaction serves items receipt-free. Blocking the viewer (user-excluded)
  and suppressing/intercepting the record mutation (spec-forbidden) are the
  only remaining "mechanisms" — both off the table.
- **The story page's own SSR is meta-only (v8, 2026-12-07).** A same-origin
  GET of `/stories/<user>/` from the page context (no navigation, no JS, no
  player — zero record mutations, verified) returns a 477 KB client shell for
  a user WITH an active story (the SSR `<title>` is personalized: "Watch this
  story by … before it disappears"): no `product_type`/`items`/`taken_at` in
  raw or escaped form, no CDN urls at all, and `og:image` is the user's
  PROFILE PICTURE. The page's React resource list includes
  `SecuredActionTriggerWithEncryptedContext.react` — the item data is fetched
  client-side behind an attested-request layer, never server-rendered. The
  legacy `?__a=1` json parameter on the same URL returns the same error
  1357004 wall. The home tray carries NO `cover_media`/`image_versions`
  either — pure metadata. **Web verdict: story items are served ONLY to the
  mounted, attested player; no receipt-free web path to the items exists.** [AMENDED 2026-12-15/16 — probe v9 blocks the view-record mutation while the player is mounted, so a receipt-free path DOES exist; see the probe-v9 bullet below]
- **Media URLs are server-side fetchable.** Bun `fetch()` (no browser, no
  CORS) of a captured story image URL: `200 image/jpeg`, ~68 KB (v4). A
  loopback media proxy is viable; signed URLs must never reach the dashboard
  or the repo (the secret scanner rejects fbcdn/cdninstagram URLs with query
  strings).
- **The view-record CAN be blocked — silent viewing is achievable (probe v9,
  2026-12-15/16; probe script `job-tmp/story-probe9.mjs`, gitignored — raw
  output dumps removed 2026-12-16, they carried signed fbcdn URLs).** This
  AMENDS the 2026-12-07 "private viewing NOT achievable" verdict above: the
  bucket is still unreachable outside the player, but the player CAN be mounted
  with the view-record mutation blocked. A `page.route()` handler aborting the
  record mutation — matched STRUCTURALLY on its `viewSeenAt` variable, not by
  doc_id — while the player is mounted suppresses the view: the author-side view
  list stayed empty (user-confirmed on a NON-FOLLOWED public account) and the
  viewer-side seen-state stayed unseen (the red ring persisted). The client did
  NOT retry the aborted mutation (one abort per item) and the player did NOT
  break (video played to completion, no error UI). `graph.instagram.com/
  logging_client_events` telemetry still fires (residual detection risk —
  accepted and disclosed). **The bucket query's doc_id is UNSTABLE** — it differs
  across runs (`39989351314045574` → `29740604962242354` → `29794010376906065`),
  so the bucket must be matched structurally (`reel_ids_arr`), never by doc_id;
  the record mutation's doc_id (`26234228992942885`) was stable across all runs.
  Media downloaded cleanly server-side (image + video). This is EXPERIMENTAL —
  an opt-in, per-run-consented request-interception carve-out (ADR 0024; spec
  `story-viewing`), not an authorized capability.
- **The disclosure interstitial gates the player for some authors
  (2026-12-16, user screenshot — intermittent, A/B rollout; exact DOM not
  probed).** Opening some authors' stories shows a centered overlay inside the
  viewer — "View as <viewer>?" + "<author> will be able to see that you viewed
  their story." + a single "View story" button — and the bucket query (and the
  record mutation) only fire AFTER that button is clicked. The agent clicks
  through it (trusted mouse at the measured centre; semantic exact-label match
  on "View story"/"Ver historia", never class tokens) while waiting for the
  bucket. The click is read-gesture-equivalent (it changes nothing on the
  account) and is reported in the item result. Without the click-through those
  runs report no media captured — the interstitial is the gate, not a
  failure of the block.
- **The bucket moved into the page document (probe v10, 2026-12-16).** The
  story-items bucket no longer arrives as a capturable `/api/graphql`
  response — it rides the story-viewer PAGE DOCUMENT's SSR `data-sjs` script
  blob: a ServerJS `require` call nesting
  `…__bbox.result.data.xdt_api__v1__feed__reels_media.reels_media[].items[]`
  — the same reel shape (author at each reel's `user.username`; items carry
  `pk`, `media_type`, `taken_at`, signed fbcdn `image_versions2`/
  `video_versions` URLs; 5 items observed, `product_type:"story"`). The old
  `reel_ids_arr` GraphQL fast path never resolved — a live run downloaded 0
  items. Page-HTML extraction is therefore the PRIMARY capture source; the
  GraphQL bucket capture is kept as a FALLBACK. Two red herrings in the same
  blob: `timeline_connection` (home-feed clips, `product_type:"clips"`, a
  DIFFERENT user — never resolve on it) and `reels_tray` (author avatars
  only). Also observed: under direct `/stories/<user>/` navigation the player
  may not mount (0 video elements) — the record mutation then never fires and
  no view is recorded (the block is still installed; the run reports "no
  view-record mutation fired").
- **Tray re-census 2026-12-17 (story-tray-probe; add-story-tray-scan Phase
  0).** The home SSR still ships the `"tray":[…]` array — now inside an
  `application/json` script tag, present at `domcontentloaded` (55 entries,
  0 parse errors). The core per-user shape is UNCHANGED from the 2026-12-07
  census (`{id, reel_type:"user_reel", seen, latest_reel_media, expiring_at,
  ranked_position, user:{pk, username, profile_pic_url}}`); the new keys are
  additions, not drift (top level: `has_besties_media`,
  `latest_besties_reel_media`, `muted`, `seen_ranked_position`,
  `latest_wearables_reel_media_long`, `unseen_wearables_media_igids`,
  `__typename`; user: `live_broadcast_visibility`, `live_broadcast_id`,
  `is_unpublished`, `id`, `hd_profile_pic_url_info`, `latest_reel_media`,
  `reel_media_seen_timestamp`). **Seen-state semantics:** `seen` is the
  last-view timestamp of the reel — the current story is unseen when
  `seen === 0 || seen < latest_reel_media` (21/55 unseen on the census run);
  the DOM `not seen|seen` label matches that rule 12/12. **The DOM mirror
  renders only the first 12 tray items** (`ranked_position` 1–12, hydration
  ~2.7 s) — a partial mirror; the SSR blob is the COMPLETE source (all 12 DOM
  users ⊆ SSR). `ranked_position` is present on every entry, monotonic, with
  no duplicate user pks — no de-duplication or ordering needed.
  `profile_pic_url` carries a query string (fbcdn avatar URL) — it must not
  be embedded in committed fixtures (secret scanner); loopback-only delivery
  is fine. **Receipt-free re-confirmed:** `viewSeenAt`=0, `reels_media`=0,
  `reels_tray`=0, `unified_cvc`=0 across the run (170 requests), with no
  request interception installed.

### 5.9 Direct threads — inbox, thread load, and the "Seen" read-receipt mechanics (web)

**Live-verified 2026-12-18** (probe `packages/infrastructure/job-tmp/dm-probe.mjs`, gitignored;
raw dumps removed after review — they carried message text; report metadata in
`job-tmp/dm-probe-out/report.json`). Test thread `12345678901234567`, account
`example.self`, visible session. Change `add-silent-dm-reading`, ADR 0025.

**The "Seen" receipt is a GraphQL mutation — NOT a WebSocket frame.** Opening a thread with
unread messages fires TWO `/api/graphql` POSTs; every realtime WebSocket connection in the run
(11–16 across runs) showed `sent: 0` — the client never sends a frame over the socket:

- `xig_direct_item_seen_mutation_with_slide_messaging_response` — variables
  `{data: {item_id, message_id}, metadata}`; response carries `participant_eimu_id` +
  `watermark_timestamp_ms` (the receipt watermark).
- `xig_direct_mark_read_id_validation` — variables `{data: {message_id,
  message_timestamp_ms}, metadata}`; response is a bool.

**Structural match (never doc_id).** Both mutations carry EXACTLY the variable pair
`{data, metadata}` once `__relay_internal__*` relay flags are stripped — a distinctive
signature (no other Direct request in the capture uses that pair). The nested `data` shape
(`{item_id, message_id}` / `{message_id, message_timestamp_ms}`) is a deeper structural marker.
Gotcha that invalidated the first run: the thread-messages query carries the relay flag
`__relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider` whose NAME contains
"Seen"/"ReadReceipts" — raw-substring markers matched it and aborted the MESSAGES QUERY (48×)
instead of the receipt. Strip relay flags before matching; verify the messages query is never
flagged.

**Blockability CONFIRMED.** With a structural abort handler installed before navigation
(`--block-only` run, fresh unread message): both receipt mutations aborted (one abort each),
ZERO client retries (no retry storm), the thread still rendered, and messages were captured.
Sender-side verdict: the second account confirmed "Seen" did NOT fire — the blocked mutations
were the only read-marking path. The block is reported as APPLIED by the agent, never as
externally verified (the author-side seen state is not read by the app).

**Thread-load marks read as a side effect.** The receipt fires when a thread with UNREAD
messages opens; an unblocked open fires it and marks the thread read (observed: both receipt
mutations fired in the unblocked observe phase, none in the subsequent blocked phase — no
unread left to mark). A silent-read run therefore needs the interception active from the FIRST
thread open.

**Capture source = GraphQL response, NOT SSR `data-sjs`** (differs from story viewing, §5.8).
Messages arrive via the `get_slide_thread_nullable` query → `slide_messages.edges` (each edge:
`node` with message fields). The thread page document is a client-rendered shell for messages —
Direct uses OBFUSCATED class names (zero `data-testid`, zero `class*="message"`, zero
`role="listitem"` in the captured document); the only DOM render signal is the message composer
(`role="textbox"`). The GraphQL capture is the authoritative "messages loaded" signal.

**Inbox is enumerable READ-ONLY — and receipt-free.** The thread list arrives via the
`get_slide_mailbox_for_iris_subscription` GraphQL response → `threads_by_folder.edges` (80
threads in the census run; each edge's `node.as_ig_direct_thread` carries `thread_id`, `users`,
`marked_as_unread`, `slide_read_receipts`, `last_activity_timestamp_ms`, `thread_title`,
`is_group`). It is NOT in the DOM as `/direct/t/` links (0 found — the inbox is a client-rendered
shell too). Loading the inbox fired ZERO receipt candidates: discovery never opens a thread and
never marks anything read.

**The inbox preview is the OTHER participant's last message** (2026-12-19, live feedback + shape
census). The LIVE mailbox thread's `users[]` carries ONLY the OTHER participant — the viewer is NOT
in it (it is identified via `viewer_id` + `viewer`) — and the preview message nodes' `sender_fbid`
is the INTEROP messaging id (`viewer.interop_messaging_user_fbid`), NOT the user PK. So the logged-in
user is identified by a SET of the viewer's known ids: the username (read from the LIVE session —
the nav bar's profile link, READ_SELF, the same identity source the collect flow uses — falling back
to the account's stored username) matched case-insensitively against `users[]`, PLUS `viewer_id`,
`viewer.id`, and `viewer.interop_messaging_user_fbid`. The preview is the most-recent message whose
`sender_fbid` is NOT in that set. (Username matching ALONE never found the viewer live — the viewer
is absent from `users[]` — so every preview fell back to the most-recent message, the user's own:
the live failure of 2026-12-19, fixed by the viewer-id set.) When no id source matches, the preview
falls back to the most-recent message (never fabricate an identity); a thread whose only preview
messages are the user's own previews empty. Only the inbox preview is filtered — the thread read
still captures ALL messages.

**Message text is sensitive** (design D10): never logged; raw dumps live only in gitignored
`job-tmp/` and are deleted after review.

**Thread-id matching gotcha** (live failure 2026-12-18, account "Example Viewer", post-probe):
opening a thread fired the receipt (the block applied) but **0 messages matched** — the message
nodes in the `get_slide_thread_nullable` response carried no `thread_fbid` (or one that did not
match the inbox `thread_id`). The capture now has a **thread-context fallback**: when the nodes
carry no id but the response's thread object (`as_ig_direct_thread.thread_fbid`) does, the
messages are attributed to that thread (guarded against inbox listings — a `threads` array means
per-thread previews from MANY threads). Thread ids are normalized to strings (a numeric id above
`MAX_SAFE_INTEGER` loses precision at `JSON.parse`; Instagram sends large ids as strings). The
capture logs secret-free diagnostics (counts + the target thread id, never text) that localize a
0-message capture.

**Reel/GIF/link messages carry an `xma` rich-link preview** (shape diagnostic 2026-12-18,
post-probe). The message node's `content.xma` carries `preview_image.url` (the thumbnail;
`xmaPreviewImage.url` is an alternate key), `header_title_text` (the card title), and
`target_url` (the tap-through permalink). There is NO `image_versions2` /
`video_versions` / `gifv_versions` on these nodes — the preview thumbnail is the only media. The
thumbnail URL is a SIGNED fbcdn URL: the agent downloads it SERVER-SIDE to the per-run temp folder
(mirroring story viewing, §5.8), so the signed URL never crosses the agent boundary, reaches the
database, logs, or API — the row carries a local temp path only. Media is SESSION-ONLY (purged at
startup; the viewer degrades to a placeholder once the file is gone). Minimal `xma` nodes
(caption/eyebrow only, no preview image) yield no thumbnail — never fabricated.

The `target_url` (tap-through) is the thumbnail's opposite: a PUBLIC `https://www.instagram.com/
reel/…` permalink, so it MAY cross the agent boundary and PERSIST with the row (migration v9
`media_target_url`). A host guard stores it ONLY when it is an https instagram.com URL — a signed
fbcdn URL or any other host is rejected (never stored). The viewer renders the preview card as a
link that opens the tap-through in a new tab; a message without a safe tap-through renders a plain,
non-clickable card.

**GIF-picker GIFs/stickers are a DIFFERENT shape — `animated_media`, NOT `xma`** (shape diagnostic
2026-12-19, live run). A GIF sent from the picker carries `content.animated_media` (an array); its
first item has `attachment_webp_url` (the WebP the viewer renders), `preview_cdn_url` (a preview
fallback), `attachment_mp4_url` (the MP4), `alt_text`, and `is_sticker`. There is NO `xma` and NO
tap-through on these nodes. The WebP is a SIGNED fbcdn URL — downloaded SERVER-SIDE exactly like the
`xma` thumbnail (never crosses the agent boundary / DB / logs / API; the row carries a local temp
path only; session-only). The capture prefers `attachment_webp_url` and falls back to
`preview_cdn_url`; `alt_text` is the card title. This is why a picker GIF renders as a preview card
(it was invisible before — `mediaOf` only looked at `content.xma`).

**Emoji reactions ride the message node** (shape diagnostic 2026-12-19, live run). A reacted-to
message carries `reactions` (an array); each item has `reaction` (the emoji), `sender_fbid` (who
reacted), `log_message_id`, and `reaction_timestamp_ms`. The capture records `{emoji, senderFbid}`
per item (a reaction without a non-empty emoji is skipped — never fabricated). Reactions are message
metadata, so they PERSIST with the row (migration v10, a JSON column — unlike session-only media);
they are not sensitive like message text (D10) — a user id, the same kind the message sender already
carries. The viewer aggregates them by emoji (a count when more than one person reacted with it).

**Voice messages are a THIRD media shape — `audio_attachments`, NOT `xma`/`animated_media`** (shape
diagnostic 2026-12-19, live run). A voice message carries `content.audio_attachments` (an array);
its first item has `attachment_cdn_url` (the audio), `waveform_data` (an array of amplitudes), and
`playable_duration_ms`. The audio is a SIGNED fbcdn URL — downloaded SERVER-SIDE exactly like the
`xma` thumbnail (never crosses the agent boundary / DB / logs / API; the row carries a local temp
path only; session-only; a failed download is silent). The waveform amplitudes + playable duration
are message metadata (like reactions), so they ride the row (migration v11); the capture validates
them (an array of finite numbers capped at 256 entries; a finite duration ≥ 0 — malformed/absent →
null, never fabricated). The viewer renders an Instagram-style audio card (play/pause + waveform
bars + duration label) backed by the local temp file via the unchanged `/:id/file` endpoint; a
neutral placeholder when the amplitudes are absent (the card still plays).

### 5.10 Third-party profile scans — private wall, not-found, and list modals (web)

**Live-verified 2026-12-23** (probe `packages/infrastructure/job-tmp/tracking-probe.mjs`,
gitignored; report metadata in `job-tmp/tracking-probe-out/report.json`). Targets: a public
profile (`instagram`), a private profile the session does NOT follow, a private profile it
DOES follow, and a deliberately nonexistent username. Visible session, read-only — the only
clicks are the read gestures a person makes (opening list modals via their counts). Change
`add-account-tracking`. The agent had only ever scanned the user's OWN profile before this.

**A third-party PUBLIC profile header renders the SAME combined stat form as the own profile**
("8,692 posts | 684M followers | 191 following" — number+label in one element), so the
existing header-count reader works unchanged. Hydration ~0.9–2.5s after `domcontentloaded`
(bounded poll, never one-shot — same rule as every other live page).

**The PRIVATE WALL reads "This profile is private"** (NOT "This account is private" — the
own-profile wording differs) followed by "Follow to see their photos and videos." The header
counts ARE visible on the wall (78 followers / 1,334 following / 15 posts on the probed
target) — a counts-only snapshot is a complete read. The followers count element still exists
at a clickable position, but clicking it opens NOTHING (the list is walled) — the wall is
detected by the TEXT, not by a failed click.

**A PRIVATE target the session FOLLOWS has NO wall text and BOTH list modals open with rows**
(lazy-loaded, ~12 rows rendered initially) — its lists ARE scannable. The scan path is
therefore driven by the OBSERVED wall (text present / modal opens), never by a stored privacy
flag: a followed private target takes the full-list route.

**The profile's user-data GraphQL query carries the target's TRUE `is_private` flag** — census
2026-12-25 (probe `job-tmp/probe-privacy.mjs`, gitignored; artifacts in the session temp dir).
The followed-private target (`isgaste`) reads `data.user.is_private: true` with
`friendship_status.following: true`; the public control (`instagram`) reads `false` at the same
`.data.user` path. This is the authoritative privacy signal, independent of the follow state —
the wall text alone cannot detect a followed-private target (it sees "no wall"). The response
rides `/api/graphql` with content-type `text/javascript` (Instagram wraps GraphQL in JS), so it
must be matched BY URL, not content-type. The page fires MANY other GraphQL queries (timeline,
highlights, suggested users) that also mention the username, so the match is the response whose
TOP-LEVEL `data.user.username` equals the target. The page HTML's single `is_private` occurrence
is the VIEWER's own account — never the target's. The scan reads this during navigation
(`captureProfilePrivacy`), so a followed-private target reports its ACTUAL privacy; the scan path
is still driven by the observed wall (the lists are captured for a followed-private target), and
a missing signal falls back honestly to the wall-based result (never fabricated).

**Third-party list-modal rows carry the same structure as the own profile's** (new top-level
body child, inner card `role="dialog"`, title "Followers"/"Following"; avatar link + username
link + action button), but the action button reads "Follow" (or "Following" when already
followed) — NOT "Remove" (that is the own-followers-list button). Row avatars ride
`instagram.ffon1-1.fna.fbcdn.net` — inside the avatar cache's `.fbcdn.net` allowlist, so the
existing collect-time avatar capture (design D9) works for third-party rows unchanged. **But some
row avatars are Instagram's default gray placeholder** (accounts with no picture), served
identically — a real CDN `<img>` with **no DOM or URL signature** distinguishing it (live probe
2027-01-01). The avatar cache detects these by **image content** (low unique-color count +
near-zero mean saturation) and skips them, so a no-picture account reports `hasProfilePic: false`
rather than `true` (spec `data-collection`: default placeholder avatars are not cached; applies to
every avatar read, own-account and third-party alike).

**A LARGE list lazy-loads only a few rows per scroll** (observed in a live scan 2026-12-23: a
target with a 2306-row following list loaded ~3 rows per scroll-to-bottom, so one full pass needs
~770 scroll iterations, and the lazy loading can pause for seconds mid-list without being
exhausted). The scan's scroll bound must accommodate large lists, and a pass that ends on the
iteration cap must not retry (re-opening restarts from the top and cannot catch up) — a stall end
still retries.

**A VERY large list hits a HARD per-dialog-session lazy-load cap (~1500–1650 rows)** — census
2026-12-24, two live probes (`job-tmp/probe-following.mjs`, `job-tmp/probe-reopen.mjs`) on the
same 2306-row following list. The DOM genuinely holds only that many rows: `scrollHeight` grows
in lockstep with the rendered row count (the list is **NOT virtualized** — there is no hidden
backlog to scroll into). The stall is a **hard cap, not a trigger or a transient pause**: a scroll
nudge (up + back) does NOT resume it, a 2-minute wait does NOT resume it, and a **re-open re-feeds
to ~the SAME stall point** (1573 rows vs the first pass's 1580) — the accumulated union never
grows across re-opens. **No retry strategy can exceed the cap through this modal.** The scan
therefore treats a RETRY pass that adds NO new rows as a hard cap and ends the retry loop (the
re-open re-feeds the same rows; further retries are futile) — analogous to the iteration-cap skip.
A transient stall still retries (the union grows on the fresh pass). The capped capture is reported
honestly (`metTotal: false` → `reason: "incomplete"`), never a fabricated full list.

**The scan skips the wasted re-scroll retry with a cheap resume-test** — the hard-cap confirmation
above costs a full blind re-scroll (~6 min on a 2300-row list) before the no-growth check can fire.
Because a hard cap never resumes on a scroll nudge or a wait (census above), the SCAN path now runs
a bounded scroll-nudge + wait probe (`resumeProbe`, `COLLECT.resumeProbeIterations` = 8, scaled by
the collect delay) BEFORE committing to the re-scroll: no growth within the budget → the hard cap,
so the retry is skipped (it cannot grow the union); growth → a transient pause, so the retry
proceeds as before. This cuts a capped list's confirmation from ~6 min to seconds. The probe is
gated to the SCAN path (`opts.resumeTest`): the own-account COLLECT path keeps the unconditional
retry, because a wrongly-skipped transient stall there is a hard **error**, while a scan's worst
case is an honest `partial` capture.

**The cap is SERVER-SIDE, not a DOM-rendering limit** — census 2026-12-24, network-level probe
(`job-tmp/probe-gql3.mjs`, same 2,307-row following list). The list lazy-loads via the REST
endpoint `GET /api/v1/friendships/<user_id>/following/?max_id=<cursor>` (~12 users/page,
`application/json`, a `users[]` array) — **NOT GraphQL** (the `/api/graphql` traffic during a scan
is unrelated: quick-promo / credential queries). The server paginated cleanly to `max_id=2304`
(≈ the 2,307 header total) across 194 responses, delivering 2,306 usernames — but only **1,569
were UNIQUE** (737 were re-delivered duplicates). The DOM rendered exactly those 1,569 (the network
unique count equals the DOM row count, to the row). **The server stops surfacing NEW users at
~1,569 and re-delivers users it has already sent** — so the ~1500–1650 ceiling is a server-side
limit on unique enumeration, not something the modal, the DOM, or the scroll hides. **The fast path
EXCEEDS the cap** — live probe 2026-12-28: a 2312-following list captured **2305/2312 (99.7%
complete)** via the direct API with `count=200`, while the modal's single pass captured only 1575
(68%). The ~1,569 "cap" is a **modal/DOM/single-pass limit**, not a server-side hard ceiling — the
fast path's multi-open API accumulation goes past it. (A direct `page.evaluate(fetch)` call is still
browser collect — it does NOT cross the "browser collect is the sole data path" boundary; the
2026-12-27 census below shows it works with one header.) The fast path runs for **ALL list sizes**
(the gate was removed in `extend-direct-api-fast-path-large-lists`), and with `count=200` it is
**4.3× faster** than the original `count=12` (210s vs 900s for a 2312-following list).

**The direct REST call WORKS with a single header — the 400 was a missing `x-ig-app-id`** — census
2026-12-27 (probes `job-tmp/probe-friendships-request.mjs`, `probe-friendships-headers.mjs`,
`probe-friendships-xhr.mjs`, gitignored; the viewer's OWN profile, visible session, read-only —
the only click is opening the followers modal via its count). The list modal paginates over
`GET /api/v1/friendships/{userId}/{label}/?count=12&search_surface=follow_list_page` (first page),
then `?count=12&max_id=<cursor>&search_surface=follow_list_page` — each response
`{users[~12], has_more, next_max_id}` (resource type `xhr`; the modal also fires
`POST /api/v1/friendships/show_many/` per page for follow-state metadata, which enumeration does
not need). A direct `fetch()` to the same URL returned **400 `{"message":"useragent mismatch"}`**
until it carried **`x-ig-app-id: 936619743392459`** (Instagram's static web app ID) — with that
ONE header the call returns **200** and paginates cleanly via `max_id` (page 2 → 200, 12 users).
**NOT required:** the CSRF token (`x-csrftoken`), `x-requested-with`, `__a=1`, or the per-session
claims (`x-ig-www-claim`, `x-asbd-id`, `x-web-session-id`) — the modal sends them, but a bare call
with only `x-ig-app-id` + the automatic same-origin cookies succeeds. **Request type is
irrelevant:** fetch AND XHR both return 200 with the header (an earlier "XHR fails" reading was a
probe bug — the header was never attached). The direct call via `page.evaluate(fetch(...))` is
still **browser collect** (the user's own session, same-origin cookies) — it does NOT cross the
"browser collect is the sole data path" boundary. **The fast path EXCEEDS the modal's cap** — live
probe 2026-12-28: a 2312-following list captured **2305/2312 (99.7% complete)** via the fast path
with `count=200`, while the modal's single pass captured only 1575 (68%). The ~1,569 "cap" is a
**modal/DOM/single-pass limit**, not a server-side hard ceiling. The fast path runs for **ALL list
sizes** (the gate was removed), and with `count=200` it is **4.3× faster** than the original
`count=12` (210s vs 900s). The API supports `count` up to ~200–300 (live probe: count=300/500 fail
with `direct_failed`, count=200 works).

**SMALL lists (< ~1500) stall by a DIFFERENT mechanism — a per-open slice that multi-open
accumulation converges** — census 2026-12-26, live probes on a small target (`anthony._.cantore`,
83 followers / 97 following; read-only, visible window). The header total DISCRIMINATES the two
stall mechanisms: at/above ~1500 the stall is the server-side unique-enumeration cap above (a
re-open re-feeds the SAME rows, the union never grows); BELOW ~1500 the stall is a **per-open
slice** — the modal lazy-loads a ~75-row prefix and then the bottom `role="progressbar"` spinner
stalls forever, BUT the server **re-orders the list on every open**, so each re-open yields a
DIFFERENT slice and the union across opens converges to the full list. Evidence: four re-opens of
the 83-follower list grew the union 75 → 81 → 82 → 82 (82 = the 83 header total minus one
unreachable row) — the union GROWS across re-opens, the opposite of the hard cap. The scan
therefore rides small-list stalls with **multi-open accumulation**: `COLLECT.hardCapMinTotal`
(1500) gates the resume-test to large lists only (a small capped list would misread the slice
stall as a hard cap and skip the very retry that grows the union), and a small list re-opens up
to `COLLECT.multiOpenMaxRetries` (8) times until an open adds nothing new (the existing no-growth
check) or the union is fully loaded. A small list finishes definitively when
`seen.size >= expectedTotal - (self ? 1 : 0)` — the collect path drops the viewer's own row, so
its union maxes one below the header total; the scan path passes `self: null` (the viewer is not
excluded). A fully-loaded small list reports a definitive `scanned` capture (reason `null`) — the
movement basis the dashboard needs — instead of an honest-but-useless `partial`.

**The direct API's single cursor pass reads only the FIRST slice — the fast path must re-open** —
census 2026-12-27 (live scan of `anthony._.cantore`, 82 followers / 97 following, read-only). The
direct `max_id` pagination stopped at `has_more=false` after **74/82 followers** and **82/97
following** — `has_more=false` ends the current ~75-row SLICE, not the whole list, because the
server re-orders the list per open (the mechanism above). The modal converges only by RE-OPENING
(followers 74 → 81 → 81; following 85 → 93 → 95 → 95). The fast path therefore **re-opens the
enumeration** — reset the cursor, re-paginate, accumulate the union across opens — mirroring the
modal's multi-open mechanism below `hardCapMinTotal` (budget `COLLECT.multiOpenMaxRetries` = 8;
ends on list-full / `max_reopens` / `no_convergence` / `max_list_ms`). API pagination is cheaper
per open than the modal's scroll (no dialog open, no DOM), so the fast path remains the faster
route. **Acceptance:** below the cap, a 99%+ capture (`metTotal`) is used; at/above the cap, a
CONVERGED run (`no_convergence` — a re-open added nothing: the server surfaced every member it
will) is accepted instead (the header total is unreachable for any method). Any other `done` end
(`max_reopens`, `max_list_ms`) falls back to the modal. The `direct_failed`/`restricted` rails are
unchanged.

**NOT FOUND renders fast (~0.4s):** title "Page not found • Instagram", body "Sorry, this page
isn't available. The link you followed may be broken, or the page may have been removed. Go
back to Instagram." No header counts; the URL stays `instagram.com/<username>/` (no redirect).
Detected by the body text, not the HTTP status.

**The rate-limit / "try again later" interstitial was NOT reachable** during this probe (no
restriction occurred) — its detection stays a bounded-poll text fallback with the honest
`rate_limited` reason; an unrecognized wall reports `incomplete`, never a fabricated success.

**The fast path is extended to OWN-ACCOUNT collect** — amendment 2026-12-29 (ADR 0028, change
`collect-direct-rest-fast-path`). The direct REST fast path previously ran only for third-party
tracked-target scans; own-account collect read the viewer's followers/following through the list
modal. The collect job now captures the viewer's IG user ID from the profile's user-data GraphQL
privacy signal (the same `captureProfilePrivacy` listener the scan installs before the own-profile
navigation — here the matched `data.user` is the VIEWER's own account, so the signal is the viewer's
own `user.pk`) and paginates `/api/v1/friendships/{userId}/{label}/` directly. The direct path is the
PRIMARY read for the viewer's own lists; the modal is the fallback. Two collect-specific additions:
**(1) avatar carry** — `carryAvatars: true` makes the API's `profile_pic_url` ride each row as
`avatarUrl` for the avatar-cache download at capture time (the signed URL is replaced by the local
cache key before it crosses the boundary — never persisted, never logged); tracking leaves the option
unset, so tracking rows carry no `avatarUrl` (unchanged). **(2) self-exclusion** — the API list
carries the viewer too, so collect drops `job.self` from the result and updates `capturedCount` (the
modal path excludes the viewer internally; the fast path must match to keep the finish-line check
honest). Acceptance mirrors tracking (98% `metTotal` OR converged; `direct_failed` → modal fallback;
`restricted` → hard stop, never fall back past a restriction). A missing viewer user ID
(privacy-signal timeout) skips the fast path and runs the modal. The blocked-accounts channel is out
of scope — no REST endpoint exists for it (§5.7); its DOM read stays.

**The friendships list's per-user field set — census 2026-12-30** (probe
`job-tmp/probe-friendships-fields.mjs`, the viewer's OWN followers + following, read-only, one page
each). Each `users[]` node carries `pk`/`id`/`strong_id__`/`pk_id` (the same numeric user id under
four aliases), `fbid_v2`, `username`, `full_name`, `profile_pic_url` (signed, ~564 chars),
`profile_pic_id`, `is_private`, `is_verified`, `account_badges` (array; empty on the sampled
accounts), `has_anonymous_profile_picture`, `latest_reel_media`, `reel_media_seen_timestamp`, and
`third_party_downloads_enabled`; the FOLLOWING list additionally carries `is_favorite` (the
Close-Friends / favorite flag). **NOT present:** `bio`/`biography` (per-user profile data — a
separate fetch, never in the list) and `followed_by` / `follows_you` / `mutual_followers` /
`friendship_status` (the not-following-back signal is NOT free here — it is computed by
set-differencing the followers vs. following lists). The top-level envelope is pagination/control
only (`has_more`, `next_max_id`, `page_size`, `big_list`, `groups`, `status`, etc.). Analysis-useful
free signals currently discarded: `pk` (stable cross-snapshot identity), `is_private`,
`is_verified`, `is_favorite`.

---

## 6. Platform automation restrictions (Q5)

### 6.1 Terms of Service

- **Instagram Terms of Use:** `https://help.instagram.com/581066165586110` [NEEDS-VERIFICATION —
  confirm current URL/wording]. The ToS contains a **Restrictions** section prohibiting, among other
  things, using **automated means** (bots, scrapers, automated access) to access or collect
  information from Instagram, and accessing the service in ways not expressly authorized. [Exact
  current wording NEEDS-VERIFICATION; the prohibition of automated collection is a long-standing,
  stable clause.]
- **Meta developer terms** additionally constrain Graph API usage to documented, approved purposes —
  and since no relationship/privacy endpoints exist, there is simply no API surface to use for this
  product's actions.

### 6.2 Documented enforcement behavior

- **Login verification challenges** ("suspicious login" / "unusual activity" prompts) triggered by
  unfamiliar environments, rapid activity, or pattern anomalies. [STABLE — widely documented by
  Meta's own Help Center in the context of security.]
- **Temporary action restrictions** (follow/unfollow/send-message caps) and **account
  restriction/disabling** for repeated violations. No official numeric thresholds are published —
  **do not invent them** (spec §16.3).
- **There is NO official statement authorizing third-party automation of a user's own browser
  session** (e.g., Playwright). Absence of authorization + the ToS automated-access clause is the
  governing constraint: automation of account-changing actions is at the user's own risk and is
  **out of scope for authorized behavior** in this product.

### 6.3 Safe posture for a Playwright-based visible browser

The browser integration (spec §16) must implement **all** of the following:

1. **Visible browser, real user login.** The user types their own credentials into Instagram's own
   login page inside the visible window. The app never stores, types, intercepts, or harvests
   credentials or session cookies.
2. **Dedicated, user-owned browser profile** per Instagram account; profiles are the user's,
   inspectable and deletable by the user; no remote debugging endpoints exposed.
3. **No stealth, no spoofing, no evasion:** no fingerprint spoofing, no CAPTCHA solving, no
   challenge bypass, no proxy rotation, no rate-limit circumvention, no unattended account-changing
   loops.
4. **User-initiated, human-paced actions only.** The app's role for external actions is: navigate
   the user to the right page, display the prepared list, let the user perform the action (or
   explicitly drive a single, confirmed action with the user watching and the ability to intervene —
   and even then this is a risk the user accepts, not an authorized capability), then stop.
5. **Hard stop on any challenge.** If Instagram shows a verification challenge, a "suspicious
   activity" interstitial, a rate-limit notice, or an unexpected page: stop the workflow, surface
   it, require explicit user review before continuing.
6. **No completion claims without evidence.** A click is not a verified result. External state is
   only re-confirmed through the next official data download or through read-only page inspection
   explicitly shown to the user (spec §12.5 states).
7. **Rate conservatism as a user setting, not a guarantee.** The user may set spacing between
   actions; the app must document that this _reduces_ but cannot _eliminate_ enforcement risk, and
   must never promise account safety.

---

## 7. Blockers and product implications

1. **B1 — No official read path for live relationship lists.** Only the data download provides them
   (point-in-time, async, stale-prone). Consequence: relationship analytics are snapshot-based by
   design; the UI must make staleness explicit (spec §11.4 already requires this). "Live" list views
   would require un-authorized automation → **do not build them as core features.**
2. **B2 — No authorized write path for any external action** (unfollow, remove-follower, story
   privacy, audience). All mutations are **native manual workflows**. ~~The entire feature set
   must be built as prepare → review → guide user → record → re-verify.~~ **Superseded in part by
   [ADR 0013](../adr/0013-supervised-visible-execution.md):** unfollow, remove-follower, story
   hiding, and story inclusion (ADR 0014) now also run as **supervised, visible, per-run-consented**
   actions the user starts and can stop — at the user's own platform risk, disclosed, not
   authorized. ~~Post audience remains the pure prepare → review → guide → record → re-verify
   flow.~~ The post-audience flow was **removed 2026-12-06
   ([ADR 0022](../adr/0022-remove-post-audience-feature.md))**: the platform fact (no per-person
   control for existing posts/Reels, §5.4) means the feature could never execute, so it was
   deleted rather than kept as a permanently user-guided stub. The platform fact (no authorized
   write path) stands unchanged.
3. **B3 — No bulk operations exist natively.** Batch unfollow / batch removal / mass story hiding
   can only be _prepared locally_; execution is serial and manual. Set user expectations accordingly
   (this is a core UX message, not an edge case).
4. **B4 — "Hide story from all followers" (spec §13) is Unsupported as stated.** Closest official
   behavior: switch the story audience to **Close Friends** (hides stories from all non-CF
   followers). Implement that as a documented alternative with clear disclosure that it is a
   different, coarser operation.
5. **B5 — Existing posts/Reels cannot be excluded per person.** Disclose plainly; offer the real
   controls (audience-level switch, Restrict, Block) with accurate semantics.
6. **B6 — OAuth is a dead end for this product's core.** It grants no relationship data and no
   mutations. Recommend: implement the data-download import as the primary channel; treat OAuth as
   an optional future read-only channel (profile/media) — do not invest in app review now.
7. **B7 — ToS automation risk is real and unmanaged by design.** Playwright is confined to
   navigation, guidance, read-only inspection, and user-watched single actions with hard-stop on
   challenges (§6.3). No stealth, ever.

---

## 8. Re-verification checklist (run when web access is restored)

Fetch each URL; confirm; then update the "Verified" cells and replace [NEEDS-VERIFICATION] markers.
Suggested search terms in parentheses.

1. `https://developers.facebook.com/docs/instagram-platform` — current API families, account
   requirements, what the Instagram-Login-based API exposes (incl. whether `followers.count`-style
   fields apply to non-business accounts). ("Instagram API with Instagram Login")
2. `https://developers.facebook.com/docs/developers/permissions-list?product=instagram` (or the
   Instagram permissions page) — exact current permission names and coverage.
3. `https://developers.facebook.com/docs/instagram-login` — current user-level OAuth flow, scopes,
   app review requirements.
4. Instagram Basic Display API retirement notice — exact sunset date/behavior.
5. `https://help.instagram.com/273933864637406` — current "Download your information" procedure:
   menu path, format options, delivery time, link expiry window.
6. Produce a **fresh real export** from a test account and confirm: ZIP layout, `followers.json` /
   `following.json` presence and shape, all record fields (§4.2 table), whether
   `id`/`timestamp`/`type` are present, completeness on a large list.
7. Instagram Help Center: story privacy ("Hide your story from specific people") — only the
   **story-composer audience modal** remains to verify (the standalone settings page was
   live-verified 2026-11-19, §5.1): modal path, multi-select, Done/save button, global vs
   per-story effect.
8. Instagram Help Center: "How to unfollow someone" — current web flow, confirmations.
9. Instagram Help Center: removing a follower / stopping someone from following — private account
   requirement, current web flow.
10. Instagram Help Center: post/Reel audience editing, Close Friends, Restrict, Block — current web
    flows and semantics for **existing** content.
11. `https://help.instagram.com/581066165586110` (Instagram Terms of Use) — current automated-access
    / scraping prohibition wording and any statements about third-party automation of user sessions.
12. Search: Meta official statements on browser automation / Playwright / "automated access"
    enforcement (login challenges, temporary locks) — to firm up §6.2.
13. `https://www.instagram.com/accounts/close_friends/` — live census per §5.6 (row structure,
    remove affordance, add flow, commit semantics, cap display, re-sort, hydration). This gates
    ADR 0015's execution mode (supervised apply vs. prepare-and-guide fallback).
14. Produce a **fresh real export** and confirm the Close Friends people file: presence, path
    (`connections/followers_and_following/close_friends.html`?), and shape (§4.2) — before the
    import parser consumes it (spec §13.5.5).

---

## 9. Source list

Official documentation referenced (all URLs to be re-confirmed per §8):

- Meta for Developers — Instagram Platform:
  `https://developers.facebook.com/docs/instagram-platform`
- Meta for Developers — Instagram permissions:
  `https://developers.facebook.com/docs/instagram-platform/permissions-list`
- Meta for Developers — Instagram Login: `https://developers.facebook.com/docs/instagram-login`
- Instagram Help Center — Download your information: `https://help.instagram.com/273933864637406`
- Instagram Help Center — Terms of Use: `https://help.instagram.com/581066165586110`
- Instagram Help Center — story privacy / unfollow / remove-follower / audience & Close Friends /
  Restrict / Block articles (topics; current URLs to be confirmed)
- Instagram Web UI flows as documented in the Help Center (see §5)

_No unofficial scraping guides were used as evidence. Where a detail could not be confirmed from
official sources in this session, it is marked [NEEDS-VERIFICATION] or [UNVERIFIED] rather than
asserted._
