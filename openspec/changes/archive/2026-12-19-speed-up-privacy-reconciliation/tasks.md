# Tasks

## 1. Agent reconciliation speed-up (pace + read-back + filter-clear)

- [x] 1.1 In `packages/infrastructure/src/browser/playwright-agent.mjs`, set the reconciliation pace + read-back-poll constants and update their doc comments: `ACTIONS.includeStoryDelayMinMs/MaxMs` + `ACTIONS.closeFriendsDelayMinMs/MaxMs` from `1_000/3_000` → `150/500` (the randomization stays — only the width changes; note the 2026-12-19 amendment in the comments), and `ACTIONS.hideStoryStatePollMs` + `ACTIONS.closeFriendsStatePollMs` from `400` → `150` (the 8 s state timeouts are unchanged). Amend the `includePace` comment (~line 4664) and the closeFriends pass comment (~line 5024) that state "1–3 s". Verify: `bun run typecheck` passes; the constants read 150/500 + 150.
- [x] 1.2 In `runIncludeStoryPass`'s `flip()` (same file), clear the in-list search filter ONLY when one was actually set — track a filter-active flag across BOTH filter-setting paths (the locate-fallback `setFilter(username)` and `waitFlip`'s re-sort re-anchor), mirroring the Close Friends pass's `viaSearch`. The leftover-filter safety net is kept (a scan must never see a stale filter). Verify: the existing browser-session includeStory tests pass (they exercise the pass against the fixture); `bun run typecheck && bun run lint` pass.
- [x] 1.3 Update the stale production-pace comments: `packages/infrastructure/src/browser/playwright-session.ts` (the `actionIncludeStory` option doc, ~lines 168–170, "production default 1–3 s") and `packages/infrastructure/tests/browser-session.test.ts` (~lines 2349, 2353, "1–3 s per change" / "1–3 s pace") → the 150–500 ms pace. No test logic changes (the tests override the delays via session options). Verify: `bun test` passes; the comments reflect the new pace.

## 2. Integration + docs

- [x] 2.1 Run the full gate: `bun install && bun run typecheck && bun run lint && bun test && bun run build`. Verify: all green.
- [x] 2.2 Invoke the `doc-sync` skill: amend `docs/adr/0014-story-inclusion-hidden-list-reconciliation.md` (the "A fast pace, still variable" bullet) and `docs/adr/0015-close-friends-lists.md` (the "1–3 s randomized pace") to the 150–500 ms range (dated 2026-12-19, appended as amendments — never rewrite history); verify the close-friends + story-privacy spec deltas agree with the implementation. Verify: the docs agree with the code.

## Workflow follow-up

- Archive the change after the project's review requirements are satisfied (`openspec archive speed-up-privacy-reconciliation`).
- Verify the archived result (the deltas are synced into `openspec/specs/close-friends/` + `openspec/specs/story-privacy/`).

## Resume notes

- Apply phase COMPLETE (5/5). Code: agent pace constants (150/500 + 150 ms read-back poll), includeStory `flip()` filter-clear (`filterActive`), stale comments. Docs: ADR 0014/0015 amendments + security review §10/§11.
- The full gate is GREEN: `bun install && typecheck && lint && bun test && build` → 834 pass / 0 fail, dashboard build ok (exit 0). `openspec validate --all --strict` passes (20/20).
- NEXT (cold-session recovery): the change is implemented + verified — review it, then archive (`openspec archive speed-up-privacy-reconciliation`) and verify the deltas synced into `openspec/specs/close-friends/` + `openspec/specs/story-privacy/`. The user chose the aggressive 150–500 ms pace and declined batching (per-flip read-back stays); ADR 0013 is NOT amended (per-item pace unchanged).