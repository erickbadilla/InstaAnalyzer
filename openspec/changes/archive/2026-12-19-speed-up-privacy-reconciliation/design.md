# Design

## Context

See proposal.md — Why. The two whole-list privacy reconciliations (`runIncludeStoryPass`,
`runCloseFriendsPass` in `playwright-agent.mjs`) pace each checkbox flip at 1–3 s randomized
(`ACTIONS.includeStoryDelay*` / `closeFriendsDelay*`), poll the post-flip read-back at 400 ms
(`hideStoryStatePollMs` / `closeFriendsStatePollMs`), and — includeStory only — clear the
in-list search filter after every flip. For ~500 followers the pace sleep dominates
(~25–35 min/run). The user directed an aggressive 150–500 ms pace (2026-12-19).

Constraints (unchanged): supervised visible execution (ADR 0013), every change read back before
success is claimed, a challenge hard-stops the run, no auto-retry. The loop structure (one flip
per scan, per-flip read-back) is unchanged — the user explicitly declined batching.

## Goals / Non-Goals

**Goals:**
- Cut the reconciliation pace to 150–500 ms randomized (both passes).
- Detect the flip sooner (read-back poll 400 ms → 150 ms).
- Remove the wasted per-flip filter-clear (includeStory).

**Non-Goals:**
- Batching flips / deferring the read-back (user declined — per-flip read-back stays).
- Changing the per-item `hideStory`/`unfollow`/`removeFollower`/`block`/`unblock` pace
  (stays 1–3 s, ADR 0013).
- Changing the loop structure, the stop rules, or the per-run bounds (500 toggles / 5,000).

## Decisions

### D1: Pace width 150–500 ms, randomization kept

`ACTIONS.includeStoryDelayMinMs/MaxMs` + `closeFriendsDelayMinMs/MaxMs`: 1000/3000 → 150/500.
The randomization is the safety property (spec §16.3 / ADR 0013) — only the width changes, as
the 2026-11-21 amendments did. The user chose the aggressive range (2026-12-19).

*Alternative considered:* a moderate 300–800 ms range. Rejected by the user — they want the
aggressive pace.

### D2: Read-back poll 400 ms → 150 ms (shared constant)

`ACTIONS.hideStoryStatePollMs` + `closeFriendsStatePollMs`: 400 → 150. `waitFlip` polls until
the target state or the 8 s deadline — bounded + honest, just detecting the flip sooner. The
shared `hideStoryStatePollMs` also speeds up the per-item `hideStory` read-back detection (a
pure win — the read-back still happens; its 1–3 s per-item pace is unchanged).

*Alternative considered:* a separate constant for the reconciliation passes (leaving hideStory
at 400 ms). Rejected — the poll interval is a read-back detection speed, not a pace; a shared
constant is simpler and the hideStory benefit is harmless.

### D3: includeStory clears the filter only when one was set

`runIncludeStoryPass`'s `flip()` calls `setFilter("")` unconditionally — even when no filter was
ever set (the common path: the row is found in the unfiltered scan). The fix: clear only when a
filter was actually set during the flip. There are exactly two filter-setting paths, and the
tracking must cover BOTH (a scan must never see a stale filter):
1. the locate-fallback (`setFilter(username)` when the row is not found initially);
2. `waitFlip`'s re-sort re-anchor (`setFilter(username)` when the commit evicts the row).

The Close Friends pass already does this correctly (`viaSearch`). The implementation tracks a
filter-active flag across both paths and clears only when it is set.

*Alternative considered:* keep the unconditional clear. Rejected — it is ~100–400 ms of wasted
work per flip (a click + Ctrl+A + Delete + a possible re-render), which matters at the
aggressive pace.

## Risks / Trade-offs

- [The aggressive pace raises rate-limit / detection risk] → the randomization is kept (never a
  fixed cadence); a challenge still hard-stops the run (no auto-retry), the user resolves it in
  the window and resumes. The user accepted this tradeoff (2026-12-19).
- [The filter-clear tracking misses a filter-setting path → a stale filter leaks into a scan,
  mis-counting the list] → the tracking covers BOTH paths (locate-fallback + waitFlip
  re-anchor); the Close Friends pass's `viaSearch` is the proven precedent.
- [The faster read-back poll increases `evaluate()` calls] → bounded by the 8 s deadline; the
  extra reads are cheap DOM queries. No behavioral change (the loop still waits for the target).

## Migration Plan

No data migration — the change is constants + a small logic fix in the agent. Rollback: revert
the constants + the filter-clear logic. The feature stays gated by the existing supervised +
per-run consent model (no new gating).