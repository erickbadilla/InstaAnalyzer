# Proposal

## Why

The movement card for a tracked target reports "Member movement cannot be determined — the lists were not captured completely" whenever either of the two most recent snapshots has a `partial` member list — even though those snapshots **did** capture member rows (a subset of the full list), and the member-list card directly above already shows those captured members (with avatars). So the "not scannable" state reads as a contradiction. The obvious fix — diffing the two captured member sets — was tried and disproved by a real case: two partial captures of the same list are *arbitrary subsets*, so their diff manufactures false movement (accounts that never changed read as "gained" / "lost"). The honest resolution: keep the count deltas as the definitive signal, withhold the member diff for partial lists, and replace the confusing "not scannable" marker with an explicit partial-capture note + the captured-vs-total counts.

## What Changes

- The movement view keeps the count deltas as the definitive signal for every kind.
- The member diff (New / Lost) is shown **only when both lists are fully `scanned`** — unchanged from today.
- When either list is **`partial`** (both have rows), the card **withholds the member diff** — two partial captures are arbitrary subsets of the same list, so diffing them is false movement — and instead shows an honest partial-capture note + the captured-vs-total counts. The captured members stay browsable in the member-list card above.
- When either snapshot has **no rows** for a kind (counts-only / walled / blocked), the card keeps the count deltas + the not-scannable marker (unchanged).
- The per-kind movement result carries a **basis** (`complete` / `captured` / `none`) in place of the `scannable` boolean, plus the newer snapshot's `capturedCount`, so the dashboard labels the card correctly. This is an API-contract change to the movement DTO (dashboard and API ship together).

## Capabilities

### New Capabilities

None — this change modifies an existing capability.

### Modified Capabilities

- `account-tracking`: the **"Movement derivation for a target"** requirement changes. A `partial` list that still has rows now yields the count deltas + an honest partial-capture note + the captured-vs-total counts (no member diff — two partial captures are arbitrary subsets, so diffing them is false movement) instead of being marked not-scannable; the definitive-diff and counts-only behaviors are preserved.

## Impact

- `packages/application/src/use-cases/tracking.ts` — `GetTrackedMovementUseCase` (compute the member diff only for fully-scanned kinds; compute the basis + capturedCount) and the `TrackedMovementKindResult` type (`scannable` → `basis`).
- `apps/api/src/schemas.ts` — `trackedMovementKindSchema` DTO (`scannable` → `basis` + `capturedCount`).
- `apps/dashboard/src/screens/Tracking.tsx` — movement card rendering (definitive New / Lost for scanned lists; a partial-capture note + captured-vs-total counts for partial lists).
- `apps/dashboard/src/i18n/en.ts` + `es.ts` — the partial-capture note (the "Included / Excluded" labels are removed).
- Tests — `packages/application/tests/tracking.test.ts` (movement derivation for partial lists) and `apps/dashboard/tests/tracking-screen.test.tsx` (movement card labeling).
- **No account-changing behavior** — tracking is read-only analysis (spec: "Tracking is read-only analysis"); no ADR 0013 supervised-execution or read-back concerns apply.
- **No DB migration** — the `partial` status is already persisted (`tracked_snapshots` allows `scanned` / `partial` / `not_scannable`).