# Tasks

## 1. Phase 0 — live probe (hard gate)

- [x] 1.1 Write `job-tmp/story-probe9.mjs` (throwaway, gitignored): open a real story viewer
  with a `page.route()` handler aborting the view-record mutation (doc_id re-discovered from a
  fresh capture, not hardcoded), capture the bucket response, and measure client retry /
  player-break / `logging_client_events` telemetry behavior; also exercise a video download and
  a non-followed public account. Verify: the script runs and writes a report to
  `job-tmp/story-probe-out9/`.
- [x] 1.2 The user runs the probe against their logged-in session; review the report. Verify:
  the block suppresses the view (author-side view list stays empty), the client's
  retry/break/telemetry behavior is understood, and a video URL downloads cleanly. If any of
  these fails, STOP and revisit the approach (design D1) before any feature code.
- [x] 1.3 Record the probe outcome in `docs/feasibility/instagram-capabilities.md` §5.8 and the
  `playwright-agent.mjs` file header. Verify: both carry the dated outcome.

## 2. Decision record — ADR 0024

- [x] 2.1 Write `docs/adr/0024-silent-story-viewing.md` (decision, risks, the experimental
  request-interception carve-out, the Phase 0 gate) and add it to the `docs/adr/README.md`
  index. Verify: the ADR exists, is linked from the index, and is referenced from `design.md`.

## 3. Agent — interception, capture, download

- [x] 3.1 Add the request-interception handler to
  `packages/infrastructure/src/browser/playwright-agent.mjs`: match POSTs to `/api/graphql`
  whose body carries the record-mutation doc_id and `route.abort()` them; let the bucket query
  through. Verify: the match/abort logic is unit-tested against the captured request shape; the
  live behavior is the Phase 0 probe's (1.2).
- [x] 3.2 Add bucket-response capture + auto-download-to-temp (fetch each media URL server-side
  into a per-run temp folder; image and video). Verify: a unit test confirms items land in temp
  with the expected names. (Temp-cleanup timing is a design open question — confirm during
  implementation; it does not block this task.)
- [x] 3.3 Add the `viewStories` method (orchestrate: navigate → open viewer with interception →
  capture → download → report the block as applied, never as externally verified). Verify: a
  fixture test drives the flow end-to-end against a local story fixture.
- [x] 3.4 Click through the disclosure interstitial ("View as …?" + "View story" button, census
  2026-12-16 — intermittent, gates the bucket for some authors): bounded poll + trusted click
  while waiting for the bucket; report the click-through in the item result. Verify: a fixture
  test drives the interstitial variant end-to-end (the bucket fires only after the click).

## 4. Domain + database — story_media

- [x] 4.1 Add `story_media` domain entities (`packages/domain/src/`) and a migration
  (`packages/infrastructure/src/database/migrations.ts`) for the metadata table (item id,
  author, media type, taken_at, temp path, saved path). Verify: the migration applies and a
  repository test round-trips a record.

## 5. Application — use case + gating

- [x] 5.1 Add the story-viewing use case (`packages/application/src/use-cases/`): target
  selection (followers / followings / free-text public usernames), the global opt-in gate (off
  by default), per-run consent, and orchestration of the agent run. Verify: unit tests cover the
  gate, consent, and target selection.

## 6. API — serve + save endpoints

- [x] 6.1 Add the serve-temp-media and save endpoints (`apps/api/src/modules/`), loopback +
  token-gated per `api-security`. Verify: integration tests cover serving a temp file and
  copying it to the user-chosen folder, with path traversal rejected.

## 7. Dashboard — story-viewer + opt-in

- [x] 7.1 Add the story-viewer screen (`apps/dashboard/src/screens/`): render the temp media
  with swipe navigation and Save / Save all controls at the top-right. Verify: a component test
  covers swipe + save.
- [x] 7.2 Add the global opt-in setting + per-run consent dialog (ban-risk disclosure, ADR 0013
  style). Verify: a component test covers the opt-in gate and the consent dialog.

