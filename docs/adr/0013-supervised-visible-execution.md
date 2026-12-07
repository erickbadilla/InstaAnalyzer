# ADR 0013: Supervised visible execution of account actions

- **Status:** accepted (supersedes in part [ADR 0010](0010-instagram-platform-restrictions.md) and
  the feature-boundary section of [ADR 0008](0008-browser-playwright-node-agent.md))
- **Date:** 2026-11-17

## Context

ADR 0010 chose a pure human-in-the-loop model for account-changing actions: the application
prepares, plans, and verifies, but **the user performs each real Instagram action themselves** —
"the app never clicks on the user's behalf." That model is honest, and it remains the default.

The user who this tool serves has since pointed out the gap it leaves: the browser automation was
asked for _to speed things up_ — both to **get data** (now done: the visible session reads the
followers/following lists in minutes instead of waiting for the multi-hour official export) and to
**perform the actions**. A tool that can navigate the user's own logged-in window to read a page but
may never press the button the user has already deliberately prepared is slow in exactly the way the
user objected to, and the pure model made every unfollow a manual two-screen dance.

Re-reading the spec with that need in front of it, the relevant constraints are narrower than ADR
0010's blanket formulation:

- **§12.2** forbids "unauthorized automated bulk unfollowing through **hidden** Playwright
  interactions or private Instagram endpoints." The prohibited properties are _hidden_ and
  _unauthorized_ — not the mere use of Playwright, which the spec elsewhere mandates (ADR 0008) and
  which it allows to act inside the user's own session for data collection.
- **§16.3** mandates: "**Use explicit user consent and visible interactions wherever applicable.**"
  An account-changing action performed in the user's own visible window, started by an explicit
  per-run user action, is precisely an explicit-consent, visible interaction.
- **§16.3** also forbids "**running unattended** account-changing automation without an approved
  integration." A supervised run is not unattended: it exists only inside a window the user opened
  and can watch, and the user can stop it at any moment — closing the window stops the run, and the
  application never starts one on its own initiative.
- **§12.5** forbids assuming a click worked: every action must be read back and reported honestly.

So the spec's own wording distinguishes the model ADR 0010 rejected (hidden, unattended, unconsented
automation) from a model it _requires_ where applicable (consented, visible, user-controlled). The
decision below is that distinction, implemented with every safety property of the forbidden model
inverted.

## Decision

The application gains a **supervised execution mode** for the two account-changing actions the
standard web UI can perform reliably — **unfollow** and **remove follower** — executed by the
existing visible Playwright session (ADR 0008) on the user's own logged-in account:

