# Design

## Context

See proposal.md — Why. The current state that shapes the approach:

- **The read path is already wired; the write path is dead.** `instagram_profiles.profile_pic_url`
  exists, `relationships.ts` / `blocked.ts` already read `profile?.profilePicUrl` into rows, and the
  dashboard already renders `<Avatar src={row.profilePicUrl}>` with an initials fallback. But the
  agent's row readers never look at avatars, `CollectedPerson` has no avatar field, and
  `browser-collect.ts` hardcodes `profilePicUrl: null`. So every list shows initials.
- **The tray scan is a different case.** It hotlinks a signed fbcdn URL because its result is
  ephemeral (never persisted). The lists ARE persisted, and signed avatar URLs expire and can carry
  session material — so they can never be stored the way the tray scan delivers them.
- **Live probe 2026-12-17** (`job-tmp/blocked-avatar-probe.mjs`): the blocked-accounts page avatar
  is a **native `<img>`** (44×44, signed fbcdn `src`, host `*.fna.fbcdn.net`) on all 166 rows — the
  2026-12-07 census note ("avatar a background-image div") is **stale**. The followers/following
  modal avatar is an `<img>` inside the row's avatar-link column (standard; confirm against the live
  DOM during implementation — see Risks).
- **Story-media precedent** (spec `story-viewing`, security review §14): signed URLs are downloaded
  server-side at capture time, rows carry local paths only, and a loopback token-gated endpoint
  serves the files. This is the established pattern for persisted signed-URL media.
- **`Bun.Image`** (Bun ≥1.3.14; repo runs 1.4.5): a built-in, lazy, chainable image pipeline —
  `resize` + `webp` + `write`/`bytes`. Zero npm dependencies, no native addon build step, and WebP
  encodes byte-identically on macOS/Windows/Linux (statically-linked codec). Verified working:
  400×400 PNG → 128×128 WebP q80 = 3.9 KB (~80% smaller).

## Goals / Non-Goals

**Goals:**
- The collect run captures a small profile picture for every collected person (followers, following,
  blocked) and makes it available to the dashboard.
- Signed URLs never reach the database, logs, or dashboard; the cache holds only small local files.
- Serve the cache loopback-only, token-gated, traversal-safe.

**Non-Goals:**
- The story-tray scan (stays hotlinked — ephemeral, per user direction).
- The account's OWN avatar (Accounts screen / profile picker) — out of scope.
- Orphan-file cleanup after a username rename (low priority; noted below).
- Refreshing an avatar when a user changes their profile picture (re-collect reuses the cache;
  deleting `<dataDir>/avatars/` forces a refresh).

## Decisions

### D1 — Download + process agent-side, during the collect run
The agent reads each row's avatar URL and downloads/processes it into the cache **before the job
reports `done`**; `collectResult` then carries local cache keys, never signed URLs. The signed URL
never crosses the JSON-RPC boundary — the same property the security review documents for story
media ("signed media URLs never leave the machine"). The download logic lives in a testable `.ts`
module (`avatar-cache.ts`) that the agent imports, exactly as it imports `story-capture.ts`.

*Alternative considered:* API-side download (the agent returns signed URLs in `collectResult`; the
collect use case downloads after `done`). Leaner agent, and the tray scan already lets avatar URLs
cross the boundary — but it weakens the documented property, widens the gap between `done` and
import, and the lists are persisted (so the story-media "download at capture" pattern is the closer
precedent). Rejected in favor of agent-side.

### D2 — `Bun.Image` resize + WebP (no new dependency)
Each downloaded picture is `resize(144, 144, { fit: "inside", withoutEnlargement: true })` then
`.webp({ quality: 80 })`, written to the cache. 144px comfortably covers the ~32–44px display at
2× retina; `withoutEnlargement` keeps small avatars from being upscaled. WebP at q80 lands most
avatars at ~3–8 KB.

*Alternatives considered:* `sharp` (native addon — complicates the single-file executable build,
ADR 0019/0020); `jimp` (pure JS but slow). `Bun.Image` is built-in, fast (off-thread), and adds
nothing to the bundle. The resize target is tunable (128–150) without changing the approach.