## 8. Integration — gate + doc-sync

- [x] 8.1 Run the full gate from the repo root (`bun install && bun run typecheck && bun run
  lint && bun test && bun run build`). Verify: all pass.
- [x] 8.2 Run the `doc-sync` skill. Verify: the docs agree with the code.

## 9. Delete captured stories (added during review)

- [x] 9.1 Backend: `StoryMediaRepository.deleteByAccount` / `deleteByAuthor` +
  `StoryTempStore.deleteFiles` (path-traversal guard) ports, SQLite + filesystem implementations,
  and the `deleteCaptured(accountId, author?)` use-case method (removes rows + temp files; saved
  copies kept; NOT gated by the viewing opt-in). Verify: repository + use-case tests.
- [x] 9.2 API: `DELETE /api/story-media` (`accountId` only = all; `+ author` = one author)
  returning `{ deleted }`. Verify: integration tests (all, per-author, unknown-account 404).
- [x] 9.3 Dashboard: Delete / Delete all buttons (danger) + a confirm dialog stating what is
  removed and that saved copies are kept; i18n (en + es). Verify: component tests (per-author,
  delete-all, cancel).

## 10. Native folder picker for the save flow (added during review)

- [x] 10.1 Infrastructure: `FolderPickerPort` + `NativeFolderPicker`
  (`packages/infrastructure/src/filesystem/native-folder-picker.ts`) — opens the platform's
  native "choose folder" dialog (macOS `osascript`, Windows PowerShell `FolderBrowserDialog`,
  Linux `zenity` with a `kdialog` fallback); resolves the chosen path or `null` on cancel,
  throws when no dialog tool is available. Verify: exported from the infrastructure index.
- [x] 10.2 API: `POST /api/story-media/pick-folder` → `{ path }` (or `{ path: null }` on
  cancel; 503 `STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE` when the dialog tool is unavailable).
  Verify: integration tests (path returned, cancelled, unavailable).
- [x] 10.3 Dashboard: the save modal's "Choose folder…" button opens the server's native dialog
  and shows the chosen path; a typed-path input is revealed only when the picker is unavailable
  (never dead-end); i18n (en + es). Verify: component tests (picker chosen, cancelled, fallback).

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied
  (`bunx openspec archive add-silent-story-viewing`), then run `doc-sync` (archive merges the
  spec deltas only; it does not touch the ADR index / feasibility / security review).

## Resume notes

- Seed proposal (2026-12-15): all planning artifacts written (proposal, specs for
  `story-viewing` + `browser-agent`, design, tasks). Nothing implemented yet.
- **Implementation complete (2026-12-16): all 15 tasks done.** Phase 0 probe passed (1.2);
  ADR 0024 accepted; agent interception + capture + download; `story_media` migration v6;
  use case with opt-in gate + per-run consent; serve/save endpoints; dashboard story-viewer
  screen + Settings opt-in card. Full gate passed: typecheck 0, lint 0, **591 tests pass /
  0 fail** (41 files, real Chromium), build OK. Doc-sync done: security review §14 + accepted
  risk + verification coverage; architecture ERD (`story_media`) + hexagonal ports; CLAUDE.md
  module row + gotcha; feasibility §5.8 amended; ADR 0024 indexed. `openspec validate --all
  --strict`: 17/17.
- **Live-DOM fix (2026-12-16, task 3.4):** the disclosure interstitial ("View as …?" + "View
  story" button) gates the bucket for some authors (intermittent, A/B rollout — user
  screenshot; exact DOM not probed, so the matcher is semantic). The agent clicks through it
  while waiting for the bucket; recorded in the agent header + feasibility §5.8 + the spec
  delta. Fixture test drives the interstitial variant end-to-end.
