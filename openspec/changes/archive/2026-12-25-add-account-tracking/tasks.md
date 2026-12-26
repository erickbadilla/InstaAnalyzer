# Tasks

Phasing per design D8: groups 1–5 land M1 (targets + scan + snapshots + attempt log +
detail page); groups 6 lands M2 (movement + trend + lists). Group 7 is docs + the gate.

## 1. Domain entities and database schema (M1)

- [x] 1.1 Add tracking domain entities in `packages/domain/src/tracking.ts` (TrackedTarget
  incl. the `is_private` flag refreshed per scan — design D10,
  TrackedSnapshot with per-list scan status `scanned` | `not_scannable`,
  TrackedSnapshotEntry, TrackedScanAttempt with the reason enum `private_account` |
  `rate_limited` | `challenge` | `not_found` | `incomplete`) and export from
  `packages/domain/src/index.ts`. Verify: new `packages/domain/tests/tracking.test.ts`
  covers creation + validation (counts non-negative, reason enum).
- [x] 1.2 Add migration v14 in `packages/infrastructure/src/database/migrations.ts`:
  `tracked_targets` (FK `account_id` CASCADE), `tracked_snapshots` (FK target CASCADE),
  `tracked_snapshot_entries` (FK snapshot CASCADE, profile_id → `instagram_profiles`),
  `tracked_scan_attempts` (FK target CASCADE) + indexes. Verify: database migration test
  applies v14 cleanly from v13 and from scratch (existing test pattern).
- [x] 1.3 Add tracking repository ports in `packages/application/src/ports.ts`
  (target CRUD with duplicate-username rejection per account, snapshot + entry writes,
  attempt log, latest-two-snapshots query). Verify: `bun run typecheck` passes.
- [x] 1.4 Implement the SQLite repositories in
  `packages/infrastructure/src/database/` (parameterized SQL, account isolation, cascade
  delete). Verify: repository tests on a temp DB cover isolation across accounts,
  cascade-on-account-delete, and duplicate-target rejection.

## 2. Agent `scanProfile` (M1)

- [x] 2.1 Run the `live-probe` skill against a real private profile (and a rate-limited
  state if reachable) to establish the private-wall / interstitial / not-found DOM facts;
  record findings in the `playwright-agent.mjs` file header census and
  `docs/feasibility/instagram-capabilities.md`. Verify: header census entries added with
  dates; selectors grounded in the probe, not guessed.
- [x] 2.2 Add the `scanProfile` agent method in
  `packages/infrastructure/src/browser/playwright-agent.mjs`: navigate to
  `instagram.com/<username>`, bounded-poll detections (private wall, rate-limit,
  challenge, not-found), header-count read, list scans via the existing `collectListModal`
  machinery; tracked background job mirroring `collect` (start/status/result). Verify:
  hermetic fixture tests (local fixture pages: public, private wall, rate-limit, 404)
  assert outcome + reason per spec `account-tracking`.
- [x] 2.3 Wire the port in `packages/infrastructure/src/browser/playwright-session.ts` and
  `unavailable-session.ts` (scan start/status/result methods); extend `BrowserSessionPort`
  in `packages/application/src/ports.ts`. Verify: typecheck passes; the unavailable stub
  reports an unavailable state without Chromium.
- [x] 2.4 Pass `avatarsDir` (+ test `avatarHostSuffixes` / `avatarAllowInsecureHttp`
  overrides) through the `scanProfile` job in `playwright-agent.mjs` /
  `playwright-session.ts` so the existing `collectListModal` → `cacheAvatars` path
  (`packages/infrastructure/src/filesystem/avatar-cache.ts`) captures each scanned
  member's picture at capture time (design D9). Verify: hermetic fixture test asserts
  avatars land in the cache dir (0700/0600) and a failed avatar download does not fail
  the scan.

## 3. Application use cases (M1)

- [x] 3.1 Add target-management use cases in `packages/application/src/use-cases/tracking.ts`
  (add from own followers/following or manual username with dedupe, remove, list).
  Verify: use-case tests with fake repositories cover dedupe, ownership, and the
  added-from provenance.