### D3 — Cache keyed by username: `<dataDir>/avatars/<username>.webp`
Username is the app's identity model (`un:<username>`; browser rows expose no platform pk). The
directory is 0700, files 0600 (matching the data-file invariants). A rename orphans the old file —
accepted (an optional prune can be added later; it does not affect correctness).

### D4 — Dedupe, bounded concurrency, per-item failure tolerance
Skip usernames whose file already exists (re-collects stay fast — only new users download).
Concurrency cap (~8), a small download size cap (~2 MB), a short per-request timeout, and per-item
failures reported but never thrown (a run with one bad avatar still delivers the rest) — mirroring
`downloadStoryItems`. The collect run's wall clock grows by the download phase; with dedupe this is
near-zero on re-collects and bounded on the first (within the 15-minute collect timeout).

### D5 — CDN-host allowlist (SSRF guard)
Only `https:` URLs whose host ends in `fbcdn.net`, `cdninstagram.com`, or `lookaside.instagram.com`
are fetched. The page is untrusted input; without the allowlist a row could point the downloader at
an internal address. The observed blocked-page host (`instagram.ffon1-1.fna.fbcdn.net`) matches the
`.fbcdn.net` suffix.

### D6 — Store a local serve URL in `profile_pic_url`
`browser-collect.ts` maps the cache key to `/api/avatars/<username>.webp` (the single mapping
point); ingest stores it. The column already exists (no migration) and is the only writer going
forward (legacy export import was removed, ADR 0017). Storing the capture-time key keeps it
rename-safe. Complies with database "No secrets in ordinary tables" (no signed URL stored).

### D7 — Serve endpoint `GET /api/avatars/:key`
Loopback + token-gated by the existing `securityPlugin` (like every `/api` route). The key is
validated against the username charset and resolved under the avatar root with the traversal-safe
`resolveUnderRoot` pattern from `story-media.ts`; serves `image/webp`; 404 when missing. No new
api-security requirement — it complies with the existing loopback / session-authorization /
filesystem-safety requirements.

### D8 — Dashboard: append the session token to avatar `src`
`<img>` cannot send the `x-igpm-session` header, so avatar srcs get `?token=…` (the same approach
`StoryViewer.tsx` uses for the story-media file endpoint). A small shared helper does this. The
`Avatar` component's initials fallback already handles a missing/failed image — no new UI.

### D9 — Record the census correction before implementing
Per the live-probe skill: the stale 2026-12-07 "background-image div" note is corrected in the
agent file header + `docs/feasibility/instagram-capabilities.md`, and a hermetic fixture mirrors the
probed `<img>` structure — before the row readers are changed.

## Risks / Trade-offs

- **Scale — a 10k-follower account means ~10k files.** → WebP keeps each ~3–8 KB (~30–80 MB total);
  dedupe makes re-collects near-free; concurrency cap bounds the first run.
- **Collect run grows by the download phase.** → Bounded by the concurrency cap + dedupe; within the
  15-minute timeout; the result is complete when `done` (no post-`done` gap).
- **The followers/following modal avatar was not probed** (only the blocked page was). The census
  (2026-11-18) describes an "avatar link"; the live modal is expected to carry an `<img>` like the
  blocked page. → Confirm against the live DOM during implementation and mirror it in the fixture;
  the reader takes `row.querySelector("img")` src, so a different structure would be caught by the
  fixture test, not in production.
- **Instagram layout churn** (the blocked-page census went stale in ~10 days). → The reader is
  defensive: a CDN-allowlisted `<img>` src or nothing; an unreadable avatar yields `null` → the
  initials fallback (graceful, never a crash).
- **fbcdn rate-limiting on bulk fetch.** → Concurrency cap (~8) keeps the load modest on a CDN built
  for far higher volume; failures are per-item and non-fatal.
- **Orphaned files after a rename.** → Accepted; an optional prune (delete cache files no profile
  references) can be added later without changing the approach.

## Migration Plan

No schema change (`profile_pic_url` already exists). Existing profiles keep `profile_pic_url = null`
→ the lists keep showing initials (no regression). The next collect populates avatars for the people
it collects. Rollback is trivial: the feature is additive — stopping the capture reverts the lists to
initials with no data loss.

## Open Questions

- Exact resize target (128 vs 144 vs 150) — tunable at implementation time; does not change the
  approach, specs, or task breakdown.
- Whether to add an orphan-prune for renamed usernames — deferred; not needed for correctness.