- **Explicit per-run consent.** `POST /api/operations/:id/execute` (the dashboard's "Execute in
  browser" button, shown only after the user has confirmed the operation) is the only way a run
  starts. Preparation and confirmation never click anything: confirmation of a _supervised_
  operation moves it to `awaiting_user_action`, and only the execute step starts the run.
  (User-guided operations keep their established flow — confirmation moves them to `running`,
  because the user is the executor and the confirmation is the consent that work starts.)
- **The user's own visible session acts.** The agent navigates the logged-in window to each profile
  (or, for removals, to the user's own profile and opens the followers modal by clicking the count,
  where the standard UI keeps the remove affordance), clicks the standard visible UI affordance,
  and **reads the state back after each action** (spec §12.5). Since the 2026-11-20 amendment
  (below), the profile navigation itself prefers the standard **global search box** — a visible
  interaction a person uses — and falls back to the direct profile URL; in either case the landed
  page's handle is read back before the account-changing gesture. A read-back that still shows the old state is
  reported `failed` with a "verify it in the open window" message; the user can confirm it
  themselves (the `user_confirmed` tier). Nothing is ever assumed.
- **Human pace, bounded scope.** Randomized 1–3 s per item (the 2026-11-21 amendment, below;
  3–8 s before it); one run per account at a time; a hard **500-item cap per run**, with the
  remainder resumable. The pace is a _safety_ property, and the cap is a _workflow_ bound —
  neither is presented anywhere as a "safe rate" for the platform (spec
  §16.3: do not invent supposedly safe thresholds).
- **Hard stop on any challenge.** The ADR 0008 challenge/checkpoint/suspension heuristic stops the
  run in place: verified work is kept, the operation **pauses**, and the user is told to resolve the
  challenge in the window and resume. No stealth, no CAPTCHA solving, no retry of a restricted
  request, no retry of any account-changing failure, no disguise, no proxies (spec §16.3).
- **Stoppable at any time.** "Stop run" cancels the agent run after the current item; the operation
  settles from what was actually verified (`cancelled`, with per-item states).
- **Resilient.** The run lives in the agent process and outlives the dashboard client; the UI polls;
  if the agent process dies, a stuck `running` operation un-sticks to `paused` rather than hanging.
- **Honest capability reporting.** `GET /api/browser/capabilities` reports `supervised` for
  unfollow, remove-follower, story hiding, and story inclusion (inclusion per
  [ADR 0014](0014-story-inclusion-hidden-list-reconciliation.md)) and `user_guided`/`unsupported`
  for post audience (the post-audience descriptor was later removed entirely —
  [ADR 0022](0022-remove-post-audience-feature.md)); the UI and CLI generate their consent wording from these descriptors, so the
  safety text has one source. Without Chromium the descriptors say `user_guided`, and the
  old guided flow is exactly what the user gets.
- **The reserved seam is now implemented.** `SupervisedBrowserManagement` implements
  `RelationshipManagementPort` (ADR 0010) with the supervised descriptors and a single-item
  execution path; the batched run is driven by the session's action-run API inside
  `ExecuteOperationUseCase` (the same single-item path, generalized). When Instagram ever offers an
  official capability, a new adapter flips the mode without touching use cases — the
  `authorized_api` branch of the mode-aware confirmation already anticipates it.
- **Story privacy boundary (superseded).** At this decision's date, story privacy was
  prepared-and-guided only. The boundary has since moved twice: story **exclusion** became
  supervised on the "Hide story from" page (ADR 0013's own later extension, live-verified page
  semantics in the feasibility matrix §5.1), and story **inclusion** became supervised as the
  reconciliation of that same list per
  [ADR 0014](0014-story-inclusion-hidden-list-reconciliation.md). **Post audience remains
  prepared-and-guided**: the descriptors say so, and the execute route still answers typed
  `UNSUPPORTED_INSTAGRAM_CAPABILITY` (501) for it (spec §15.3).
- **Post-audience boundary (superseded, 2026-12-06).** Post audience was the last
  prepared-and-guided feature and the sole producer of the 501; it was removed entirely
  ([ADR 0022](0022-remove-post-audience-feature.md)) — the platform fact (no per-person
  control for existing posts/Reels) stands, the feature does not. Every operation type
  is now supervised.

## Alternatives considered

1. **Keep ADR 0010 as-is (pure user-guided).** Rejected on the user's explicit direction: it
   abandons the "perform automated user actions" half of what the automation was for, and makes
   batch management impractically slow.
2. **Unattended batch automation** (headless, scheduled, no per-run consent). Rejected — this is the
   exact behavior §12.2/§16.3 prohibit, and it is the profile that gets accounts suspended: the
   worst outcome a _privacy_ tool could produce for the user.
3. **Wait for an official Instagram API.** None exists for these actions; the user's need is
   present. The port seam keeps this option live for the future.
4. **Supervised visible execution (chosen).** Every defining property of the forbidden model is
   inverted: hidden → visible; unconsented → explicit per-run consent; unattended → stoppable by the
   user at any instant; burst → human pace; retry-through-challenge → hard stop; assumed success →
   per-item read-back.

## Consequences

- **Residual platform risk is real, and is disclosed, not fixed.** A supervised run is real clicking
  in a real session; Instagram may still restrict the account, particularly for large lists. The
  design reduces exposure (visible, paced, batched, stopped by the first challenge) but cannot
  eliminate it, and no claim of safe volumes is made anywhere. The consent wording tells the user
  exactly this.
- ADR 0010's "the app never clicks on the user's behalf" now reads: the app never performs
  **unattended or hidden** clicks. The user-guided flow remains the default for everything the
  browser cannot reliably do — which, after [ADR 0014](0014-story-inclusion-hidden-list-reconciliation.md),
  is post audience. _(Amended 2026-12-06: post audience was removed —
  [ADR 0022](0022-remove-post-audience-feature.md); no operation type is user-guided anymore —
  the browser-unavailable fallback guides every action instead.)_
- **Verification stays two-tier and honest.** A verified read-back is `externally_verified` (it is
  the UI's own state after the click — the copy says "in the window," not "confirmed by Instagram");
  a self-confirmation after a failed read-back is `user_confirmed`. The aggregate operation status
  is derived from items, never assumed (ADR 0011).
- A new, benign failure surface appears: runs pause (challenge), stop (user), or error (window
  closed, login lost). The state machine already had `paused` and the derivation rules; no new
  statuses were needed, and every such stop is reported with an actionable message.
- Lists over 500 take multiple supervised runs; the resume flow (paused/failed → "Resume run") is
  designed for that.
- ADR 0008's security rationale (visible by default, dedicated 0700 profile, no credential handling,
  no stealth, no remote debugging, redacted messages) **carries over unchanged** and still holds for
  action runs; only its "feature boundary" paragraph is superseded in part.

## Amendment (2026-11-20): search-based profile navigation

The original decision navigated to each profile by a full document load
(`page.goto` to the profile URL). A live census of the modern web UI (2026-11-20; feasibility
matrix §5.5) showed the account's own **global search box** is the standard, visible way a person
reaches a profile: the feed/profile pages expose a search icon that reveals a top-bar input which
**persists across client-side navigations**, and clicking a search result routes **client-side**
(~22 ms, no document reload). The per-item reload was the dominant cost of an unfollow run, so the
unfollow item flow was amended:

- **Search is preferred, the direct URL is the fallback.** For each unfollow item the agent types
  the username into the global search, waits (bounded) for the **exact-username** result row, and
  clicks it. If the search box is absent, or no exact row appears (a no-match query renders
  *suggestions*, never an empty list — never acted on), the item proceeds to the original direct
  `page.goto` of the profile URL. The fallback is the user's chosen policy and keeps the
  capability's behavior total: every item is still processed, only the *faster* route is new.
- **The landed page is identity-verified before the first account-changing gesture.** After either
  navigation path, the page's URL handle (first path segment) must read back as the item's
  username; a mismatch fails the item with a "check the open window" message instead of clicking
  the follow toggle. This closes the census-observed hazard (a row-climb latching onto the
  sidebar's own profile link) and the lookalike-ranking hazard (the wrong person's profile).
- **Nothing else in this ADR moves.** Consent, visibility, stoppability, challenge hard-stop,
  pacing (still the same randomized per-item pace — 3–8 s then; 1–3 s since the 2026-11-21
  amendment below — this one removes the *reload* cost, not the human pace), caps, and the
  read-back discipline are unchanged; only the *how* of getting to the profile changed, and it
  changed toward the standard UI affordance.

## Amendment (2026-11-21): 1–3 s per-item pace

The user directed the per-item pace down to match the story-inclusion pass: the per-item profile
actions (unfollow, remove-follower, hide-story) now run at **1–3 s randomized per item**,
replacing the original 3–8 s.

- **The randomization is the safety property, not the width of the range.** Spec §16.3's concern
  is that a *constant* interval is what a script looks like; the range is a conservative bound,
  and it is narrowed here per the user's explicit direction on their own account, with the
  per-item random draw preserved (never a fixed tick). No "safe rate" is claimed anywhere for
  the narrower range either.
- **The include pass is unaffected in behavior.** It was already 1–3 s (the user's earlier
  direction); it keeps its own pace arguments and still refuses the per-item delay override, so a
  generic override cannot re-tune it (agent `includeStoryDelay*`).
- **Nothing else in this ADR moves.** Consent, visibility, stoppability, challenge hard-stop, the
  search-navigation amendment above, the 500-item cap, and the read-back discipline are
  unchanged; only the pace range moved, and it moved at the operator's direction.
