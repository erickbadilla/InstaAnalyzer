# ADR 0016: Compute follower movement on demand from the two most recent snapshots

- **Status:** accepted (2026-11-23) — implemented per spec §11.5; its import-then-collect
  workflow statement is superseded in part by [ADR 0017](0017-browser-collection-sole-data-path.md),
  2026-12-01; the compare screen's merged semantics are superseded by the 2026-12-07 amendment
  below (the compare screen now diffs per kind).
- **Date:** 2026-11-23

## Context

The product vision (spec §2) requires the app to "identify followers gained or lost
between snapshots." Today that is delivered only by the manual snapshot-compare screen
(spec §11 / the Snapshots screen): the user picks two snapshots and the app reports a
**merged** gained/lost over followers ∪ following (`CompareSnapshotsUseCase` unions both
lists into one map before diffing). Two gaps:

1. **It is not automatic.** The user asked for movement with "no user action" — the diff
   should update on its own after each collect.
2. **The merged set hides the movement that matters.** A person who *unfollowed* the account
   but whom the account *still follows* is present in both snapshots' merged set, so the
   existing compare reads them as "unchanged" — precisely the one-way-follow movement a
   cleanup tool exists to surface.

The data for both a movement diff and a growth trend already exists: every collect
writes an immutable `relationship_snapshots` row (with `follower_count` /
`following_count` / `captured_at`) and its `relationship_entries` (spec §17.1). The
question this ADR settles is **where and when the diff is computed, and whether it is
stored**.

## Decision

The movement view (spec §11.5) is **derived on demand, never persisted**:

1. **The pair is the account's two most recent snapshots**, ordered by `captured_at`
   (ties broken by insertion `rowid`, the same rule `SnapshotRepository.listByAccount`
   uses). No user picks the pair; after any collect the "two most recent" shifts,
   so the view is always the newest diff.
2. **The diff is computed per kind** (follower and following separately) at view time, in
   memory, from the two snapshots' entries. This is the correctness fix for the
   merged-set gap: a lost *follower* is reported even when the account still follows the
   person. `close_friend` entries are excluded, as from the relationship analysis
   (spec §11.2).
3. **No new table, column, enum, or state machine.** The movement is a pure function of two
   existing immutable snapshots, exactly like the relationship views (followers / fans /
   mutual, spec §11.2) which are computed, not stored. The growth trend (spec §11.5.3) is
   likewise a read of the existing `relationship_snapshots` rows.
4. **The worklist bridge is preparation only.** The movement sets feed the existing
   `PrepareOperationUseCase` (filtered to the actionable subset, spec §11.5.4); execution
   is the existing supervised visible run (ADR 0013). No new execution path, no new
   security surface.

## Alternatives considered

1. **Persist a `snapshot_diffs` table** (compute the diff at collect time and store
   it). Rejected: snapshots are immutable and the diff is a pure function of two of them,
   so storing it duplicates derivable data. Worse, the "two most recent" pair shifts the
   moment a newer snapshot lands, so a stored diff would describe the *previous* pair and
   go stale on every refresh — the exact opposite of the auto-updating behavior the user
   asked for.
2. **Cache the last-computed diff** (in memory or a settings row). Rejected: the diff is
   cheap (two set operations over the snapshots' entries; a 10k list is the worst realistic
   case) and the "always the two most recent" rule invalidates any cached value the instant
   a new snapshot exists. Caching buys nothing and risks serving a stale pair.
3. **Require the user to pick two snapshots** (the existing compare screen). Rejected *as
   the default movement view* — the user asked for "no user action." The manual compare screen
   remains available for arbitrary pairs; the movement view is the automatic, per-kind
   default.

## Consequences

- **No schema change, no architecture-README change, no new dependency on the browser
  boundary.** The feature is a read-side derivation plus a prep-only bridge over the
  existing operation manager; it touches no security invariant (ADR 0009 / 0010 / 0013) and
  adds no attack surface.
- **The diff recomputes on each view.** Bounded by the two snapshots' entry counts;
  trivial at realistic sizes. If a future account's lists grow large enough to make
  per-view computation a cost, the remedy is a *cache keyed on the pair* (not a stored
  table), revisited then — not now.
- **The per-kind diff is new behavior** distinct from the merged compare; the compare
  screen (spec §11) is unchanged and keeps its merged semantics for the "what changed at
  all" question. The two are complementary: compare = any change; the movement view =
  the direction-specific change that drives cleanup.
  *(Superseded in part by the 2026-12-07 amendment below: the compare screen now diffs per
  kind, so a following-side change can never read as follower movement.)*
- **Supersession:** none. This ADR adds a read-side derivation and a prep-only bridge; it
  supersedes no existing decision. The browser-boundary chain (0008 → 0013 → 0014 → 0015)
  is untouched — the bridge's execution is ADR 0013's, unchanged.