- **Capture-source fix (2026-12-16, probe v10):** the live story-items bucket no longer arrives
  as a capturable `/api/graphql` response — it rides the story-viewer PAGE DOCUMENT's SSR
  `data-sjs` blob (ServerJS `require` nesting `…__bbox.result.data
  .xdt_api__v1__feed__reels_media.reels_media[].items[]`). The old `reel_ids_arr` GraphQL fast
  path never resolved (live run: 0 items downloaded). Fix: page-HTML extraction is now the
  PRIMARY capture source (`extractStoryItemsFromHtml` in `story-capture.ts`, structural
  `reels_media` search, depth-capped); the GraphQL bucket capture is kept as a FALLBACK
  (design D10). Red herrings never resolved on: `timeline_connection` (home-feed clips,
  different user), `reels_tray` (avatars only). New fixture target "pagebucket" proves the
  page path standalone (no bucket query fired). Probe v10 also observed: under direct
  `/stories/<user>/` navigation the player may not mount → no record mutation fires → no view
  recorded (block still installed). Recorded in the agent header census + feasibility §5.8 +
  the story-viewing spec delta + design D3/D10. Probe output dumps (signed URLs) removed from
  `job-tmp/`; probe scripts kept. Full gate re-run after the fix: typecheck 0, lint 0,
  **593 tests pass / 0 fail** (41 files — the interstitial + pagebucket fixtures added since
  the 591-test run above), build OK; `openspec validate --all --strict` 17/17.
- Design open questions settled during implementation: temp-cleanup timing = per-run 0700
  folders under `<dataDir>/story-temp/`, all removed at app startup (design D8); "save
  everything across all accounts" remains deferred (per-account Save all only).
- **Live verification (2026-12-16, example.author1): the page-document capture WORKS** — the run logged
  `gql record ABORTED` + `page-html len=573923 extracted=5` (all 5 story items extracted from
  the SSR blob; the `timeline_connection` / `reels_tray` red herrings correctly ignored). But
  the run then HUNG and never reported completion.
- **Hang fix (2026-12-16): the download timeout now covers the body read.** Root cause:
  `downloadOne` cleared its timeout as soon as the fetch HEADERS resolved, leaving the body
  read (`arrayBuffer()`) unbounded — a stalled video body hung the run forever (the broker has
  no request timeout, so a hung agent never reports back). Fix: the timer stays armed through
  the body read and the abort signal cancels a stalled body (verified against a stalling local
  server: the body read aborts at the timeout, the item reports `{ ok:false }`). Regression
  test added (`story-capture.test.ts`, `/stall` route). Download start/result diagnostics added
  (secret-free counts) so a slow/stalled download is visible in stderr.
- **Hang fix CONFIRMED live (2026-12-16):** the user re-ran and the run completed — captured
  `example.author1` (4), `example.author2` (4), `example.author3` (6, twice). The download no longer hangs.
- **Viewer grouping fix (2026-12-16): the viewer now groups captured stories by author.** The
  live captures were correct (per-run author attribution verified in the DB), but the flat
  viewer listed EVERY `story_media` row for the account — so multiple users interleaved and a
  story captured in two runs appeared twice ("repeated ones / stories from other users"). Fix
  (dashboard-only, `StoryViewer.tsx`): de-duplicate by `itemId` (keep the latest capture) and
  add an author-tab selector (one tab per author, most recent first, with counts) — selecting a
  tab shows only that author's stories; the index resets on author switch. Spec delta updated
  ("Dashboard story-viewer" requirement + 2 scenarios; Save-all wording). 2 new dashboard tests
  (author-tab filtering, de-duplication); the picker's "Page 1 of 1" pagination collides with a
  single-story counter, so the test counter regexes are anchored.