- [x] 3.2 Add `ScanTargetUseCase` (start → poll → ingest exactly once) in
  `packages/application/src/use-cases/tracking.ts`, implementing the design D4 persistence
  rules: full snapshot when both lists match header totals; counts-only snapshot when
  lists are walled/blocked after counts; no snapshot on persistent shortfall; attempt log
  always written with the reason. Ingest upserts each scanned member into
  `instagram_profiles` with the local avatar serve reference (`profile_pic_url`), never a
  signed URL (design D9), and refreshes the target's `is_private` flag to the state
  observed at scan time (design D10). Verify: use-case tests with a fake browser port
  cover full scan, private (counts-only), blocked-after-counts, shortfall (no snapshot),
  not_found, avatar-reference ingestion, and the privacy flip both ways.
- [x] 3.3 Compose the new repositories + use cases in `apps/cli/src/compose.ts`.
  Verify: typecheck passes and the CLI smoke commands (version/help/doctor) are unaffected.

## 4. API module (M1)

- [x] 4.1 Add `apps/api/src/modules/tracking.ts` (targets list/add/remove, scan start +
  status, attempts history) with TypeBox codecs, wired in `apps/api/src/app.ts`.
  Verify: API route tests cover success paths and typed error codes through the Eden
  contract.

## 5. Dashboard module (M1)

- [x] 5.1 Add `apps/dashboard/src/screens/Tracking.tsx` + nav entry in
  `apps/dashboard/src/app/App.tsx`: target list (latest counts, last-scan status incl.
  failed-scan reason), add-target flow (picker from own followers/following + manual
  username entry), target detail with counts + scan attempt history; browser-gate prompt
  before scan; i18n strings in `apps/dashboard/src/i18n/en.ts` + `es.ts`. Verify:
  `bun run build` passes and a manual smoke of the add → scan → history flow works.

## 6. Movement, trend, and member lists (M2)

- [x] 6.1 Add the target movement + trend use cases in
  `packages/application/src/use-cases/tracking.ts`, reusing `diffSnapshots` +
  `canonicalizeEntryIds` from `@instaanalyzer/domain` (per-kind, profile-id keyed);
  counts-only snapshots report count deltas + a not-scannable marker. Verify: unit tests
  cover named gained/lost movement, rename-is-not-movement, and counts-only degradation.
- [x] 6.2 Add the movement + trend endpoints in `apps/api/src/modules/tracking.ts`
  (`/api/tracking/targets/:id/movement`, `/trend`). Verify: route tests cover the full-list
  and counts-only shapes.
- [x] 6.3 Extend `apps/dashboard/src/screens/Tracking.tsx` detail view: movement card,
  inline SVG count trend (no charting dependency — ADR 0001), gained/lost member lists
  with each member's cached avatar via the existing `/api/avatars/` endpoint (or the
  not-scannable state); i18n EN/ES. Verify: build passes and a manual smoke shows movement
  with avatars after two scans of a fixture target.

## 7. Docs and gate

- [x] 7.1 Write the ADR for the tracking decisions (new tables, scanProfile job, honest
  capture contract) in `docs/adr/` + index; update `docs/architecture/README.md` (data
  model ER diagram, module table) and the AGENTS.md module-status table via the `doc-sync`
  skill. Verify: docs agree with the implemented code and each other.
- [x] 7.2 Run the full gate from the repo root: `bun install && bun run typecheck && bun
  run lint && bun test --parallel && bun run build`. Verify: all green.

## Workflow follow-up

- Archive the change (`/openspec-archive-change`) after the project's review requirements
  are satisfied.
- Verify the archived result (specs synced into `openspec/specs/account-tracking/`).

## Resume notes

- **Attempted (2026-12-23):** planning only — the change `add-account-tracking` was
  proposed (proposal.md, specs/account-tracking/spec.md, design.md, tasks.md). No code
  written yet. Amended the same day twice: avatar capture at scan time (spec requirement
  "Avatars captured at scan time", design D9, tasks 2.4/3.2/6.3 — avatars reuse the
  existing collect avatar cache, no new store) and `is_private` refresh on every scan
  (spec requirement "Target privacy state refreshed on scan", design D10, task 3.2).
  No open questions remain.
