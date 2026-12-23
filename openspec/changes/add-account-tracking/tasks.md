# Tasks

Phasing per design D8: groups 1–5 land M1 (targets + scan + snapshots + attempt log +
detail page); groups 6 lands M2 (movement + trend + lists). Group 7 is docs + the gate.

## 1. Domain entities and database schema (M1)

- [ ] 1.1 Add tracking domain entities in `packages/domain/src/tracking.ts` (TrackedTarget
  incl. the `is_private` flag refreshed per scan — design D10,
  TrackedSnapshot with per-list scan status `scanned` | `not_scannable`,
  TrackedSnapshotEntry, TrackedScanAttempt with the reason enum `private_account` |
  `rate_limited` | `challenge` | `not_found` | `incomplete`) and export from
  `packages/domain/src/index.ts`. Verify: new `packages/domain/tests/tracking.test.ts`
  covers creation + validation (counts non-negative, reason enum).
- [ ] 1.2 Add migration v14 in `packages/infrastructure/src/database/migrations.ts`:
  `tracked_targets` (FK `account_id` CASCADE), `tracked_snapshots` (FK target CASCADE),
  `tracked_snapshot_entries` (FK snapshot CASCADE, profile_id → `instagram_profiles`),
  `tracked_scan_attempts` (FK target CASCADE) + indexes. Verify: database migration test
  applies v14 cleanly from v13 and from scratch (existing test pattern).
- [ ] 1.3 Add tracking repository ports in `packages/application/src/ports.ts`
  (target CRUD with duplicate-username rejection per account, snapshot + entry writes,
  attempt log, latest-two-snapshots query). Verify: `bun run typecheck` passes.
- [ ] 1.4 Implement the SQLite repositories in
  `packages/infrastructure/src/database/` (parameterized SQL, account isolation, cascade
  delete). Verify: repository tests on a temp DB cover isolation across accounts,
  cascade-on-account-delete, and duplicate-target rejection.

## 2. Agent `scanProfile` (M1)

- [ ] 2.1 Run the `live-probe` skill against a real private profile (and a rate-limited
  state if reachable) to establish the private-wall / interstitial / not-found DOM facts;
  record findings in the `playwright-agent.mjs` file header census and
  `docs/feasibility/instagram-capabilities.md`. Verify: header census entries added with
  dates; selectors grounded in the probe, not guessed.
- [ ] 2.2 Add the `scanProfile` agent method in
  `packages/infrastructure/src/browser/playwright-agent.mjs`: navigate to
  `instagram.com/<username>`, bounded-poll detections (private wall, rate-limit,
  challenge, not-found), header-count read, list scans via the existing `collectListModal`
  machinery; tracked background job mirroring `collect` (start/status/result). Verify:
  hermetic fixture tests (local fixture pages: public, private wall, rate-limit, 404)
  assert outcome + reason per spec `account-tracking`.
- [ ] 2.3 Wire the port in `packages/infrastructure/src/browser/playwright-session.ts` and
  `unavailable-session.ts` (scan start/status/result methods); extend `BrowserSessionPort`
  in `packages/application/src/ports.ts`. Verify: typecheck passes; the unavailable stub
  reports an unavailable state without Chromium.
- [ ] 2.4 Pass `avatarsDir` (+ test `avatarHostSuffixes` / `avatarAllowInsecureHttp`
  overrides) through the `scanProfile` job in `playwright-agent.mjs` /
  `playwright-session.ts` so the existing `collectListModal` → `cacheAvatars` path
  (`packages/infrastructure/src/filesystem/avatar-cache.ts`) captures each scanned
  member's picture at capture time (design D9). Verify: hermetic fixture test asserts
  avatars land in the cache dir (0700/0600) and a failed avatar download does not fail
  the scan.

## 3. Application use cases (M1)

- [ ] 3.1 Add target-management use cases in `packages/application/src/use-cases/tracking.ts`
  (add from own followers/following or manual username with dedupe, remove, list).
  Verify: use-case tests with fake repositories cover dedupe, ownership, and the
  added-from provenance.
- [ ] 3.2 Add `ScanTargetUseCase` (start → poll → ingest exactly once) in
  `packages/application/src/use-cases/tracking.ts`, implementing the design D4 persistence
  rules: full snapshot when both lists match header totals; counts-only snapshot when
  lists are walled/blocked after counts; no snapshot on persistent shortfall; attempt log
  always written with the reason. Ingest upserts each scanned member into
  `instagram_profiles` with the local avatar serve reference (`profile_pic_url`), never a
  signed URL (design D9), and refreshes the target's `is_private` flag to the state
  observed at scan time (design D10). Verify: use-case tests with a fake browser port
  cover full scan, private (counts-only), blocked-after-counts, shortfall (no snapshot),
  not_found, avatar-reference ingestion, and the privacy flip both ways.
- [ ] 3.3 Compose the new repositories + use cases in `apps/cli/src/compose.ts`.
  Verify: typecheck passes and the CLI smoke commands (version/help/doctor) are unaffected.

## 4. API module (M1)

- [ ] 4.1 Add `apps/api/src/modules/tracking.ts` (targets list/add/remove, scan start +
  status, attempts history) with TypeBox codecs, wired in `apps/api/src/app.ts`.
  Verify: API route tests cover success paths and typed error codes through the Eden
  contract.

## 5. Dashboard module (M1)

- [ ] 5.1 Add `apps/dashboard/src/screens/Tracking.tsx` + nav entry in
  `apps/dashboard/src/app/App.tsx`: target list (latest counts, last-scan status incl.
  failed-scan reason), add-target flow (picker from own followers/following + manual
  username entry), target detail with counts + scan attempt history; browser-gate prompt
  before scan; i18n strings in `apps/dashboard/src/i18n/en.ts` + `es.ts`. Verify:
  `bun run build` passes and a manual smoke of the add → scan → history flow works.

## 6. Movement, trend, and member lists (M2)

- [ ] 6.1 Add the target movement + trend use cases in
  `packages/application/src/use-cases/tracking.ts`, reusing `diffSnapshots` +
  `canonicalizeEntryIds` from `@instaanalyzer/domain` (per-kind, profile-id keyed);
  counts-only snapshots report count deltas + a not-scannable marker. Verify: unit tests
  cover named gained/lost movement, rename-is-not-movement, and counts-only degradation.
- [ ] 6.2 Add the movement + trend endpoints in `apps/api/src/modules/tracking.ts`
  (`/api/tracking/targets/:id/movement`, `/trend`). Verify: route tests cover the full-list
  and counts-only shapes.
- [ ] 6.3 Extend `apps/dashboard/src/screens/Tracking.tsx` detail view: movement card,
  inline SVG count trend (no charting dependency — ADR 0001), gained/lost member lists
  with each member's cached avatar via the existing `/api/avatars/` endpoint (or the
  not-scannable state); i18n EN/ES. Verify: build passes and a manual smoke shows movement
  with avatars after two scans of a fixture target.

## 7. Docs and gate

- [ ] 7.1 Write the ADR for the tracking decisions (new tables, scanProfile job, honest
  capture contract) in `docs/adr/` + index; update `docs/architecture/README.md` (data
  model ER diagram, module table) and the AGENTS.md module-status table via the `doc-sync`
  skill. Verify: docs agree with the implemented code and each other.
- [ ] 7.2 Run the full gate from the repo root: `bun install && bun run typecheck && bun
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
- **Next session should FIRST:** start group 1 (domain entities + migration v14), then
  group 2 — but run the `live-probe` (task 2.1) BEFORE writing the agent detections, since
  the private-wall / rate-limit DOM is unverified today.
