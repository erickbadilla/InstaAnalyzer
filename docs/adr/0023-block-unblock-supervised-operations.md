# ADR 0023: Batch block and unblock as supervised per-item operations

- **Status:** accepted
- **Date:** 2026-12-07

## Context

The blocked-accounts page (`accounts/blocked_accounts/`, feasibility §5.7, live census
2026-12-07) is the platform's per-person block management surface: every blocked account
renders as a row with an **Unblock** control, and the profile ⋯ menu carries the block-state
oracle — "Block" on a not-blocked profile, "Unblock" on a blocked one (both states
census-verified the same day). Instagram provides no bulk block/unblock UI and no bulk API,
so a batch capability can only be a supervised visible-browser execution of the per-person
flow (ADR 0013's boundary). The blocked list exists nowhere in the app today: nothing named
"blocked" existed before this ADR (greenfield).

Three live facts shape the design:

- **Blocking is the most destructive action in the product.** It severs the follow both ways
  and hides all content both ways (feasibility §5.4). The consent wording must disclose that
  blast radius before the run starts, like the inclusion and Close Friends reconciliations do.
- **The blocked list is disjoint from the two relationship directions** (full-modal
  cross-check 2026-12-07: 212 follower + 239 following usernames, zero overlap with the 165
  blocked accounts) — blocking severs the follow both ways. It is platform state the product
  reads, the same class as `close_friend`: never a view, never a movement kind.
- **The confirm dialogs cannot be probed read-only** — opening one is the account-changing
  click itself. Their fingerprints stay NEEDS-VERIFICATION until the first supervised live run
  records them (feasibility §5.7); until then an unrecognized dialog is a failure, never a guess.

## Decision

- **Two new operation types, `BLOCK_ACCOUNT` and `UNBLOCK_ACCOUNT`, both per-item** — like
  unfollow, NOT reconciliation: `isReconciliation` stays false, the 500-item cap and the
  pending/failed resume path apply, and an item already in the target state resolves
  `already_done` on resume instead of flipping again.
- **New `BrowserActionKind`s `"block"` / `"unblock"`** with a new `BrowserBlockState`
  (`"blocked" | "not_blocked" | "unknown"`) added to the read-back union.
- **The blocked list is stored as data**: a `"blocked"` member of `RelationshipEntryKind`,
  collected as the **third channel of the existing full collect** — a third visible tab reading
  the blocked page with the settings-page reader (inner-div scrolling, bold-span usernames) per
  the Close Friends-page precedent. Explicit `lists` runs never include blocked, so a
  blocked-only capture can never become the account's latest snapshot (which would zero out
  movement and views). Failure isolation: a non-challenge blocked-tab failure yields an empty
  blocked list plus a non-sensitive note — the core lists never regress on it; a challenge or
  login wall still hard-stops the job.
- **Block targets** are the collected followers/following lists **plus free-text usernames**:
  `PrepareOperationCommand` gains `usernames?`, honored only for `BLOCK_ACCOUNT` (any other
  type → `operationConflict`). Per username: parse-validate (invalid → the existing
  `INVALID_USERNAME`) → an existing profile row wins (`ORDER BY id LIMIT 1` — the username
  index is not unique) → otherwise create a profile with the domain's `un:`-derived id (the
  same derivation the import parser uses), upserted inside the prepare transaction. The
  snapshot guard is **skipped for both new types**: free-text targets cannot satisfy it, and
  the stored blocked list is a sync cache, not an invariant.
- **Unblock executes on the live blocked page** — the stored list feeds only the prepare
  picker: the page is reused across items (navigate only when not already on it), the row is
  located by exact username, its Unblock control gets a trusted click, the confirm dialog is
  accepted, and row absence is polled as the read-back. Row absent → the profile ⋯ menu
  oracle: "Block" present → `already_done` (not blocked), "Unblock" present → `not_found`
  (blocked but not renderable on the page). **Block executes on the profile**: the ⋯ menu is
  read before the click ("Block" → proceed, "Unblock" → `already_done`), Block gets the trusted
  click, the confirm dialog is accepted, and a bounded menu read-back for "Unblock" is the
  verification.