- **Progress (2026-12-23, same day):** groups 1–4 are COMPLETE and green (typecheck +
  lint + full suite 1100+ pass).
  - **Group 1** (domain + schema): `packages/domain/src/tracking.ts` entities + tests;
    migration v14 (4 tables) in `migrations.ts`; `TrackingRepository` port;
    `SqliteTrackingRepository` + tests. `database.test.ts` + `app.test.ts` health assert
    schemaVersion 14.
  - **Group 2** (agent `scanProfile`): live-probe run (census in the agent file header +
    feasibility §5.10); `scanProfile`/`scanProfileStatus`/`scanProfileResult` agent methods
    + `SCAN_PROFILE_STATE` reader + `runScan`/`pollScanState`/`classifyScanRestriction`;
    port types (`BrowserScanStatus`/`BrowserScanResult`/`BrowserScanOptions`/
    `BrowserScanState`/`BrowserScanRestrictedKind`) + session wiring + unavailable stubs;
    avatar capture (`avatarsDir`/`avatarHostSuffixes`/`avatarAllowInsecureHttp`). Fixture
    tests in `browser-tracking.test.ts` (10 pass). Fixture generators in
    `browser-fixtures.ts` (privateWall/notFound/rateLimit/challenge).
  - **Group 3** (application use cases): `packages/application/src/use-cases/tracking.ts`
    — `AddTrackedTargetUseCase` (dedupe via getByUsername, ProfileUsername validation,
    provenance), `RemoveTrackedTargetUseCase` + `ListTrackedTargetsUseCase` +
    `ListTrackedScanAttemptsUseCase` (ownership/isolation), `ScanTargetUseCase` (start →
    poll → ingest-once; design D4 mapping in `planIngest`: full/counts-only/shortfall/
    not_found/challenge/rate_limited; D6/D9 profile upsert with local avatar reference;
    D10 is_private refresh). New error codes `TRACKED_TARGET_NOT_FOUND` (404) +
    `TRACKED_SCAN_FAILED` (502) in errors.ts + the API error plugin. `MemoryTrackingRepository`
    in fakes.ts. Use-case tests in `tracking.test.ts` (30 pass). Composed in
    `apps/cli/src/compose.ts` + `apps/api/src/deps.ts` + `app.test.ts`.
  - **Group 4** (API module): `apps/api/src/modules/tracking.ts` (GET/POST /targets,
    DELETE /targets/:id, GET/POST /targets/:id/scan, GET /targets/:id/attempts) + schemas
    in `schemas.ts` (trackedTarget/Snapshot/ScanAttempt/ScanStatus/ScanResult +
    addTrackedTargetResult) + wired in `app.ts`. Route tests in `app.test.ts`
    (`ScriptedScanBrowser`, 12 pass). NOTE: the scripted scan browser returns the terminal
    state directly from `scanProfile` (mirrors `ScriptedCollectBrowser`) so the API tests
    don't hit the 2.5s poll-interval sleep.
  - **Group 5** (dashboard, task 5.1): `apps/dashboard/src/screens/Tracking.tsx` — target
    list (latest counts + last-scan status incl. failed reason + never-scanned marker),
    add-target modal (followers/following picker + manual username), detail view (latest
    counts card + scan history + remove), live `ScanBanner` (polls GET scan-status every
    3s while a scan is in flight or the last reading was `running`), browser-gate via
    `useRequireBrowser("scan")`. Nav entry `◎` in `layout.tsx` NAV + route in `App.tsx`;
    i18n EN/ES (`nav.tracking` + ~50 `tracking.*` keys). **API shape change:** GET
    `/targets` now returns `TrackedTargetSummary[]` (`{target, latestSnapshot,
    latestAttempt}`) — `ListTrackedTargetsUseCase` composes the latest snapshot + attempt
    per target (small user-curated list, N+1 acceptable); `trackedTargetSummarySchema` +
    `TrackedScanFailureReasonDto` in `schemas.ts` (placed AFTER `trackedScanAttemptSchema`
    — TDZ); tracking DTOs exported from `apps/api/src/index.ts`. New dashboard test
    `apps/dashboard/tests/tracking-screen.test.tsx` (7 pass); `mobile-nav.test.tsx` More
    sheet hrefs updated for `#/tracking`. Full gate green (typecheck + lint + build +
    suite 1113 pass / 0 fail).
  - **Group 6 (task 6.1)** (movement + trend use cases): `GetTrackedMovementUseCase` +
    `GetTrackedTrendUseCase` in `packages/application/src/use-cases/tracking.ts`, reusing
    the domain's `diffSnapshots` + `canonicalizeEntryIds` (per-kind, profile-id keyed — a
    rename is not movement). Counts-only snapshots → empty member maps + the count deltas +
    a per-kind `scannable: false` marker (never presented as "no movement"); a mixed pair
    (scanned then counts-only) also degrades to deltas. Rows carry the local avatar serve
    reference (`profilePicUrl`) from the identity store. Trend = one point per snapshot,
    oldest → newest (counts-only participate). Exported from the application index. Tests in
    `tracking.test.ts` (42 pass: named gained/lost, rename-is-not-movement, counts-only
    degradation, mixed pair, <2 snapshots, isolation, trend ordering/participation).
  - **Group 6 (task 6.2)** (movement + trend endpoints): `GET /api/tracking/targets/:id/movement`
    + `/trend` in `apps/api/src/modules/tracking.ts`; schemas `trackedMovementProfileRow` /
    `trackedMovementKind` / `trackedMovement` / `trackedTrendPoint` in `schemas.ts` (DTOs
    exported from `apps/api/src/index.ts`); `GetTrackedMovementUseCase` +
    `GetTrackedTrendUseCase` composed in `apps/cli/src/compose.ts` + `apps/api/src/deps.ts` +
    the test `makeApp`. `makeApp` now also returns `db` so route tests can seed tracked
    snapshots directly (the entries' `profile_id` FKs into `instagram_profiles`, so the test
    seeds the members there first — as the scan ingest does). Route tests in `app.test.ts`
    (16 pass: full-list gained/lost + avatar enrichment, counts-only deltas + not-scannable,
    trend ordering, isolation).
  - **Group 6 (task 6.3)** (dashboard detail — movement + trend): `MovementCard` +
    `TrendCard` in `apps/dashboard/src/screens/Tracking.tsx` TargetDetail (between the
    latest-counts and scan-history cards). `useTrackedMovement` / `useTrackedTrend` hooks in
    `lib/queries.ts`. Movement card: per-kind gained/lost member rows (`MovementMemberRow` —
    cached avatar via `withSessionToken(row.profilePicUrl)` + `Avatar`, profile link) or the
    not-scannable note + net delta when the snapshots are counts-only (`MovementKindSection`,
    `formatDelta`). Trend card reuses the existing `TrendChart` component as-is — maps tracked
    points `{snapshotId, capturedAt, followerCount, followingCount}` to `MovementTrendPointDto`
    (`source: "browser"`, `sourceLabel: ""` — fields the chart ignores). i18n EN/ES
    (`tracking.movement.*`, `tracking.detail.trendTitle`, `tracking.detail.noTrend`).
    **Test-setup fix:** `TrendChart`'s measuring effect calls `new ResizeObserver(...)` —
    happy-dom has none, so the effect threw and unmounted the whole detail tree (no error
    boundary). Added a no-op `ResizeObserver` stub to `apps/dashboard/tests/setup.ts` (width
    stays 0 → the chart's legend-only fallback, fine for assertions). Dashboard tests in
    `tracking-screen.test.tsx` (11 pass: gained/lost members + avatars, counts-only
    not-scannable ×2 kinds, <2-snapshot empty view, trend chart renders). Typecheck + lint +
    build green.
  - **Group 7 (task 7.1)** (docs): new **ADR 0027** (`docs/adr/0027-account-tracking.md` —
    orthogonal tables, dedicated `scanProfile` job, honest capture contract, movement reuse,
    avatar-cache reuse, `is_private` refresh) + its row in `docs/adr/README.md`;
    `docs/architecture/README.md` ERD (4 tracked tables + relationships) + a data-model note;
    AGENTS.md module-status row (implemented, spec pending archive, ADR 0027); root README
    feature bullet + ADR count (26→27) + test count (1039→1139). `bunx openspec validate --all
    --strict` passes (21 specs).
  - **Group 7 (task 7.2)** (gate): full gate green — `bun install` + typecheck + lint +
    `bun test --parallel` (**1139 pass / 0 fail**, 72 files) + build.
- **Post-implementation bug fix (2026-12-23):** large-list scans (1000+ followers/followings)
  failed — the pass ran out of scroll iterations before the header total, `stableStops: 3` fired
  on a lazy-load stall, and the retry restarted from the top so the accumulated rows never grew.
  Fixed in `COLLECT` only (`playwright-agent.mjs`): `maxScrollIterations: 60 → 500` (`maxListMs`
  8 min stays the time backstop) + new `stableStopsBelowTotal: 10` applied while the count is
  below the header total. `ACTIONS.maxScrollIterations` (the supervised-action scroll-to-find) is
  deliberately untouched. New hermetic test: a 130-row lazy list completes in one pass. Full gate
  re-run green — **1140 pass / 0 fail** (72 files) + typecheck + lint + build.
- **Post-implementation bug fix, round 2 (2026-12-23):** the round-1 cap (500) still failed a
  live 2306-row following list — diagnostics (`IGPM_SCAN_DIAG=1`) showed pass 0 hitting the
  **iteration cap** (~315 s, ~3 rows/scroll live → ~1595/2306) and pass 1 hitting the **8-min
  `maxListMs`** (per-call budget, `started` is set before the retry loop), so the retry starved.
  Fixed in `COLLECT` + `collectListModal` + `runScan` (`playwright-agent.mjs`):
  `maxScrollIterations: 500 → 3000` (covers lists to the `maxPeople` bound), `maxListMs: 8 → 20
  min`, and a new **retry-on-cap skip** — a pass that ends on the iteration cap (`endedOnCap`,
  the list was still growing) does NOT retry (re-opening restarts from the top and cannot catch
  up); a stall end still retries. `runScan` now reads followers + following **in parallel, one
  per tab** (mirroring collect's two-tab `workList` + shared `stop` signal + `Promise.all`, with
  a sequential one-tab fallback if `newPage()` fails) — the scan's wall clock is the slower list,
  not the sum. **Fixture fact:** the lazy modal loads **4 rows per agent scroll** (the
  `scrollTop=0` re-render fires a second scroll event), so the old 500 cap only reached ~2000
  rows — confirming why the 2306-row list failed. A >2000-row hermetic regression test was
  attempted but **dropped**: the fixture's `render()` rebuilds the whole list per scroll (O(n²)),
  so a 2100-row scan took ~67 s — too slow for the suite; the cap raise is verified against the
  live diagnostics instead. Verified: `node --check` clean, browser-tracking 11/11 +
  browser-collection 14/14 pass (the retry-on-short test still fires — its pass ends on a stall,
  not the cap), lint clean.
- **Post-implementation bug fix, round 3 (2026-12-24):** the round-2 cap raise still could not
  reach a live 2306-row following list. Two live probes (`job-tmp/probe-following.mjs`,
  `job-tmp/probe-reopen.mjs`) root-caused it to a **hard per-dialog-session lazy-load cap**
  (~1500–1650 rows): the DOM genuinely holds only that many rows (`scrollH` grows in lockstep
  with `count` — not virtualized); a scroll nudge does NOT resume it, a 2-min wait does NOT
  resume it, and a re-open re-feeds to ~the SAME stall point (1573 vs 1580) — the accumulated
  union never grows. No retry strategy can exceed the cap. Fixed in `collectListModal`
  (`playwright-agent.mjs`): a **hard-cap skip** — a RETRY pass that adds NO new rows to the
  accumulated union (`seen.size <= seenSizeBefore`) ends the retry loop (the re-open re-feeds
  the same rows; further retries are futile), analogous to the `endedOnCap` skip. A transient
  stall still retries (the union grows on the fresh pass). The scan now ends after the first
  no-growth retry instead of burning all retries, and reports the capped capture honestly
  (`metTotal: false` → `reason: "incomplete"`). Full gate re-run green — **1140 pass / 0 fail**
  (72 files) + typecheck + lint + build.
- **Post-implementation behavior change, round 4 (2026-12-24):** the hard cap means a big list can
  never be read completely, and the old D4 rule ("never persist a truncated capture") discarded the
  partial rows and failed the whole scan when neither list was complete. Per the user's decision,
  a short-but-non-empty list is now **kept**: a new per-list status `partial` (`TrackedListStatus`)
  stores the rows that WERE read alongside the always-readable header counts. Changes: domain
  `TrackedListStatus` + migration v15 (rebuild `tracked_snapshots`, widen the two status CHECKs —
  the migration-3 pattern); use-case `listStatus`/`planIngest` (a partial list is persisted;
  `incomplete` now yields a partial snapshot instead of a failure); API schema (`partial` in the
  status enums); dashboard (`CountStat` + compact-row partial marker, honest partial toast).
  Movement stays conservative — `partial` is not `scanned`, so member diffs are suppressed and only
  the count deltas carry the signal. Tests: application (partial scan + partial movement), database
  (v14→v15 replay), API (capped scan), dashboard (partial marker). Full gate green.
- **Post-implementation investigation + UX, round 5 (2026-12-24):**
  (a) **Network-level probe confirmed the cap is SERVER-SIDE.** Three read-only probes in the
  user's visible session (`job-tmp/probe-gql.mjs`, `probe-gql2.mjs`, `probe-gql3.mjs`) traced the
  following-list lazy-load: it is REST `GET /api/v1/friendships/<user_id>/following/?max_id=<cursor>`
  (~12 users/page, `users[]`), NOT GraphQL. The server paginated to `max_id=2304` across 194
  responses delivering 2,306 usernames but only **1,569 unique** (737 re-delivered duplicates); the
  DOM rendered exactly those 1,569 (network-unique == DOM count). The cap is enforced server-side —
  no fetch strategy (interception, direct API, replication) can exceed it — so the round-4 partial
  capture is optimal. Recorded in feasibility §5.10 + ADR 0027 amendment.
  (b) **Expectation set up front.** New i18n key `tracking.limitNote` (en + es) renders in the
  add-target modal below `tracking.addHint`: lists of 1,500 or fewer scan completely, larger lists
  are captured partially. Complements the reactive partial-scan toast.
  (c) **Race fix (`avatarKey`).** `runScan` set `job.state = "done"` BEFORE `cacheCollectedAvatars`
  rewrote `avatarUrl → avatarKey`; a status poll that saw "done" could read the result mid-rewrite
  and surface people with `avatarKey: undefined` (the parallel suite exposed it as one flaky
  failure — `browser-tracking` "a failed avatar download does not fail the scan"). Fixed by moving
  `state = "done"` to AFTER the avatar cache + park, mirroring `collect`'s cache→park→finish order.
  Full gate green — **1144 pass / 0 fail** (72 files) + typecheck + lint + build.
- **Captured member lists (2026-12-24).** The detail view showed only counts / movement /
  trend / history — the captured member lists (stored per snapshot in `tracked_snapshot_entries`)
  were never surfaced, so the user could not browse or scroll them. Added a browsable member
  list to the target detail: a **snapshot picker** (any snapshot from history, newest first),
  **followers/following tabs**, a **search filter** (captured username OR display name), and
  **pagination** (25/page). Each row shows the member's cached avatar + display name + profile
  link (the identity-store join, same row shape as movement). A `not_scannable` list reports the
  not-scannable state (never an empty list); a `partial` list shows its readable rows, marked
  partial. Works with a single snapshot (unlike movement, which needs a pair).
  - **Domain / port:** `TrackingRepository.listSnapshotMembersPage(snapshotId, kind, {searchTerm,
    limit, offset})` → `{entries, total}` (SQL: username-ordered, username+display-name search via
    a LEFT JOIN to `instagram_profiles`; the fake mirrors username-only search). New error code
    `TRACKED_SNAPSHOT_NOT_FOUND` (404).
  - **Use cases:** `ListTrackedSnapshotsUseCase` (the picker's source) +
    `GetTrackedSnapshotMembersUseCase` (account → target → snapshot ownership checks, then the
    paged repo read + `profiles.getByIds` enrichment).
  - **API:** `GET /targets/:id/snapshots` + `GET /targets/:id/snapshots/:snapshotId/members`
    (query: `kind`, `searchTerm?`, `page?`, `pageSize?`). Schemas `trackedSnapshotMemberRowSchema`
    + `trackedSnapshotMembersSchema`.
  - **Dashboard:** `useTrackedSnapshots` + `useTrackedSnapshotMembers` queries;
    `SnapshotMembersCard` in `TargetDetail` (reuses the `ProfileMemberRow` avatar+name+link row,
    renamed from `MovementMemberRow`). i18n `tracking.members.*` (en + es).
  - **Tests:** repo (paging + username/display-name search), use-case (paging + enrichment +
    search + not_scannable + isolation), API (snapshots list + members page + search + isolation),
    dashboard (rows + picker + tabs, not-scannable, partial). Full gate green.
- **Post-implementation fix, round 7 (2026-12-24):** the `scanned` boundary respected the
  agent's extraction slack. A live 62-follower list captured 60 rows (a 2-row shortfall — the
  agent's `metTotal` tolerance, which exists because a small list can render a row or two fewer
  than its header count) and was marked `partial` by `listStatus`'s exact-match check, conflating
  normal small-list imprecision with the platform hard cap. Fixed: `listStatus` keys `scanned`
  off the agent's `captured` flag (its `metTotal`) + `people.length > 0`; `partial` is reserved
  for shortfalls BEYOND the slack (the genuine cap — the 2207/2307 following list stays
  correctly partial). New test: a within-tolerance shortfall (60 of 62) is `scanned` with a
  `success` attempt. Spec delta reworded (the full-list + partial-list requirements), ADR 0027
  amendment note added.
- **Post-implementation fix, round 8 (2026-12-24):** the scan wasted a full blind re-scroll
  (~6 min on a 2300-row list) confirming a hard-cap stall before the no-growth check could fire.
  Added a cheap **resume-test** (`resumeProbe` in `playwright-agent.mjs`): after a stall BELOW the
  header total, a bounded scroll-nudge + wait probe (`COLLECT.resumeProbeIterations` = 8, scaled by
  the collect delay) tells a hard cap from a transient pause WITHOUT the re-scroll — no growth →
  the hard cap, so the retry is skipped; growth → a transient pause, so the retry proceeds. Gated
  to the SCAN path (`opts.resumeTest`): the own-account COLLECT path keeps the unconditional retry
  (a wrongly-skipped transient stall there is a hard error; a scan's worst case is an honest
  `partial`). New scan test: a hard-capped list is opened ONCE (retry skipped) and captured
  `partial` — proven via a `trackModalOpens` fixture beacon the test server counts. Agent file
  header census note, feasibility §5.10, and ADR 0027 amendment updated.
- **Post-implementation fix, round 9 (2026-12-25):** the Scan button could never re-scan a target.
  The agent's `scanProfile` returns the last completed job as a no-op (`fresh: false`) unless
  `force` is set — the ingest-once contract — but the dashboard's `onScan` called
  `scan.mutate({ accountId, targetId })` WITHOUT `force`, so every explicit Scan click after the
  first hit the done-job branch and toasted "The last scan is recent — nothing new was captured"
  (no new snapshot, so movement never advanced either). Fixed: `onScan` now passes `force: true`,
  mirroring the own-account collect flow (`Browser.tsx` forces too). Dashboard-only (no agent
  respawn needed). Test: the scan-button test now asserts the POST body is
  `{ accountId, force: true }`.
- **Post-implementation fix, round 10 (2026-12-25):** a followed-private account showed a
  "Public" badge. Privacy detection was wall-text-based, but a followed-private target has NO
  wall (its lists are visible because the viewer follows it), so the scan read "no wall" →
  `isPrivate: false`. Live probe (`job-tmp/probe-privacy.mjs`, gitignored) confirmed the real
  signal: the profile's user-data GraphQL query (`/api/graphql`, response `data.user`) carries
  the target's TRUE `is_private` flag — `true` for the followed-private target (`isgaste`,
  `friendship_status.following: true`), `false` for the public control (`instagram`). The
  response's content-type is `text/javascript` (Instagram wraps GraphQL in JS), so it is matched
  BY URL; the page fires many other GraphQL queries that mention the username, so the match is
  the response whose TOP-LEVEL `data.user.username` equals the target. Fix:
  `captureProfilePrivacy` (a response listener installed before the navigation, disposed in
  `runScan`'s `finally`) reads the flag during the scan; the no-wall branch sets `job.isPrivate`
  from the signal (bounded wait, `PRIVACY_SIGNAL_TIMEOUT_MS` = 2s, overridable via
  `args.privacySignalTimeoutMs` / the session's `trackingPrivacySignalMs`), falling back
  honestly to the wall-based result when the signal is missing. The wall branch + scan path are
  unchanged (lists still driven by the observed wall — a followed-private target still gets its
  lists captured). Census: agent file header + feasibility §5.10. Spec requirement "Target
  privacy state refreshed on scan" reworded (actual privacy vs the observed wall) + a new
  followed-private scenario; the domain `isPrivate` comment updated. Fixture: `profileFixture`
  `privacySignal` option + a test-server `/api/graphql` route. New tests: followed-private →
  `isPrivate: true` + lists captured, public signal → `false`. Full gate green — **1166 pass /
  0 fail** (72 files) + typecheck + lint + build.
- **Copy fix, round 11 (2026-12-25):** `tracking.limitNote` (en + es) reworded. The original
  ("Lists of 1,500 or fewer are scanned completely…") set an expectation the app then contradicted:
  a live target's lists (83 / 97 followers/following) came back `partial` despite being far under
  1,500, because Instagram's list modal doesn't render every account it counts (deactivated /
  hidden / blocked) — a shortfall that can happen at ANY list size, not just the ~1,500 hard cap.
  The note now covers both partial causes: "Most lists are scanned completely. Some are captured
  partially — Instagram doesn't always show every account it counts (deactivated, hidden, or
  blocked), and very large lists hit a read limit." Dashboard-only (i18n values; the en/es key
  parity test is unaffected). The post-scan toast (`tracking.scanPartialLists` + reason
  "the lists could not be read completely") was already honest and is unchanged. The spec delta's
  partial-list requirement was retitled/reworded to match — "Partial-list snapshot when a list
  can't be read completely", naming BOTH causes (Instagram not rendering every counted account at
  any size, and the very-large-list read cap) instead of framing partial as cap-only; the cap
  number + examples stay in the ADR/feasibility docs and the dashboard note. Docs-only —
  `openspec validate --all --strict` 21/21. Full gate green.
