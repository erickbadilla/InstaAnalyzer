# Proposal

## Why

The direct REST API fast path (ADR 0028) is gated to lists **below** the platform's
unique-enumeration cap (`hardCapMinTotal` = 1500). For lists at/above the cap the fast path is
skipped and the slow modal scroll runs — even though the modal hits the **same** server-side cap
and produces the **same** capped result. Live census 2026-12-28: a 2312-following list took ~297s
via the modal and captured 1575 (the cap). The fast path reaches that same cap with cheap `fetch`
pagination instead of DOM scrolling, so gating it out forces the slow path for **zero**
completeness gain.

## What Changes

- Extend the direct API fast path to lists at/above the unique-enumeration cap: drop the
  `expectedTotal < hardCapMinTotal` entry gate (keep the `targetUserId` requirement).
- For cap-bound lists, accept the fast path's capture when it **converges to the cap**
  (`no_convergence`/`no_growth` after re-opens) instead of demanding `metTotal=true` — which is
  unreachable above the cap for **any** method, the modal included.
- Safety rails unchanged: a plain API rejection (`direct_failed`) still falls back to the modal;
  a challenge/restriction still hard-stops (never falls back past a restriction).
- Amends ADR 0028's gating — a refinement of the fast path's reach, not a boundary change (it
  remains a pure optimization over the modal).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `account-tracking`: the "Direct API fast path for small and medium lists" requirement is
  extended to **all** list sizes — at/above the cap, a cap-converged capture is accepted instead
  of demanding the unreachable header total. The requirement is renamed to drop the "small and
  medium" qualifier.

## Impact

- `packages/infrastructure/src/browser/playwright-agent.mjs`: the `workList` fast-path gate +
  `directUsable` check; `collectListDirect` returns its `breakReason` so the caller can tell a
  cap-converged capture from an under-capture.
- `openspec/specs/account-tracking/spec.md` (fast-path requirement + scenarios),
  `docs/adr/0028-direct-api-pagination-fast-path.md` (gating amendment),
  `docs/feasibility/instagram-capabilities.md` §5.10 (cap facts).
- Tests: `packages/infrastructure/tests/browser-tracking.test.ts` (large-list fast-path case).
- **Read-only**: this touches only the scan (read) path — no account-changing behavior, so no
  ADR-0013 supervised-execution surface is added. Governing decision: ADR 0028.