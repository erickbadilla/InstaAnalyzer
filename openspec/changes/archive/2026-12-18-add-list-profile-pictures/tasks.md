# Tasks

## 1. Record the census correction (live-probe)

- [x] 1.1 Correct the stale blocked-page avatar note in the agent file header (`packages/infrastructure/src/browser/playwright-agent.mjs`): append a dated **2026-12-17** census bullet — the blocked-accounts row avatar is a **native `<img>`** (44×44, signed fbcdn `src`, host `*.fna.fbcdn.net`), superseding the 2026-12-07 "background-image div" note. Verify: the header carries the new dated bullet (grep for `2026-12-17` + `<img>`).
- [x] 1.2 Update `docs/feasibility/instagram-capabilities.md` (§5.7 blocked-accounts): the row avatar is a native `<img>` with a signed fbcdn src (probe 2026-12-17, `job-tmp/blocked-avatar-probe.mjs`). Verify: the blocked-page line reflects the probe.

## 2. Avatar cache module + data layout

- [x] 2.1 Add `avatarsDir` (`<root>/avatars`, 0700) to the app-data layout (`packages/infrastructure/src/filesystem/app-data.ts`) and thread it through `apps/cli/src/compose.ts` / `server-factory.ts`. Verify: `ensureAppDataLayout` creates the dir; an existing layout test still passes.
- [x] 2.2 Create `packages/infrastructure/src/filesystem/avatar-cache.ts`: server-side fetch of a **CDN-allowlisted** (`*.fbcdn.net` / `*.cdninstagram.com` / `*.lookaside.instagram.com`, `https:` only) avatar URL → `new Bun.Image(bytes, { maxPixels })` → `resize(144, 144, { fit: "inside", withoutEnlargement: true })` → `.webp({ quality: 80 })` → write `<avatarsDir>/<username>.webp` (0600). Dedupe (skip an existing file), concurrency cap (~8), ~2 MB size cap, short per-request timeout, per-item failures reported not thrown (mirror `story-capture.ts`). Verify: unit tests against a local fixture server cover success, HTTP failure, size-cap rejection, dedupe (existing file skipped), allowlist rejection (non-CDN host), and WebP output (RIFF magic).

## 3. Agent reads + downloads avatars during collect

- [x] 3.1 Extend the list-modal row reader (`collectRows`) and the blocked-page reader (`BLOCKED_ALL_ROWS`) in `playwright-agent.mjs` to capture each row's avatar `<img>` src (CDN-host allowlist). Add/extend a hermetic fixture mirroring the probed layout (blocked-page `<img>` avatar; modal avatar-link `<img>`). Verify: browser-session tests assert both readers extract the avatar URL from the fixture rows.
- [x] 3.2 In `runCollection`, after the lists settle and before the job reports `done`, call the avatar-cache module for all unique usernames across followers/following/blocked (the avatar root arrives via the collect args — thread it through `playwright-session.ts` `collectRelationships`). `collectResult` carries local cache keys, never signed URLs. Verify: a collect test (fixture server for avatars) asserts avatars land in the cache and `collectResult` carries local keys with no signed URL.

## 4. Serve endpoint (API)

- [x] 4.1 Add `GET /api/avatars/:key` (new module under `apps/api/src/modules/`): token-gated by the existing `securityPlugin`; key validated against the username charset; resolved under `avatarsDir` with the traversal-safe `resolveUnderRoot` pattern from `story-media.ts`; serves `image/webp`; 404 when missing. Verify: API tests cover 401 without token, 403 on traversal, 404 for a missing key, and 200 + `image/webp` for a cached avatar.

## 5. Wire collect → ingest → dashboard

- [x] 5.1 Add a local cache-key field to `CollectedPerson` (`packages/application/src/ports.ts`); in `browser-collect.ts` map it to `/api/avatars/<username>.webp` instead of `null`. Verify: a collect→import test asserts `instagram_profiles.profile_pic_url` holds the local serve URL (never a signed URL).
- [x] 5.2 Dashboard: append the session token to avatar `src` via a small shared helper (as `StoryViewer.tsx` does for the story-media file endpoint) in `Relationships.tsx` / `Blocked.tsx`. Verify: a dashboard test asserts the avatar `src` carries `?token=` for a local serve URL.

## 6. Integration verification

- [x] 6.1 Run the full gate (`bun install && bun run typecheck && bun run lint && bun test && bun run build`) — verify green. Then a live collect (visible browser) shows profile pictures in the Followers / Following / Blocked lists. Verify: the gate passes and the live lists render avatars (initials fallback only when a picture is genuinely missing).

## Workflow follow-up

