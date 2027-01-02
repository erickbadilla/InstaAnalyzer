# Design

## Context

See proposal.md — Why. Snapshots are never pruned, so the longitudinal series accumulates for free
(the only constraint is that the user runs collects over time). Movement is derived on demand from
snapshots and never stored (ADR 0016). `compare_snapshots` is a two-point diff under the
`read.snapshots` scope. The follower-movement spec already renders a follower-count trend chart —
a visualization, not an analysis.

Constraints that shape the approach:
- Counts alone cannot separate gained from lost — churn requires movement (set differences between
  consecutive snapshots), not just `followerCount` deltas.
- The analysis must be honest about sparse history (a fresh account has 1–2 snapshots).

## Goals / Non-Goals

**Goals:**
- Growth metrics (follower growth rate, churn, net growth) across the whole snapshot series.
- A growth forecast (projected count / target date), labeled as a projection.
- An on-demand `growth_trends` read tool.

**Non-Goals:**
- No dashboard growth chart (deferred to a follow-up change — this change is the analysis + AI tool).
- No sophisticated forecast model (linear projection is v1; logistic/seasonal models are future).
- No new storage (everything derived on demand from existing snapshots).
- No Instagram-changing behavior (read-only analysis).

## Decisions

**D1 — Read the whole snapshot series, not just the two most recent.**
Growth rate and churn are properties of the trajectory, so the use case reads all of the account's
snapshots (ordered by `capturedAt`). *Alternative:* reuse `compareSnapshots` (two-point) — rejected,
a two-point diff cannot produce a rate or churn across the series.

**D2 — Churn derives from set differences between consecutive snapshots.**
Lost followers between snapshot[i] and snapshot[i+1] are the set difference of the follower entries
(keyed by profile id, so a rename is not churn). Churn aggregates those across the series. Counts
alone cannot separate gained from lost, so movement data is required. *Alternative:* count deltas —
rejected (cannot isolate losses).

**D3 — Linear forecast (v1), explicitly labeled a projection.**
`count(t) = count(now) + rate × (t − now)`, solved for a target date. Labeled as a projection with
its basis (the snapshots it spans). *Alternative:* logistic/seasonal models — rejected for v1 (naive
linear is honest and explainable; richer models are a future change once the data warrants).

**D4 — Minimum-snapshot threshold; below it, "not enough history."**
A meaningful rate needs at least a couple of snapshots; below the threshold the analysis reports
"not enough history" and never fabricates. The exact threshold is an implementation detail (≥2 for a
rate; the forecast needs enough history for a stable rate). *Alternative:* always compute — rejected
(a 1-snapshot "rate" is meaningless and would mislead).

**D5 — Tool `growth_trends`, scope `read.snapshots`, tier `read`.**
Same scope as `compare_snapshots` (snapshot analysis); no new scope; enabled by the conservative
default. *Alternative:* `read.analytics` — rejected, `read.snapshots` is the established scope for
snapshot-derived analysis.

## Risks / Trade-offs

- **Performance on a long series** (many snapshots × many entries). → Snapshots are bounded (the
  user collects periodically); computation is on demand. If it ever hurts, add a cache later — not
  now.
- **Linear forecast is naive** (real growth isn't linear). → Labeled as a projection with its basis;
  richer models are future work.
- **Churn needs movement between every consecutive pair.** → Derived on demand (ADR 0016); keyed by
  profile id so renames don't inflate churn.
- **Sparse history on fresh accounts.** → "Not enough history" is an honest, expected state (D4).

## Migration Plan

Additive only — a new use case and a tool registration over existing snapshots. No schema change, no
data migration. Rollback = remove the tool registration and use case.