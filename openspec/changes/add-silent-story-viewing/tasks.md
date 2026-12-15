# Tasks

## 1. Phase 0 — live probe (hard gate)

- [ ] 1.1 Write `job-tmp/story-probe9.mjs` (throwaway, gitignored): open a real story viewer
  with a `page.route()` handler aborting the view-record mutation (doc_id re-discovered from a
  fresh capture, not hardcoded), capture the bucket response, and measure client retry /
  player-break / `logging_client_events` telemetry behavior; also exercise a video download and
  a non-followed public account. Verify: the script runs and writes a report to
  `job-tmp/story-probe-out9/`.
- [ ] 1.2 The user runs the probe against their logged-in session; review the report. Verify:
  the block suppresses the view (author-side view list stays empty), the client's
  retry/break/telemetry behavior is understood, and a video URL downloads cleanly. If any of
  these fails, STOP and revisit the approach (design D1) before any feature code.
- [ ] 1.3 Record the probe outcome in `docs/feasibility/instagram-capabilities.md` §5.8 and the
  `playwright-agent.mjs` file header. Verify: both carry the dated outcome.

## 2. Decision record — ADR 0024

- [ ] 2.1 Write `docs/adr/0024-silent-story-viewing.md` (decision, risks, the experimental
  request-interception carve-out, the Phase 0 gate) and add it to the `docs/adr/README.md`
  index. Verify: the ADR exists, is linked from the index, and is referenced from `design.md`.

## 3. Agent — interception, capture, download

- [ ] 3.1 Add the request-interception handler to
  `packages/infrastructure/src/browser/playwright-agent.mjs`: match POSTs to `/api/graphql`
  whose body carries the record-mutation doc_id and `route.abort()` them; let the bucket query
  through. Verify: the match/abort logic is unit-tested against the captured request shape; the
  live behavior is the Phase 0 probe's (1.2).
- [ ] 3.2 Add bucket-response capture + auto-download-to-temp (fetch each media URL server-side
  into a per-run temp folder; image and video). Verify: a unit test confirms items land in temp
  with the expected names. (Temp-cleanup timing is a design open question — confirm during
  implementation; it does not block this task.)
- [ ] 3.3 Add the `viewStories` method (orchestrate: navigate → open viewer with interception →
  capture → download → report the block as applied, never as externally verified). Verify: a
  fixture test drives the flow end-to-end against a local story fixture.

## 4. Domain + database — story_media

- [ ] 4.1 Add `story_media` domain entities (`packages/domain/src/`) and a migration
  (`packages/infrastructure/src/database/migrations.ts`) for the metadata table (item id,
  author, media type, taken_at, temp path, saved path). Verify: the migration applies and a
  repository test round-trips a record.

## 5. Application — use case + gating

- [ ] 5.1 Add the story-viewing use case (`packages/application/src/use-cases/`): target
  selection (followers / followings / free-text public usernames), the global opt-in gate (off
  by default), per-run consent, and orchestration of the agent run. Verify: unit tests cover the
  gate, consent, and target selection.

## 6. API — serve + save endpoints

- [ ] 6.1 Add the serve-temp-media and save endpoints (`apps/api/src/modules/`), loopback +
  token-gated per `api-security`. Verify: integration tests cover serving a temp file and
  copying it to the user-chosen folder, with path traversal rejected.

## 7. Dashboard — story-viewer + opt-in

- [ ] 7.1 Add the story-viewer screen (`apps/dashboard/src/screens/`): render the temp media
  with swipe navigation and Save / Save all controls at the top-right. Verify: a component test
  covers swipe + save.
- [ ] 7.2 Add the global opt-in setting + per-run consent dialog (ban-risk disclosure, ADR 0013
  style). Verify: a component test covers the opt-in gate and the consent dialog.

## 8. Integration — gate + doc-sync

- [ ] 8.1 Run the full gate from the repo root (`bun install && bun run typecheck && bun run
  lint && bun test && bun run build`). Verify: all pass.
- [ ] 8.2 Run the `doc-sync` skill. Verify: the docs agree with the code.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied
  (`bunx openspec archive add-silent-story-viewing`), then run `doc-sync` (archive merges the
  spec deltas only; it does not touch the ADR index / feasibility / security review).

## Resume notes

- Seed proposal (2026-12-15): all planning artifacts written (proposal, specs for
  `story-viewing` + `browser-agent`, design, tasks). Nothing implemented yet.
- Next session: start at task 1.1 (write the Phase 0 probe). The probe is a HARD GATE — do not
  begin feature code (tasks 3+) until 1.2 confirms the mechanism works. The probe needs the
  user's logged-in session to run.
- Two design open questions to settle during implementation (not blockers): temp-cleanup timing
  (design.md) and whether a global "save everything across all accounts" is ever wanted
  (deferred — per-account Save all only for now).