- Archive the change after review (`openspec archive add-list-profile-pictures`).
- Run `doc-sync` to reconcile the agent header, feasibility doc, security review (§13/§14), and architecture README (data model + the new endpoint).

## Resume notes

- **Just attempted:** ran the live-probe (`job-tmp/blocked-avatar-probe.mjs`, gitignored) — the blocked-accounts row avatar is a **native `<img>`** (44×44, signed fbcdn src, host `*.fna.fbcdn.net`) on all 166 rows; the 2026-12-07 "background-image div" census is stale. Then created the OpenSpec change `add-list-profile-pictures` (proposal, specs/data-collection delta, design, tasks — all complete). No implementation code was written (planning-only workflow).
- **Next session should do FIRST:** start the apply phase with **group 1** (record the census correction into the agent file header + feasibility doc), then **group 2** (avatar-cache module + `avatarsDir` layout). Key facts: the blocked-page avatar is a native `<img>` (probe 2026-12-17); the followers/following modal avatar is expected to be an `<img>` too but was NOT probed — confirm against the live DOM in 3.1 and mirror it in the fixture. The probe script is at `packages/infrastructure/job-tmp/blocked-avatar-probe.mjs`.

### 2026-12-17 — implementation complete (tasks 1.1–5.2), 6.1 in progress

- **All implementation tasks done & marked:** census correction (1.1/1.2), avatar-cache module + `avatarsDir` layout (2.1/2.2), agent readers + `cacheCollectedAvatars` (3.1/3.2), `GET /api/avatars/:key` (4.1), collect→ingest mapping + dashboard token helper (5.1/5.2).
- **Key implementation facts:**
  - `CollectedPerson.avatarKey: string | null` (required field); `toRecord` maps it to `/api/avatars/<key>` (never a signed URL).
  - Avatar key = cache filename `<username>.webp`; route charset guard `^[a-zA-Z0-9._]{1,30}\.webp$` → 403 `AVATAR_PATH_FORBIDDEN`, missing → 404 `AVATAR_NOT_FOUND`.
  - Agent payload mirrors source layout (`browser/` + `filesystem/` subdirs); `extractAgentPayload` agentPath is `browser/playwright-agent.mjs`.
  - Test overrides threaded as flat collect args: `avatarHostSuffixes`, `avatarAllowInsecureHttp`, `avatarsDir` on `PlaywrightBrowserSessionOptions`.
  - Dashboard: `withSessionToken(url)` in `lib/api.ts` appends `?token=` ONLY to `/api/`-prefixed URLs (external/export URLs never get the token); used in `Relationships.tsx` + `Blocked.tsx`.
  - **Dashboard test setup change:** `tests/setup.ts` now creates `new Window({ url: "http://localhost" })` — the default `about:blank` cannot resolve relative `/api/...` srcs, so happy-dom fired `error` on `<img>` and the Avatar fell back to initials (masking the srcs the avatar tests assert). All 79 dashboard tests pass with the change.
- **Remaining (6.1):** the **full gate passed** (2026-12-17: typecheck ✓, lint ✓, `bun test` 690 pass / 0 fail, dashboard build ✓). **doc-sync is done** (security review §15 + architecture README data model; agent header + feasibility were tasks 1.1/1.2; `openspec validate --all --strict` 19/19). The only thing left is the **live collect** — the user chose to run it themselves later (it needs their visible browser + Instagram session). When they do: `bun run start` → log in to Instagram in the visible window → "Fetch followers, following & blocked" → confirm profile pictures render in the Followers / Following / Blocked lists (initials fallback only when a picture is genuinely missing); the cached WebPs land in `~/Library/Application Support/instagram-privacy-manager/avatars/` (macOS). **After the live collect confirms: mark 6.1 `[x]` and archive** (`openspec archive add-list-profile-pictures`). This is the moment of truth for the followers/following modal avatar structure (only the blocked page was probed — design.md risk).

### 2026-12-18 — task 6.1 complete; all 10 tasks done, ready to archive

- **Full gate re-run green** (2026-12-18): `bun install` ✓, typecheck ✓, lint ✓, `bun test` **690 pass / 0 fail** (2203 expects, 47 files), dashboard build ✓.
- **Live collect confirmed by the user**: profile pictures render for usernames in the Followers / Following / Blocked lists (initials fallback only when a picture is genuinely missing). The followers/following modal avatar structure worked as expected — the design.md risk did not materialize.
- **6.1 marked [x].** Delta specs already synced to `openspec/specs/data-collection/spec.md` (2 ADDED requirements; `openspec validate --specs` 17/17). doc-sync was completed during implementation (see 2026-12-17 notes). Next: archive (`openspec archive add-list-profile-pictures`).