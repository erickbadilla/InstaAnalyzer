# ADR 0011: Persistent operation management

- **Status:** accepted
- **Date:** 2026-11-14

## Context

Relationship management is inherently _multi-step and interruptible_: a user prepares a batch of 300
unfollows, may not finish it in one sitting, closes the app, resumes it later, and some items
succeed while others fail or are skipped. The spec requires that operations be durable, resumable,
and auditable — and that the two fundamentally different actions, _unfollow_ and _remove-follower_,
stay distinct.

## Decision

- An **operation** is a first-class, persisted entity (ADR 0005) that groups many **operation
  items** (one per target profile). Both are rows in SQLite, so a half-finished batch survives
  restarts and is fully inspectable.
- Operations carry an explicit **type** (`UNFOLLOW_ACCOUNT`, `REMOVE_FOLLOWER`, `HIDE_STORY_FROM_*`,
  `SHOW_STORY_TO_*`, `PREPARE_POST_AUDIENCE`). Unfollow and remove-follower are separate types end
  to end — in the domain, the database `CHECK` constraint, the API, and the UI — because Instagram
  treats them as different actions with different consequences.
  _(Amended 2026-12-06: `PREPARE_POST_AUDIENCE` removed — [ADR 0022](0022-remove-post-audience-feature.md);
  the remaining seven types are all supervised.)_
- A strict **state machine** (`@instaanalyzer/domain` `transitionOperation`) is the single authority over
  lifecycle:
  `draft → ready → awaiting_confirmation → awaiting_user_action / running → completed | partially_completed | failed | cancelled | unsupported`.
  Illegal transitions throw; the API maps that to `409 OPERATION_CONFLICT`.
- **The aggregate status is derived, never assumed.** The operation's status is computed from its
  items' statuses after every report; the app never flips an operation to "completed" on faith.
- **Verification is separate from status.** Each item tracks a verification level (`unverified` /
  `user_confirmed` / `externally_verified`), distinct from whether it "succeeded" (ADR 0010). The
  operation rolls up the _weakest_ trustworthy level across its items.
- **Preparation and execution are decoupled.** `PrepareOperationUseCase` only plans (it validates
  the selection against the latest snapshot and records the intended items);
  `ConfirmOperationUseCase` is the explicit user decision; `ReportItemResultsUseCase` records what
  actually happened. An executor-backed operation (if an authorized API appears) goes
  `confirmed → running`; a user-guided one goes `confirmed → awaiting_user_action`. Neither path can
  skip confirmation.

## Alternatives considered

1. **Fire-and-forget: execute the batch in one request.** Rejected: a 300-item batch cannot complete
   atomically against a human-in-the-loop action, and a crash mid-batch would lose all progress and
   any partial results.
2. **A generic job/queue system (BullMQ, etc.).** Rejected: it is a server dependency the
   local-first design excludes, and it is the wrong shape for "the user does the acting."
   Persistence of _intent and outcome_ is all that's needed, which plain SQLite rows give.
3. **One record per action, no parent batch.** Rejected: it loses the batch semantics the spec asks
   for (select many, confirm once, see the batch's overall progress and history) and forces the UI
   to re-derive grouping.

## Consequences

- Every operation — finished, partial, failed, or cancelled — is a durable, queryable history entry,
  satisfying the "operation history persists" acceptance criterion.
- The state machine is tested as a domain unit independent of storage and HTTP, and the same rules
  apply whether an operation is user-guided or later executor-backed.
- Resuming is trivial: an `awaiting_user_action` operation is simply re-presented with its
  unprocessed items when the user returns.
- The added schema (two tables + derived rollups) is a deliberate cost for resumability and
  auditability; it is the backbone of the management half of the product.
