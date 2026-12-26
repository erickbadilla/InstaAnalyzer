# Tasks

## 1. Application layer — movement derivation from captured members

- [x] 1.1 Update `TrackedMovementKindResult` and `GetTrackedMovementUseCase` together in `packages/application/src/use-cases/tracking.ts`: replace `scannable: boolean` with `basis: "complete" | "captured" | "none"` and add `capturedCount: number`; derive the per-kind basis from the two list statuses (both `scanned` → `"complete"`; both have rows with at least one `partial` → `"captured"`; either `not_scannable` → `"none"`); compute the diff whenever both snapshots have rows for the kind (reuse `diffSnapshots` + `canonicalizeEntryIds`, so a rename is never movement); return the newer snapshot's captured row count per kind; verify `bun run typecheck` passes.
- [x] 1.2 Update/add cases in `packages/application/tests/tracking.test.ts`: a partial list (both snapshots have rows) yields a captured-member diff with `basis: "captured"` and the captured count; a both-`scanned` pair yields `basis: "complete"`; counts-only yields `basis: "none"` + count deltas (unchanged); rename is not movement; verify `bun test packages/application/tests/tracking.test.ts` passes.

## 2. API layer — movement DTO

- [x] 2.1 Update `trackedMovementKindSchema` in `apps/api/src/schemas.ts`: `scannable` → `basis` (`t.UnionEnum(["complete", "captured", "none"])`) and add `capturedCount: t.Number()`, matching the use-case result; verify the movement endpoint returns the new shape (update the endpoint test if one exists; `bun run typecheck` passes).

## 3. Dashboard — movement card labeling

- [x] 3.1 Add i18n keys (en + es) in `apps/dashboard/src/i18n/`: the "Included / Excluded" labels, the caveat note framing the diff as a quick comparison that may be incomplete (e.g. "Quick comparison — the scan may not capture every account"), and the captured-vs-total counts string; verify the en/es key-parity test passes.
- [x] 3.2 Update the movement card in `apps/dashboard/src/screens/Tracking.tsx` to switch on `basis`: `"none"` → the not-scannable marker; `"complete"` → the definitive "New / Lost" labels; `"captured"` → the "Included / Excluded" labels + the caveat note + the captured-vs-total counts.
- [x] 3.3 Update/add cases in `apps/dashboard/tests/tracking-screen.test.tsx`: a partial list renders the captured-member labels + caveat (not "not scannable"); a both-`scanned` pair renders the definitive labels; counts-only renders the not-scannable marker; verify `bun test apps/dashboard/tests/tracking-screen.test.tsx` passes.

## 4. Integration

- [x] 4.1 Run the full gate from the repo root (`bun install && bun run typecheck && bun run lint && bun test --parallel && bun run build`); verify green.

## 5. Revision — withhold the member diff for partial lists (real-case feedback)

A real target (two `partial` captures of the same 83-follower list, ~1h apart) diffed to 4 "Excluded" + 6 "Included" accounts that **all still followed** — net delta 0. Two partial captures are arbitrary subsets of the same list, so their diff is false movement. Revision: for `basis: "captured"`, show NO member lists — only the count deltas + an honest partial-capture note + the captured-vs-total counts. The `complete` basis keeps the definitive New / Lost diff. This supersedes the captured-member-diff parts of tasks 1–3.

- [x] 5.1 `packages/application/src/use-cases/tracking.ts`: compute the member diff ONLY when `basis === "complete"` (flip the `=== "none" ? emptyDiff : diffSnapshots(...)` condition to `=== "complete" ? diffSnapshots(...) : emptyDiff`); update the `TrackedMovementBasis` / `GetTrackedMovementUseCase` / `movementBasis` doc comments to describe `captured` as coverage-only (no member diff).
- [x] 5.2 `packages/application/tests/tracking.test.ts`: the two captured tests now assert empty gained/lost for the `captured` kind (basis + capturedCount unchanged); verify `bun test packages/application/tests/tracking.test.ts` passes.
- [x] 5.3 `apps/api/tests/app.test.ts`: the captured-shape endpoint test asserts empty gained/lost for the `captured` kind; verify it passes.
- [x] 5.4 i18n (en + es): remove the four "Included / Excluded" label keys and `capturedOfTotal`; add a `partialCaptureNote` key (the captured-vs-total counts inline); verify the en/es key-parity test passes.
- [x] 5.5 `apps/dashboard/src/screens/Tracking.tsx`: `MovementKindSection` `"captured"` branch renders the partial-capture note + coverage counts (no member lists); remove the Included/Excluded label logic; update the card/section doc comments. Also update the `trackedMovementKindSchema` doc comment in `apps/api/src/schemas.ts`.
- [x] 5.6 `apps/dashboard/tests/tracking-screen.test.tsx`: the `movementCaptured` fixture has empty gained/lost; the captured test asserts the note + counts and the ABSENCE of Included/Excluded labels + member rows; verify `bun test apps/dashboard/tests/tracking-screen.test.tsx` passes.
- [x] 5.7 Run the full gate from the repo root; verify green.

## Workflow follow-up

- Archive the change (`/openspec-archive-change`) once the project's review requirements are satisfied — the archive merges the spec delta into `openspec/specs/account-tracking/` (the "Movement derivation for a target" requirement is modified so a `partial` list yields NO member diff — count deltas + a partial-capture note + the captured-vs-total counts; the "Partial-list snapshot" requirement's "Partial list is not movement-scannable" scenario is reworded accordingly).
- Run `doc-sync` after archive — the change touches the `account-tracking` capability; the AGENTS.md module-status row and docs/README.md may need a note.