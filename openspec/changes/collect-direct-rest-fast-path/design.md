# Design

## Context

See proposal.md — Why. The tracking module already runs a direct REST fast path
(`collectListDirect`, ADR 0028) against `/api/v1/friendships/{userId}/{label}/`; this change
extends that proven mechanism to own-account collect. The collect job currently reads both lists
through the modal (`collectListModal`). The blocked-accounts channel is out of scope — a
2026-12-29 live probe confirmed no REST endpoint exists for it (recorded in the agent file header
and docs/feasibility §5.7).

Constraints that shape the design (from the project context + specs):
- Browser collect is the sole data path — the fast path is `page.evaluate(fetch)` in the user's
  own visible session (feasibility §5.10 confirms this does not cross the boundary).
- A challenge hard-stops the run; never fall back past a restriction.
- Signed avatar URLs are never persisted (spec `data-collection`).
- This change is read-only — no account-changing behavior, so ADR 0013's supervised-execution +
  read-back invariants do not apply.

## Goals / Non-Goals

**Goals**
- Own-account collect reads followers/followings via the direct REST fast path when the viewer's
  user ID and the header total are available.
- Accept a fast-path capture at the 98% `metTotal` threshold OR a converged run; fall back to the
  modal otherwise.
- Carry avatars on the fast path (download at capture time, never persist the signed URL).

**Non-Goals**
- The blocked-accounts channel (no REST endpoint exists; the DOM read stays).
- Changing the tracking module's behavior (it keeps dropping `profile_pic_url`).
- Changing the modal path's retry/shortfall behavior (it stays as the fallback).

## Decisions

### D1 — Reuse `collectListDirect`, parameterized for avatars
The fast path is reused as-is from the tracking module, with one addition: an `carryAvatars`
option. When set (collect), `FETCH_FRIENDSHIPS_PAGE` also returns each user's `profile_pic_url`
and `collectListDirect` passes it through as `avatarUrl`; when unset (tracking), the URL is
dropped exactly as today (a signed `profile_pic_url` must never ride a tracking row, §13).
**Alternative considered:** a separate collect-only fast-path function — rejected (duplicates the
pagination/re-open/acceptance machinery and risks divergence from the proven tracking path).

### D2 — Capture the viewer's user ID via the existing GraphQL signal
The collect job installs `captureProfilePrivacy(session.page, username)` before the own-profile
navigation (mirroring `runScan`). The profile's user-data GraphQL query fires on hydration and
carries `user.pk` → the IG user ID. The listener survives the username-recovery re-navigation.
Timeout → `userId: null` → the fast path is skipped and the modal runs (same rails as tracking).
**Alternative considered:** extracting the ID from the page's SSR `data-sjs` blob — rejected (the
GraphQL signal is the established, already-implemented mechanism; SSR extraction would be a new,
unverified capture source).

### D3 — Acceptance mirrors tracking: 98% `metTotal` OR converged
A fast-path capture is accepted as a snapshot when `metTotal` is true (captured ≥ 98% of the
header total and ≤ total+2) OR the run converged (`breakReason === "no_convergence"` — a re-open
added nothing; the server surfaced every member it will). Any other `done` end falls back to the
modal. `direct_failed` → modal fallback; `restricted` → hard stop (never fall back past a
restriction). This matches the tracking module's acceptance (amendment 2026-12-28) and the user's
direction ("accept it as snapshot [if] it reached [98%]").
**Alternative considered:** strict "never persist a truncated snapshot" — rejected (the user chose
98% acceptance; it makes lists above the modal's ~1575-row cap collectible for the first time).

### D4 — Self-exclusion in the collect path
The fast path returns every list member including the viewer. Collect drops `job.self` from the
result and compares the captured count against `expectedTotal - 1` (the modal path excludes the
viewer internally; the fast path must do the same to keep the finish-line check honest). Tracking
passes `self: null` (a third-party list is captured as shown) — unchanged.

### D5 — Amend ADR 0028 (not a new ADR)
The fast path is the same mechanism, endpoint, and acceptance as ADR 0028 — only the scope
extends from tracked targets to own-account collect. An amendment keeps the decision history in
one place (the repo's rule: never silently rewrite history — amend or append). The amendment
records: the extension to collect, the avatar-carry option, the self-exclusion, and the 98%/
converged acceptance applied to collect.

## Risks / Trade-offs

- **[Risk] `profile_pic_url` missing for some users on the fast path** → the avatar download is
  per-item (`avatarKey: null` on failure, never thrown); the dashboard shows a placeholder. The
  modal fallback path still reads DOM avatars.
- **[Risk] 98% acceptance stores a slightly-incomplete snapshot** → the snapshot is honest (the
  captured count is stored, not the header total); the user explicitly chose this; a non-converged
  shortfall below 98% still falls back to the modal and errors if still short.
- **[Risk] direct fetches could trip rate-limiting** → the fast path keeps the human-paced delays
  (`COLLECT.delayMinMs`/`delayMaxMs`) between page fetches; a restriction hard-stops the run
  (never auto-retry, never fall back past it).
- **[Trade-off] `collectListDirect` gains an `carryAvatars` option** → a small parameter addition;
  tracking passes `false` (behavior unchanged), collect passes `true`. Acceptable to avoid
  duplicating the machinery.

## Migration Plan

- No data migration — snapshots are immutable; the new acceptance simply stores more of them
  (large lists become collectible).
- Rollback: revert the agent change. The fast path is naturally gated — when `userId` is null
  (signal timeout) the modal path runs, so a revert restores the prior behavior with no state to
  unwind.

## Open Questions

- None that would change the specs, the approach, or the task breakdown. (The blocked list's
  >166-row render cap stays unobserved, but the blocked channel is out of scope.)