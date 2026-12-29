# Design

## Context

The direct API fast path (ADR 0028) paginates the friendships endpoint via `page.evaluate(fetch(...))`, re-opening to accumulate the union across the server's per-open slices. The acceptance logic (design D2) currently distinguishes two cases:

- **Below the cap (< 1500):** Requires `metTotal=true` (99%+ of the header total) to accept the fast path result
- **At/above the cap (≥ 1500):** Accepts `no_convergence` (re-opens add nothing) because the header total is unreachable for any method

This creates a gap: a small list that converges at 98.96% (e.g., 95/96) falls back to the modal, even though the server has surfaced every member it will. The modal then captures the same result, but the fast path was already complete.

The `no_convergence` break reason means the server has surfaced every member it will — a re-open added nothing. This is the server's limit, not an under-capture. The 99% threshold is appropriate for detecting under-captures (where the API returned fewer users than available), but a converged run is not an under-capture.

## Goals / Non-Goals

**Goals:**
- Accept converged runs (`no_convergence`) for ALL list sizes, not just cap-bound ones
- Reduce unnecessary modal scans when the fast path has already reached the server's limit
- Maintain the security invariants (challenge hard-stop, read-back validation)

**Non-Goals:**
- Not changing the cap threshold (1500)
- Not changing the modal path's behavior
- Not changing the challenge/restriction handling

## Decisions

**Decision 1: Accept `no_convergence` for all list sizes**

The acceptance logic is updated to check `no_convergence` first, regardless of list size:

```javascript
const directUsable =
  direct.ended !== "direct_failed" &&
  (direct.ended !== "done" ||
    direct.breakReason === "no_convergence" ||
    direct.metTotal !== false);
```

This means:
- A converged run is accepted (the server's limit has been reached)
- A non-converged run below the cap still requires `metTotal=true`
- A non-converged run at/above the cap falls back to the modal (unchanged)

**Rationale:** A converged run means the server has surfaced every member it will. Whether the list is 96 or 2312 members, a converged run is as complete as the API allows. The modal would hit the same limit.

**Decision 2: Lower the "scanned" threshold from 99% to 98%**

The `isShort` threshold is lowered from 0.99 to 0.98:

```javascript
const isShort = expectedTotal !== null && capturedCount < expectedTotal * 0.98;
```

This means a 96-member list now accepts 95/96 (98.96%) as complete, instead of requiring 96/96 (100%).

**Rationale:** The 99% threshold was too strict for small lists. A 96-member list needs 95.04 members to meet 99%, which rounds up to 96 (100%). Lowering to 98% accepts 95/96 (98.96%), which is close enough to the header total to be considered complete. The modal's extraction slack is similar (a small list can render a row or two fewer than its header count).

**Alternative considered:** Keep the 99% threshold and rely solely on `no_convergence` for acceptance. Rejected: a non-converged run at 98.96% (e.g., ended via `max_reopens`) would still fall back to the modal, even though the capture is nearly complete. Lowering to 98% accepts these near-complete captures as well.

**Decision 3: Update the spec to reflect the new acceptance criteria**

The account-tracking spec is updated to:
- Accept converged runs for all list sizes
- Clarify that the "under-capturing" scenario applies only to non-converged runs
- Add a new scenario for converged runs

**Rationale:** The spec must match the implementation. The current spec says "below the cap the capture SHALL be validated against the header total", which implies a strict threshold. The new spec says "a converged run SHALL be accepted for ALL list sizes", which captures the semantic meaning.

## Risks / Trade-offs

**Risk 1: A converged run might miss members the modal could capture**

The modal uses GraphQL, which might return different results than the REST API. A converged REST API run might miss members that the modal's GraphQL would capture.

**Mitigation:** Live probe 2026-12-28 showed that a converged REST API run (95/96) matched the modal's result (95/96). The REST API and GraphQL appear to return the same members for converged runs. If this changes in the future, the acceptance logic can be revisited.

**Risk 2: The 99% threshold is still used for non-converged runs**

A non-converged run below the cap still requires `metTotal=true` (99%+). This might cause unnecessary modal scans for lists that are 98.9% complete but didn't converge.

**Mitigation:** This is intentional. A non-converged run means the server might have more members to surface (the re-open budget or time limit was hit). The modal's multi-open accumulation might capture more. Only a converged run (the server's limit) is accepted without modal fallback.

**Trade-off:** The change accepts slightly less-complete captures (98.96% instead of 99%+) for converged runs, but avoids unnecessary modal scans. This is a net win: the modal would capture the same result, but the fast path is faster.