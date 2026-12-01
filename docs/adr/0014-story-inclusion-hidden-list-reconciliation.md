# ADR 0014: Story inclusion as reconciliation of the "Hide story from" list

- **Status:** accepted (supersedes in part [ADR 0013](0013-supervised-visible-execution.md) —
  its "story privacy is never automated" boundary — and builds on the live wbloks census recorded
  in the feasibility matrix §5.1)
- **Date:** 2026-11-20

## Context

Instagram's only per-person story-privacy control is a **global hidden list** — the "Hide story
from" settings page (feasibility matrix §5.1, live-verified 2026-11-19): it lists **followers
only**, each row click commits immediately, and the hidden list is **global** — it applies to all
future stories. There is no per-person "include" control anywhere in the product.

But a hidden list is a blacklist, not a whitelist: the people who can see your stories are
exactly *all followers minus the hidden list*. So **story inclusion** (making sure a chosen set of
people can see your stories) is expressible as the **complement** of the same list: hide every
follower, then unhide the people in the inclusion list.

Story **exclusion** (the `hideStory` action, ADR 0013) is already supervised on this page, one
row at a time. The user's direction for inclusion was explicit: the inclusion list "enables all
user profiles, and unchecks the profiles in the inclusion list" — i.e. do not invent a second
mechanism; perform the complement on the one verified page.

The complement form has two consequences that shape the design:

1. **The work is the whole list, not the selection.** Hiding every follower means touching every
   row on the page, not just the inclusion-list members. The run's "items" (the people the user
   asked about) are the **whitelist**; the worklist is the rendered list itself.
2. **The result is global and coarse.** Applying an inclusion list changes the story privacy of
   *all* followers. The consent wording must say so plainly (every follower is hidden; the listed
   people are unhidden; the result applies to all future stories; non-followers cannot be
   included), and the capability descriptor carries that wording — one source, as in ADR 0013.

## Decision

A third supervised action, `includeStory`, is added, performed by the existing visible session on
the same "Hide story from" page, as a **whole-list reconciliation pass**:

- **The target is a pure function of membership.** Every row on the page has exactly one correct
  state: whitelist member → visible, every other follower → hidden. The pass scans the rendered
  list and classifies every row against that target.
- **Idempotent by construction, therefore resumable.** A row already at its target is never
  clicked — a click is a change, and a resumed run must not re-flip what an earlier pass
  completed. A pass stopped by a bound (changes / time / scans), a challenge, a cancellation, or a
  lost session resumes with the **complete** whitelist (the application passes every member, not
  the pending slice) and simply reconciles again: settled rows are re-confirmed, never redone.
  Omitting a member from the whitelist on resume would hide that member again — so resuming with a
  slice is a correctness bug, not a performance detail.
- **One trusted click per change, read back after every flip** (ADR 0013, spec §12.5). The live
  page re-sorts the list when a row commits, so a row is re-located at fresh pixels before every
  click, its state is read back after every flip, and a row the re-sort evicted from the lazy
  window is pinned back with the in-list search filter (a read gesture — the same re-anchoring the
  exclusion path uses). A row whose state cannot be read is never clicked: a blind toggle is a
  guess.
- **A fast pace, still variable.** The pass paces its row changes at 1–3 s randomized: the page
  is a checkbox list that commits on row click, and the user directed the checks may run faster.
  On 2026-11-21 the user directed the per-item profile actions to the same 1–3 s range (ADR 0013
  amendment), so the pass now shares their pace; what it never shares is a fixed cadence — the
  randomization is the safety property (spec §16.3) — and every other stop rule is unchanged.
- **Honest member results.** Only the whitelist members — the run's items — receive results:
  `already_done` (read back at its target), `succeeded` (a flip confirmed by read-back),
  `failed` (an attempt was made but the state never settled, or the row renders but its state can
  never be read — the layout may have changed), or `not_found` (the list was exhausted and the
  person never appeared — they may not be a follower; verify manually). The followers who get
  hidden are not items; their changes are verified by the same read-backs, and the run's
  total/finished counts are the members'.
- **Bounded, then resumable.** The per-run work bound is a **change** count (500 toggles by
  default) plus pass-time and scan guards; the per-run **data** bound is the whitelist size
  (5000 by default). A bound-stopped pass reports `done` with a resume hint; the operation pauses
  and the user resumes — the same lifecycle as ADR 0013 runs.
- **The stop rules are unchanged.** A challenge stops the pass (the user resolves it in the window
  and resumes; nothing is retried), a login redirect stops it, a closed window errors it, and a
  user cancel stops it after the current change. No stealth, no unattended execution, ever.
- **The UI** maps `story_inclusion` lists to the `SHOW_STORY_TO_*` operation types. The Apply flow
  is the exclusion flow with inclusion-specific consent wording (generated from the capability
  descriptor): what it does, that it hides every follower, that the result applies to all future
  stories, that non-followers cannot be included this way, that the user starts and can stop it,
  and that large follower lists finish in resumable passes.

## Alternatives considered

1. **The per-story audience modal** (the story composer's audience picker). Rejected: it is
   per-story, not global; it is the unverified flow (feasibility matrix §5.1); and it cannot
   express "these people always see my stories" without repeating the work for every story.
2. **Close Friends as the inclusion mechanism.** Rejected: it is a coarser, different operation
   (an audience level, not per-person inclusion). It would hide stories from every follower who
   is not a Close Friend — including people the user never chose to exclude — and it bypasses the
   global hidden list the exclusion feature depends on.
3. **Unhide-only application** (uncheck the listed people, leave everyone else as-is). Rejected:
   it cannot make its promise. "Make sure these people see my stories" depends on the rest of the
   list's state; if the hidden list is dirty, unchecking members defines nothing about who else
   sees the stories. The complement is the only semantics that make inclusion well-defined — and
   it is exactly what the user directed.
4. **A per-item loop over the whitelist** (search each member, uncheck it — the exclusion shape).
   Rejected: same hole as (3), plus it would not perform the "enable all user profiles" half of
   the direction. The work of inclusion *is* the whole list.

## Consequences

- **The run's side effects are broader than its items, and the disclosure is explicit.** Applying
  an inclusion list hides every follower. The consent wording and the capability descriptor say
  so before the user starts, each of those changes is verified by per-row read-backs, and no
  result is ever assumed (spec §12.5).
- The reconciliation is a scan / flip / scroll **pass over the rendered list**, not a per-item
  sequence: the wbloks page re-sorts on commit and lazy-loads on scroll, so the pass re-reads
  everything from the page after every change and scrolls until the list stops growing. The agent
  implements it as a separate job (`runIncludeStoryPass`) that shares the page's probes —
  navigation, hydration waits, row/commit/search heuristics, challenge detection — with the
  exclusion path.
- **ADR 0013's "story privacy is never automated" boundary is superseded for both story
  actions**: exclusion (`hideStory`) and inclusion (`includeStory`) are supervised. **Post
  audience remains prepared-and-guided** — no reliable per-person control exists for existing
  posts/Reels (feasibility matrix §5.4), so it stays a 501 on execute, as ADR 0013 provided.
- A resumed inclusion run re-reconciles the whole list up to the change bound; the bound keeps
  each pass finite, and the resume hint plus per-member results keep the user's mental model
  honest about what is and is not yet confirmed.