- **Copy fix, round 12 (2026-12-25):** the movement card's not-scannable message reworded (en +
  es). The old message ("Member lists are not scannable — only the counts were captured.") was
  accurate for counts-only snapshots but misleading for a `partial` list — some members WERE
  captured, just not all. The new message is true for both cases: "Member movement cannot be
  determined — the lists were not captured completely." (ES: "El movimiento de miembros no se
  puede determinar — las listas no se capturaron por completo."). The movement-card test assertion
  was updated to match. Dashboard-only. Full gate green — 1166 pass / 0 fail.
- **ALL TASKS COMPLETE (2026-12-23).** The only remaining work is the **Workflow follow-up**:
  archive the change (`/openspec-archive-change`) once the project's review requirements are
  satisfied, then verify the archived result (specs synced into `openspec/specs/account-tracking/`)
  and re-run `doc-sync` (the archive merges spec deltas only — it does not touch the ADRs,
  feasibility, security review, architecture, AGENTS.md, or docs/README.md; the AGENTS.md module
  row's "spec pending archive" note and the docs/README.md capability list should be updated at
  archive time). The API contract is stable: `/api/tracking/targets` (GET list → summaries,
  POST add), `/targets/:id` (DELETE), `/targets/:id/scan` (GET status, POST start),
  `/targets/:id/attempts` (GET), `/targets/:id/movement` (GET), `/targets/:id/trend` (GET),
  `/targets/:id/snapshots` (GET), `/targets/:id/snapshots/:snapshotId/members` (GET).
