# Proposal

## Why

The direct API fast path currently requires `metTotal=true` (99%+ of the header total) for lists below the cap (1500), but accepts `no_convergence` (re-opens add nothing) for cap-bound lists. This creates a gap: a small list that converges at 98.96% (e.g., 95/96) falls back to the modal, even though the server has surfaced every member it will.

Live probe 2026-12-28: a 96-following list captured 95/96 (98.96%) via the fast path with `break=no_convergence`, but fell back to the modal because `metTotal=false`. The modal then captured 95/96 as well — the fast path had already reached the same result, but the strict threshold forced a slower modal scan.

A converged run means the server has surfaced every member it will — that's as complete as the API allows, regardless of list size. The 99% threshold is appropriate for detecting under-captures (where the API returned fewer users than available), but a converged run is not an under-capture — it's the server's limit.

## What Changes

- Update the fast path acceptance logic to accept `no_convergence` for ALL lists, not just cap-bound ones
- A converged run (re-opens add nothing) is accepted as complete, regardless of whether it met the header total
- Lower the "scanned" threshold from 99% to 98% for non-converged runs (a 96-member list now accepts 95/96 = 98.96% as complete)
- The `metTotal` check remains for non-converged runs (e.g., `max_reopens`, `max_list_ms` ends)

## Capabilities

### Modified Capabilities

- `account-tracking`: The "Direct API fast path for tracked-target list scans" requirement is modified to accept converged runs for all list sizes, not just cap-bound lists.

## Impact

- **Faster scans for small/medium lists** — the fast path will be used more often, avoiding unnecessary modal scans when the API has converged
- **No change to cap-bound behavior** — lists at/above 1500 already accept converged runs
- **No change to security invariants** — the challenge hard-stop and read-back validation are unchanged
- **Spec update required** — the account-tracking spec must be updated to reflect the new acceptance criteria