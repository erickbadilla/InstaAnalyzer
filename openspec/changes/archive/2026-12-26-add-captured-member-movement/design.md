# Design

## Context

See proposal.md — Why. The movement view (`GetTrackedMovementUseCase`) derives a member-level diff only when **both** snapshots' lists are `scanned`; otherwise it marks the kind not-scannable and shows only the count deltas. The captured member rows are already persisted (`tracked_snapshot_entries`) and browsable in the member-list card — but a `partial` list is an *arbitrary subset* of the full list, so diffing two partial captures manufactures false movement (see D3). The movement DTO (`trackedMovementKindSchema`) carries `gained` / `lost` / `scannable`; the movement result also carries the two snapshots (with their per-list statuses and header totals).

Constraints: tracking is **read-only analysis** (no account-changing behavior — no ADR 0013 supervised-execution / read-back concerns). The `partial` status and entry rows are already persisted (no DB migration). The dashboard and API ship together as one local-first executable (no external API consumers), so a DTO change is safe.

## Goals / Non-Goals

**Goals**
- Keep the count deltas as the definitive signal for every kind.
- Show a definitive member diff (New / Lost) only when both lists are fully `scanned`.
- For `partial` lists, withhold the member diff and show an honest partial-capture note + the captured-vs-total counts instead (the captured members stay browsable above).
- Label each kind by its basis so the card is never presented as more than the data supports.

**Non-Goals**
- Not changing the scan/capture logic — `partial` lists stay partial (we do not try to read them completely).
- Not changing the counts-only / walled behavior (no rows → no member diff).
- Not adding per-list read-cap detection to gate the diff (see D3).

## Decisions

### D1 — A `basis` field replaces `scannable`

`TrackedMovementKindResult.scannable: boolean` becomes `basis: "complete" | "captured" | "none"`:

- `"complete"` — both lists `scanned`: the diff is definitive movement (New / Lost).
- `"captured"` — both have rows, at least one `partial`: NO member diff — the card shows the count deltas + a partial-capture note + the captured-vs-total counts (coverage only).
- `"none"` — at least one list has no rows (`not_scannable`): no member diff; the count deltas carry the signal.

Rationale: `scannable` is a boolean that cannot distinguish "definitive" from "partial"; `basis` captures all three states and drives the dashboard's labeling. The `captured` basis still needs `capturedCount` (the newer snapshot's captured row count) so the card can show the coverage. *Alternative considered:* keep `scannable` (redefined as "has rows") and let the dashboard re-derive from the snapshot statuses — rejected because it duplicates the use-case logic in the view.

### D2 — The member diff is computed ONLY when both lists are `scanned`

The per-kind condition stays "both `scanned`" (`basis === "complete"`): the diff reuses the existing `diffSnapshots` + `canonicalizeEntryIds` (profile-id keyed, so a rename is never movement). For `"captured"` and `"none"` the gained/lost lists are empty — the card shows the count deltas + (for `captured`) the partial-capture note + coverage counts instead. The basis is derived from the two list statuses. The early-return for "neither kind has rows" is preserved (count deltas still returned).

### D3 — No member diff for partial lists (revised: the captured-set diff is false movement)

The original plan diffed the two captured member sets for `partial` lists, labeled "Included / Excluded" with a "quick compare" caveat. A real case disproved it: a target scanned twice ~1h apart captured two *arbitrary subsets* of the same 83-follower list (72 and 74 rows, both `partial`); diffing them produced 4 "Excluded" + 6 "Included" accounts that **all still followed** — net delta 0, but the card showed 10 "changes". Two partial captures are not comparable sets, so their diff is pure noise. **Decision: withhold the member diff for `partial` lists entirely.** The captured members stay browsable in the member-list card above; the movement view reports the count deltas (definitive) + an honest partial-capture note + the captured-vs-total counts. *Alternative considered:* keep the diff with a heavy warning — rejected because specific usernames read as definitive no matter what the note says.

### D4 — Labeling: definitive "New / Lost" for scanned lists; a partial-capture note for partial lists

Definitive diffs (both `scanned`) keep "New followers / Lost followers". Partial lists show NO member lists — instead an honest partial-capture note ("This list was only partially captured (N of M), so a reliable member-by-member comparison isn't possible — browse the captured members above.") with the captured-vs-total counts inline. The use case returns the newer snapshot's captured row count per kind (`capturedCount`); the header total is already on the snapshot. The "Included / Excluded" labels and the "quick compare" caveat are removed (no lists to label). i18n keys (en + es) updated accordingly.

## Risks / Trade-offs

- **[Partial lists show no member names]** A user who wants to know *which* accounts are new for a large (capped) target can't get a definitive named list — Instagram's read cap makes a complete capture impossible. → Mitigation: the count delta is definitive; the partial-capture note + captured-vs-total counts set expectations; the captured members stay browsable above. This is honest about a real platform limit, not a gap in the app.
- **[Users may still want a named list]** The withheld diff may feel like a regression vs. the original captured-member plan. → Mitigation: the real case proved the captured-member diff was false movement (all "changed" accounts still followed); withholding it is the honest choice. The definitive New / Lost diff still works for fully-scanned lists.
- **[DTO breaking change]** `scannable` → `basis` changes the movement DTO shape. → Mitigation: the dashboard and API ship together (single local-first executable); no external consumers.

## Migration Plan

No data migration — the `partial` status and entry rows are already persisted. Code-only change: application use case + `TrackedMovementKindResult` type, API `trackedMovementKindSchema` DTO, dashboard movement card + i18n (en/es), and tests. Rollback = revert the commit (DTO and dashboard revert together).