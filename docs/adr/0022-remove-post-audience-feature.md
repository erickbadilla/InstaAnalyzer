# ADR 0022: Remove the post-audience feature

- **Status:** accepted
- **Date:** 2026-12-06

## Context

Post audience was the last feature that could never execute. A `PREPARE_POST_AUDIENCE`
operation could be prepared locally, but executing it always returned the typed
`UNSUPPORTED_INSTAGRAM_CAPABILITY` (501): Instagram has no per-person audience control
for existing posts/Reels — the only per-post control is an audience-level switch
(Public / Private account / Close Friends), a coarser operation the user performs
manually (feasibility matrix §5.4, [STABLE]; spec §14 required the limitation be
clearly disclosed and forbade inventing a universal post-exclusion feature). The cost
of keeping the feature was concrete:

- The 501 path was the **only producer** of `UNSUPPORTED_INSTAGRAM_CAPABILITY`, the
  only `user_guided` capability descriptor, and the only reason `ExecuteOperationUseCase`
  carried a runtime `if (!action) throw` guard.
- Users could create `post_audience` privacy lists that no apply flow could ever use —
  planning-only data with no execution path.

## Decision

- **The feature is removed entirely.** `PREPARE_POST_AUDIENCE` leaves `OperationType`;
  `post_audience` leaves `PrivacyListKind`; both leave the API schemas, the dashboard
  (types, Privacy screen, i18n en/es), and the capability descriptors.
- **The 501 path is removed with it.** `UNSUPPORTED_INSTAGRAM_CAPABILITY` leaves
  `ApplicationErrorCode` and its status mapping; the routes' `501` error-response entry
  goes (nothing else produced 501). The `unsupported` *statuses* stay: they remain
  reachable whenever a capability reports `supported: false` (e.g. the browser-unavailable
  fallback), and `user_guided` remains the fallback's mode.
- **Compile-time exhaustiveness replaces the runtime guard.** `ACTION_BY_TYPE` is now a
  complete `Record<OperationType, BrowserActionKind>`: a new operation type cannot be
  added without an executor, so the compiler is the guard against a type that cannot run.
- **Legacy data is deleted by migration v4** (`remove_post_audience`; user decision
  2026-12-06 — delete, not orphan): `post_audience` lists (members with them) and
  `PREPARE_POST_AUDIENCE` operations (items first) are deleted, then `privacy_lists`
  and `operations` are rebuilt with narrowed CHECK constraints using the migration-2/3
  staging pattern — SQLite cannot narrow a CHECK in place. Migrations are append-only:
  v1–v3 are untouched.

## Alternatives considered

1. **Keep the feature as prepare-and-guide** (the status quo): a planning UI that can
   never execute, an execute path that always 501s, and an error code with exactly one
   producer. Rejected: the feature's honest end state is a disclosure that the platform
   does not support it, and that disclosure already lives in the feasibility matrix and
   spec §14 — a dead UI adds surface without capability.
2. **Remove the code, keep the data**: `post_audience` rows would become orphans that
   violate the narrowed CHECKs at the first future table rebuild, and would confuse
   every reader of the schema. Rejected by the user in favor of migration v4.
3. **Keep the runtime 501 guard** as a defense against future types: with a complete
   `Record`, the guard is unreachable — TypeScript refuses a missing executor at compile
   time. Keeping both would leave dead code that can never fire.

## Consequences

- The operation types are seven, **all supervised**; the capability descriptors report
  `supervised` for all five account-changing actions. No app code path returns 501.
- Migration v4 is destructive by design: installations holding post-audience lists lose
  them (authorized — the data had no execution path).
- Supersedes in part: ADR 0011's type list (`PREPARE_POST_AUDIENCE`), ADR 0013's
  post-audience consent boundary ("remains prepared-and-guided"), and ADR 0015's
  post-audience comparison point. The platform facts those ADRs cite are unchanged —
  only the feature is gone.
- Spec §14's investigation directive is resolved: per-person exclusion from existing
  posts/Reels does not exist on the platform, the limitation is disclosed
  (feasibility §5.4), and the app offers no post-audience flow — prepared or guided.