- **The ⋯ menu is opened with an element-handle click.** A trusted mouse click at a
  previously measured center did not open it on the live layout (census 2026-12-07: layout
  shift between measure and click); an actionability-checked handle click opened it reliably.
  The menu is a plain div with **no `role="menu"`** — the profile's links widget IS
  `role=menu` and must never be confused with it — and its items are `div[role='button']`.
- **Migration v5** (`block_unblock_schema`): rebuild `relationship_entries` (kind CHECK +=
  `blocked`) then `operations` / `operation_items` (type CHECK += both new types), using the
  migration-2/3 staging pattern (SQLite cannot widen a CHECK in place). `privacy_lists` is
  untouched — blocked is not a user-defined list kind.
- **Two runtime leak fixes land with the kind.** `buildAnalysis` and `CompareSnapshotsUseCase`
  skip only `close_friend` today; a `blocked` entry would silently fold into following /
  movement. Both become positive follower/following filters.

## Alternatives considered

1. **Unblock as a whole-list reconciliation** (the ADR 0014/0015 pattern: reconcile the
   platform's blocked list to exactly the stored one). Rejected: the stored blocked list is a
   sync cache, not a curated invariant — reconciling it would unblock every account the user
   blocked after the last snapshot. Per-item unblock against the live page, with the menu
   oracle for honesty, is the only faithful execution of "unblock these".
2. **A separate `blocked_accounts` table.** Rejected: the blocked list is snapshot-shaped
   data — a point-in-time, per-account, immutable-once-stored capture. A fourth
   `RelationshipEntryKind` reuses the snapshot machinery (paging, immutability, per-account
   scoping) and the analysis-exclusion the kind class already carries; a parallel table would
   duplicate all of it and diverge on the first schema change.
3. **Blocked-only snapshots** (the blocked page collected as its own snapshot). Rejected: the
   latest-snapshot lookup would then see a blocked-only capture as "latest" and zero out
   movement and views. The blocked channel must ride the full collect, where both directions
   are always present.
4. **Widen `CONFIRM_DIALOG`'s verb regex globally** (add `unblock` to the shared pattern).
   Rejected in favor of an `extraVerbs` parameter: the shared pattern guards every existing
   action's dialog, and widening it globally could match a dialog belonging to a different
   verb's flow. The parameter keeps the change's blast radius inside the unblock flow.

## Consequences

- The operation types are nine, **all supervised**; the capability descriptors report
  `supervised` for seven account-changing actions.
- Block is the most destructive action the product performs: its consent descriptor discloses
  the both-ways severance and content-hiding before the run starts (security review §12), and
  batch block-rate carries the same challenge risk every supervised run already accepts.
- The app's blocked list is a **cache of the live page, never its replacement**: unblock always
  executes against the live page, and a failed blocked-tab read is reported through the run's
  note, never silently empty.
- The confirm dialogs' fingerprints are recorded into the agent file header and feasibility
  §5.7 by the first supervised live run; until then both are NEEDS-VERIFICATION and the agent
  treats an unrecognized dialog as a failure.
- Extends the supervised-boundary chain: 0008 → 0013 → 0014 → 0015 → 0023.

## Addendum (2026-12-07 — Phase 5 live verification)

The first supervised live run (a real round-trip: block → re-collect → unblock, every step read
back and `externally_verified`) settled the open questions:

- **No confirm dialog was observed in either direction.** The instrumented run (CONFIRM_DIALOG
  returning the matched button text) confirmed zero dialogs: the ⋯ menu's "Block" and the
  blocked-page row's "Unblock" each **commit directly on click**. The extraVerbs/fingerprint-gated
  settle machinery stays as a safety net for layout variants, and the matched affirmative
  button's text is now recorded in the item result message — a dialog that reappears will be
  surfaced in the durable history, never silently clicked.
- **The ⋯ anchor's tag varies by page variant**: `button` on the census profile,
  `div[role='button']` (32×32, accessible text from an inner svg title) on /eminem/ — the
  button-only anchor query timed out on the first supervised attempt. Anchor queries match
  `button, div[role='button']` (agent header, feasibility §5.7).
- Still unobserved: the blocked list's empty state and any render cap above 166 rows.