## Amendment (2026-11-28): cross-source identity reconciliation

**Problem.** The diff keys on `profileId`, and a person's id depends on the source that
ingested them: an official export carries a stable `ig:<platformKey>` id, while a browser
collect (which exposes no platform key) carries a `un:<username>` fallback id. The
documented "fast refresh" workflow was *import then collect*; since ADR 0017 (2026-12-01) it
is collect-only, so mixed-source pairs now arise only where an account's history includes
legacy export-era snapshots — the reconciliation remains for exactly those. Keyed on the raw
id, every person present in both
snapshots then reads as **both gained and lost** (the `un:` copy "gained", the `ig:` copy
"lost"), corrupting the headline, the four-way breakdown, and the gained/lost lists. The
manual compare screen (`CompareSnapshotsUseCase`) shares the same `profileId`-keyed diff and
the same latent bug for mixed-source pairs.

**Decision.** Reconcile identity **at read time, in the domain**: a new pure function
`canonicalizeEntryIds` (`packages/domain/src/snapshot.ts`) resolves each `un:<username>` id
to the stable `ig:<pk>` id of the same username, using only the *combined* entries of the
pair being diffed. `ig:` ids are never rewritten, and a username with no stable counterpart
(no platform key ever seen) keeps its `un:` id — the accepted rename-duplication fallback.
Both movement use cases (`GetFollowerMovementUseCase`, `ListMovementRowsUseCase`) and the compare
apply it to the pair's combined entries before diffing, so the diff keys on one canonical
identity per person.

**Why read-time, not write-time.** In-spirit with the core decision above: the movement stays
a pure function of the two snapshots, with no schema change, no write-path change, no new
repository method, and no mutation of stored data. The reconciliation happens only in memory
at diff time, so snapshots keep their historical ids (consistent with immutability). It
resolves against the *combined* entries of the pair, so it works in either source order —
which for legacy export-era snapshots means an export row paired with a browser collect:
a `un:` id in either snapshot resolves against a stable `ig:` id in the other. One domain helper fixes the complete set of two-snapshot
diffs (movement *and* compare).

**Safety.** Only `un:` ids are remapped, so two *distinct* stable ids that share a username
(username reuse after a deletion) are never conflated. A rename that coincides with a source
switch (historically, a person ingested by an export and then by a collect) has no stable
counterpart to resolve against and degrades to the accepted `un:` fallback (a spurious lost +
gained) — the
documented domain behavior, not a regression.

## Amendment (2026-12-01): renamed from "churn" to "movement"

The feature was renamed across the product. "Churn" is SaaS attrition jargon whose core
meaning is *loss*, while the view reports gains **and** losses in both relationship
directions; "movement" is the plain, bidirectional name. All references in this ADR, the
spec (§11.5), and the code now use "movement"; the decision itself is unchanged.

## Amendment (2026-12-07): the compare screen diffs per kind

**Problem.** The original decision left the manual compare screen on **merged** semantics
("compare = any change", above). In practice an unlabeled merged gained/lost conflates the
two directions: a person who left the *following* list — whether genuinely unfollowed or
simply missing from a capture — was reported as a bare "Lost", which reads as *losing a
follower* even when they were never a follower. The reported case was exactly this: a
following-only account absent from the newer snapshot came back as `lost` with no direction,
and the screen gave no way to tell it was not follower movement. This is the same class of
defect as gap #2 above (the merged set hides the movement that matters), surfacing on the
compare screen rather than the movement view.

**Decision.** `CompareSnapshotsUseCase` now diffs **per kind** — followers and following are
diffed and reported separately (`followers` / `following`, each with `gained` / `lost` /
`unchangedCount`), matching the movement view's per-kind semantics (decision 2 above). The
Snapshots screen renders the two directions as labelled sections (New/Lost followers;
New follows/Unfollows), so a following-side change can never be misread as follower
movement. `close_friend` / `blocked` entries stay excluded, as before. This supersedes the
original consequence that "the compare screen … keeps its merged semantics"; the compare
screen and the movement view are now both per-kind — the movement view remains the
automatic two-most-recent default, the compare screen remains the arbitrary-pair view.

**Why not keep merged.** The "compare = any change" framing assumed an unlabeled list could
serve "what changed at all" without misleading. It cannot: direction is the whole point of a
follower-cleanup tool, and a bare "Lost" is ambiguous between "lost a follower" and
"unfollowed someone". Per-kind costs nothing extra (the same two set operations over the
pair's entries) and removes the ambiguity. The API response shape changes with it
(`compareSnapshotsResultSchema` now nests a per-kind diff per direction).
