# Design

## Context

See proposal.md — Why. The fast path (`collectListDirect`) and the modal (`collectListModal`)
paginate the **same** endpoint (`/api/v1/friendships/{userId}/{label}/`); the server enforces the
same unique-enumeration cap (~1570) for both. Today the fast path is gated to
`expectedTotal < hardCapMinTotal` (1500) and its result is only used when `metTotal=true`. Above
the cap `metTotal` is unreachable for **any** method, so the gate + the `metTotal` requirement
force every large list onto the slow modal scroll for zero completeness gain.

Relevant code (all in `packages/infrastructure/src/browser/playwright-agent.mjs`):
- `workList` entry gate (~line 7256): `expectedTotal < COLLECT.hardCapMinTotal`.
- `directUsable` check (~lines 7263-7265): rejects `ended==="done" && metTotal===false`.
- `collectListDirect` (~line 2412): the re-open loop; its `breakReason` is logged but **not
  returned**.
- `COLLECT.hardCapMinTotal` = 1500, `COLLECT.multiOpenMaxRetries` = 8.

## Goals / Non-Goals

**Goals:**
- Use the fast path for cap-bound lists (`expectedTotal >= hardCapMinTotal`) and accept its
  cap-converged capture instead of demanding the unreachable header total.
- Keep the fast path a pure optimization: `direct_failed` still falls back to the modal;
  `restricted` still hard-stops.

**Non-Goals:**
- Changing the cap itself, the modal path, or the partial-list storage semantics (a cap-bound
  capture is still stored `partial`).
- Speeding up the human-paced fetch cadence (`delayMinMs`/`delayMaxMs`) — a deliberate security
  trade-off, out of scope.
- The own-account collect path (this is the tracked-target scan path only).

## Decisions

**D1 — Drop the `expectedTotal < hardCapMinTotal` entry gate; keep `targetUserId`.**
The gate exists only because the fast path was believed useless above the cap. It is not: the
fast path reaches the same cap faster. The `targetUserId` requirement stays (the fast path needs
it to build the URL). Alternative considered: raise the gate to a larger constant — rejected, it
just re-introduces an arbitrary threshold with no behavioral difference.

**D2 — Return `breakReason` from `collectListDirect`; gate acceptance on it for cap-bound lists.**
`collectListDirect` already computes `breakReason` (logs it). Add it to the returned object. The
caller then distinguishes the two under-cap cases by `expectedTotal`:
- **Below the cap** (`expectedTotal < hardCapMinTotal`): unchanged — accept only when
  `metTotal=true`; an under-capture (`metTotal=false`) falls back to the modal.
- **At/above the cap** (`expectedTotal >= hardCapMinTotal`): accept when the run **converged**
  (`breakReason === "no_convergence"` — a re-open added nothing, i.e. the server surfaced every
  member it will). Any other end (`max_reopens`, `max_list_ms`, `has_more_false` short of the cap)
  falls back to the modal.
Rationale: `no_convergence` is the fast path's analogue of the modal's resume-test "no growth →
hard cap" verdict (spec scenario "A capped list is confirmed without a wasted re-scroll"). Both
mean "the server stopped surfacing new members." Alternative considered: accept any `done` end
above the cap — rejected, it would also accept a budget-exhausted (`max_reopens`) run that never
confirmed convergence.

**D3 — Keep the safety rails byte-for-byte.** `direct_failed` → modal fallback; `restricted` →
hard-stop (never falls back past a restriction). The `directUsable` change only widens acceptance
for converged cap-bound runs; it never touches the restriction path.

## Risks / Trade-offs

- **[Fast path converges to a number well below the cap]** → `no_convergence` still fires (the
  server stopped surfacing), so it is accepted. This matches the modal, which would capture the
  same set; the cap is server-enforced, not method-specific. The capture is stored `partial` and
  the attempt logs `incomplete`, so it is never presented as complete.
- **[Fast path does not converge above the cap (budget exhausted)]** → falls back to the modal
  (D2). Worst case is fast-path time + modal time, but convergence is expected in ~2 opens
  (first open fills to the cap, second adds nothing).
- **[Extra direct requests above the cap could raise rate-limit exposure]** → the fast path uses
  the same endpoint, the same human-paced cadence, and the same restriction hard-stop as the
  modal; it issues no request type the modal does not already make.
- **[Rename + MODIFIED delta must merge cleanly at archive]** → the CLI spec merge is in
  maintenance mode; verify the renamed requirement lands correctly when archiving (use the
  archive skill), and fix the delta before archiving if not.

## Open Questions

- None that change the specs, approach, or task breakdown. (Whether the fast path's `no_growth`
  break fires promptly above the cap is an implementation-verification question, answered by the
  live probe in the tasks — it does not change the design.)