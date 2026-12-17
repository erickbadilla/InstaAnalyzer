# Tasks

## 1. Phase 0 — validation probe

- [ ] 1.1 Write `job-tmp/story-tray-probe.mjs` (throwaway, gitignored): open the home feed in a
  visible browser, extract the stories tray from the SSR `"tray":[…]` blob AND the DOM
  `aria-label="Story by …"` mirror, and report the per-user shape (`{id, seen, user:{pk,
  username, profile_pic_url}}`). Verify: the script runs and writes a report to
  `job-tmp/story-tray-probe-out/`.
- [ ] 1.2 The user runs the probe against their logged-in session; review the report. Verify: the
  tray shape is confirmed (SSR primary + DOM mirror) and reading it triggered no view-record. If
  the tray shape has drifted, STOP and revisit the capture source (design D1) before any feature
  code.
- [ ] 1.3 Record the probe outcome in `docs/feasibility/instagram-capabilities.md` §5.8 and the
  `playwright-agent.mjs` file header. Verify: both carry the dated outcome.

## 2. Domain + application — tray-scan core

- [ ] 2.1 Add the tray-hit domain type (`packages/domain/src/`): username, user id, seen-state,
  profile-pic url. Verify: typecheck passes and the type is exported from the domain index.
- [ ] 2.2 Add `BrowserSessionPort.scanStoryTray` (`packages/application/src/ports.ts`) and the test
  fake (`packages/application/tests/fakes.ts`). Verify: typecheck passes and the fake returns a
  tray.
- [ ] 2.3 Add `StoryTrayScanUseCase`
  (`packages/application/src/use-cases/story-tray-scan.ts`): run the scan, cross-reference the hits
  against the latest followings snapshot (keeping only people the user follows; prompting to collect
  followings when there is no snapshot), and hold the result as an ephemeral snapshot (no DB write).
  Verify: unit tests cover the cross-reference (following hit, non-following hit, no-snapshot prompt)
  and the snapshot shape.

## 3. Agent — scanStoryTray + tray adapter

- [ ] 3.1 Add the `scanStoryTray` method and a tray page adapter to
  `packages/infrastructure/src/browser/playwright-agent.mjs`: navigate to the home feed, bounded
  poll, extract the tray SSR-first with a DOM `aria-label` fallback; install NO interception.
  Verify: a hermetic fixture test (`story-tray-scan.test.ts`) drives the flow — the tray is
  extracted, no request is intercepted, and no view-record fires.
- [ ] 3.2 Wire the port method through the session adapters
  (`packages/infrastructure/src/browser/playwright-session.ts` / `unavailable-session.ts`).
  Verify: typecheck passes and the session test covers the new method.

## 4. API — scan + snapshot endpoints

- [ ] 4.1 Add the story-tray endpoints (`apps/api/src/modules/`): `POST /api/story-tray/scan`
  (trigger the scan and return the snapshot) and `GET /api/story-tray` (re-fetch the current),
  loopback + token-gated per `api-security`. Verify: integration tests cover scan → snapshot, GET
  re-fetch, and token-gating.

## 5. Dashboard — active-stories view + hand-off

- [ ] 5.1 Add the active-stories screen (`apps/dashboard/src/screens/`): list only the people the
  user follows who have active stories from the latest scan, marking NEW (unseen) stories and
  sorting them first, each with its seen-state, plus the scan time and a Scan button. Verify: a
  component test covers the list (followings only), new-first ordering, seen-state, and scan time.
- [ ] 5.2 Add the hand-off to story-viewing: clicking a user selects them (several can be
  selected); a "view selected" action runs story-viewing on all selected as ONE run (single
  consent); when the story-viewing opt-in is off, prompt to enable it and do not view. Verify:
  component tests cover click-to-select, view-selected (one run), and opt-in-off prompt.
- [ ] 5.3 Add i18n (en + es) for the new screen (`apps/dashboard/src/i18n/en.ts` + `es.ts`).
  Verify: the new keys exist in both locales.

## 6. Integration — gate + doc-sync

- [ ] 6.1 Run the full gate from the repo root (`bun install && bun run typecheck && bun run lint
  && bun test && bun run build`). Verify: all pass.
- [ ] 6.2 Run the `doc-sync` skill (CLAUDE.md module row, docs/README.md capability list,
  feasibility §5.8, and the security review's read-scope note if it warrants). Verify: the docs
  agree with the code.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied
  (`bunx openspec archive add-story-tray-scan`), then run `doc-sync` (the archive merges the spec
  delta only; it does not touch the feasibility doc or the CLAUDE.md module row).

## Resume notes

- Seed proposal (2026-12-17): all planning artifacts written (proposal, spec for `story-tray-scan`,
  design, tasks). Nothing implemented yet. The tray view is filtered to the people the user follows
  (followings) only — non-following tray hits are excluded. The design's open questions (the exact
  home-feed URL, SSR de-dup/ordering) are resolved by the Phase 0 probe (1.1/1.2) and during
  implementation — they do not block the task breakdown.
- Next step: write the Phase 0 probe (1.1), then the user runs it (1.2). Do NOT write feature code
  until the probe confirms the tray's current shape.