- **Delete captured stories (2026-12-16, task 9):** the user asked for a way to clean captured
  stories — all of an account's, or per author. Backend: `deleteByAccount` / `deleteByAuthor`
  repo methods + `deleteFiles` temp-store method (path-traversal guard) + `deleteCaptured` use
  case (removes rows + temp files; SAVED copies — the user's own files, outside the temp root —
  are kept; NOT gated by the viewing opt-in, since it never opens the browser). API:
  `DELETE /api/story-media` (`accountId` only = all; `+ author` = one author) → `{ deleted }`.
  Dashboard: Delete / Delete all buttons (danger) + a confirm dialog (states what is removed and
  that saved copies are kept); i18n en + es. Spec delta: "Delete captured stories" requirement +
  3 scenarios. Tests: repository (database.test.ts), use-case (story-viewing.test.ts), API
  (app.test.ts), dashboard (story-viewer.test.tsx). Full gate re-run: typecheck 0, lint 0,
  **608 tests pass / 0 fail** (41 files), build OK; `openspec validate --all --strict` 17/17.
- **Native folder picker (2026-12-16, task 10):** the user asked for the Save modal to prompt
  where to download via a native dialog, not a typed path — and it must work in ANY browser (the
  dashboard opens in the default browser, so the Chromium-only File System Access API is out; it
  also exposes no absolute path). Fix: a SERVER-side native folder dialog. Infrastructure:
  `FolderPickerPort` + `NativeFolderPicker` (macOS `osascript` `choose folder`, Windows PowerShell
  `FolderBrowserDialog`, Linux `zenity`/`kdialog`; cancel → `null`, missing tool → throw). API:
  `POST /api/story-media/pick-folder` → `{ path }` / `{ path: null }` / 503
  `STORY_MEDIA_FOLDER_PICKER_UNAVAILABLE` (new error code). Dashboard: the save modal's "Choose
  folder…" button opens the dialog and shows the chosen path (remembered in localStorage); a
  typed-path input is revealed ONLY when the picker is unavailable (never dead-end); i18n en + es.
  The request blocks while the dialog is open (acceptable — the user is looking at it). Spec delta:
  "Save to user-chosen folder" requirement amended + 2 scenarios (native picker, fallback). Tests:
  API (app.test.ts: path / cancel / unavailable), dashboard (story-viewer.test.tsx: picker chosen,
  cancelled, fallback). Full gate re-run: typecheck 0, lint 0, **613 tests pass / 0 fail**
  (41 files), build OK; `openspec validate --all --strict` 17/17.
- **Phantom-stories fix (2026-12-16): captured story media is purged at startup, rows and files
  together.** The user reported that after a restart the viewer still showed author tabs / items
  whose media never loaded. Root cause: `start` wiped the `story-temp/` folders at startup (design
  D8) but the `story_media` rows persisted, so the viewer rendered rows pointing at files that
  were gone. Fix: `start` now ALSO purges the `story_media` rows at startup (new
  `StoryMediaRepository.deleteAll()`, called BEFORE `clearAllRuns()` so a crash mid-cleanup can
  only orphan files, never leave phantom rows). Rows and temp files now live and die together —
  no phantom authors/items. Saved copies (the user's own files) are unaffected. Spec delta:
  "Dashboard story-viewer" requirement + 1 scenario ("Captured media does not outlive the
  session"); design D8 refined. Tests: repository `deleteAll` (database.test.ts). (An `onError`
  viewer safety net was tried and reverted — happy-dom fires `error` for unresolvable `<img>`
  srcs, breaking the existing viewer tests; the startup purge makes it unnecessary.) Full gate
  re-run: typecheck 0, lint 0, **614 tests pass / 0 fail** (41 files), build OK; `openspec
  validate --all --strict` 17/17.
- Next step: the user reviews the phantom-stories fix — restart the app (the gate's `bun run
  build` rebuilds the dashboard bundle in `apps/dashboard/dist`, which `bun start` serves) and
  hard-refresh. Then the workflow follow-up above — review, then `bunx openspec archive
  add-silent-story-viewing` (merges the spec deltas into `openspec/specs/story-viewing/` + the
  `browser-agent` delta), then update the CLAUDE.md module row's spec link to
  `openspec/specs/story-viewing/`. Do NOT archive unilaterally.