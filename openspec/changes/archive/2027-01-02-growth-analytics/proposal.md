# Proposal

## Why

The longitudinal snapshot data is the app's most unique asset, but the assistant's only snapshot
tool is `compare_snapshots` — a two-point diff. There is no "how fast am I growing / what's my
churn / when do I hit 10k" analysis. The data exists (snapshots are never pruned) and is completely
unused by the AI. Growth analytics turns that dormant history into insight the assistant can
reason over.

## What Changes

- Add a new capability `growth-analytics`: growth metrics (follower growth rate, churn/unfollow
  rate, net growth) and a growth forecast (projected count at a future date / when a target is
  reached), computed across the account's snapshot series — derived on demand, never stored.
- Add a new read-tier AI tool `growth_trends` (scope `read.snapshots`) so the assistant can answer
  growth questions and forecast.
- Handle sparse history honestly: with fewer than the minimum snapshots for a meaningful rate, the
  analysis reports "not enough history" and never fabricates a rate or forecast.

**Account-changing behavior:** none — this change is read-only analysis over existing snapshots. It
touches no Instagram account and adds no execution path.

## Capabilities

### New Capabilities

- `growth-analytics`: growth analysis over the snapshot series — growth rate, churn, net growth,
  and forecast, derived on demand. A durable behavior: longitudinal growth insight.

### Modified Capabilities

- `ai-tools`: add the `growth_trends` read tool — growth metrics + forecast, gated by the
  `read.snapshots` scope.

## Impact

- New capability spec `openspec/specs/growth-analytics/spec.md` (created on archive).
- `packages/application/src/use-cases/` — new growth-analysis use case (reads the snapshot series).
- `packages/application/src/use-cases/ai-tools.ts` — new tool registration.
- Permission scope: `read.snapshots` (existing — same scope `compare_snapshots` uses; no new scope).
- Dashboard growth chart is explicitly deferred to a follow-up change (this change is the
  analysis + AI tool only).