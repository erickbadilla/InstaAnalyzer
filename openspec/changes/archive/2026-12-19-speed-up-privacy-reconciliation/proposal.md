# Proposal

## Why

The two whole-list privacy reconciliations — story inclusion (`includeStory`) and Close
Friends (`closeFriends`) — pace each checkbox flip at 1–3 s randomized. For an account with
~500 followers, an inclusion run of a single whitelist member means ~499 flips, so the pace
sleep dominates the run: ~25–35 min. The user directed a faster pace (2026-12-19): the
reconciliation passes should run at an aggressive **150–500 ms randomized** pace, cutting a
500-follower inclusion run to ~6–7 min (~4–5× faster).

## What Changes

- The `includeStory` and `closeFriends` reconciliation passes pace their row changes at
  **150–500 ms randomized** (was 1–3 s). Randomization stays — it is the safety property
  (ADR 0013, spec §16.3); only the width changes, exactly as the 2026-11-21 amendments did.
- The post-flip read-back poll interval drops 400 ms → 150 ms in both passes: the flip is
  detected sooner. The read-back stays bounded (8 s deadline) and honest — a click never
  assumes success. (The shared `hideStoryStatePollMs` constant also speeds up the per-item
  `hideStory` read-back detection — a pure win; its 1–3 s per-item pace is unchanged.)
- The `includeStory` pass stops clearing the in-list search filter after every flip; it clears
  only when a filter was actually set (the locate-fallback or the re-sort re-anchor). The
  Close Friends pass already does this (`viaSearch`). The leftover-filter safety net is kept —
  a scan never sees a stale filter.
- **Not changed:** the per-item `hideStory`/`unfollow`/`removeFollower`/`block`/`unblock` pace
  (stays 1–3 s, ADR 0013), the loop structure (one flip per scan, per-flip read-back), the
  stop rules (a challenge hard-stops), and the per-run bounds (500 toggles / 5,000 members).

This change DOES touch account-changing behavior — the reconciliation passes change the story
hidden list and the Close Friends list. Governing ADRs: **0013** (supervised visible
execution), **0014** (story inclusion), **0015** (Close Friends). The supervised-execution +
read-back invariants are UNCHANGED: every change is still read back before success is claimed,
a challenge still hard-stops the run, and no restricted request is auto-retried. Only the pace
width, the read-back poll interval, and one wasted filter-clear change.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `close-friends`: the "Apply bounds, pacing, and stop rules" requirement's pace changes from
  "1–3 s randomized per change" to "150–500 ms randomized per change".
- `story-privacy`: a new requirement — the includeStory reconciliation pass paces its row
  changes at 150–500 ms randomized with a per-flip read-back, making the pace the canonical
  source of truth (consistent with close-friends; the decision is ADR 0014's).

## Impact

- **Agent**: `packages/infrastructure/src/browser/playwright-agent.mjs` — the `ACTIONS` pace +
  read-back-poll constants and their doc comments, and `runIncludeStoryPass`'s `flip()`
  filter-clear.
- **Session option docs**: `packages/infrastructure/src/browser/playwright-session.ts` (the
  `actionIncludeStory` / `actionCloseFriends` override comments reference the production pace).
- **Specs**: `openspec/specs/close-friends/spec.md` (MODIFIED),
  `openspec/specs/story-privacy/spec.md` (ADDED).
- **ADRs**: `docs/adr/0014-story-inclusion-hidden-list-reconciliation.md` (the include-pass
  pace bullet) AND `docs/adr/0015-close-friends-lists.md` (the Close Friends pace) — both
  amended. ADR 0013 is NOT amended (the per-item pace is unchanged).
- **Tests**: the browser-session tests override the delays via session options, so their logic
  is unaffected; their production-pace comments go stale and are updated. The gate
  (`typecheck`/`lint`/`test`/`build`) verifies.