# ADR 0015: Close Friends list management as supervised reconciliation of the platform's single Close Friends list

- **Status:** accepted (2026-11-22) — the live census of `accounts/close_friends/` (Phase 11,
  step 1) landed 2026-11-22 and **passes the gate**: the page is drivable with the established
  wbloks discipline, so the execution mode is the supervised whole-list reconciliation (point 3).
  The census's refinements are recorded in the amendment below. Its export read channel (point 4)
  is superseded in part by [ADR 0017](0017-browser-collection-sole-data-path.md), 2026-12-01.
- **Date:** 2026-11-21 (census outcome recorded 2026-11-22)

## Context

The user directed: multiple named **Close Friends lists** per account, editable at any time, each
with a **select-all-followers** and a **remove-all** action in the editor; lists are built from
the account's **current followers**; and **applying** a list makes the account's Close Friends
list exactly the list's people — **everyone else is removed** from it. The work happens on
Instagram's `https://www.instagram.com/accounts/close_friends/` settings page. (The pool this
directive assumed — followers — was superseded by the 2026-11-22 amendment: the census showed
the web page's committable set is the *following* list, so the editor's pool and its select-all
act on the following set; see the amendment's pool decision.)

Platform facts (feasibility matrix row m, §5.6):

- Instagram keeps **one global Close Friends list per account** — a whitelist defining the
  "Close Friends" audience level for content shared to it (stories, posts, Reels). Membership
  does **not** affect content shared to "Followers", and per-content audience selection is a
  manual user act (spec §14) — so this feature manages *list membership only*, and the spec says
  so where it matters.
- The list is capped (5,000 [NEEDS-VERIFICATION]) and is manageable in a standard web settings
  page; the **HTML data export** contains a point-in-time Close Friends people page — an
  authorized read channel for the current platform state (a platform fact that remains true;
  the app no longer consumes the export since ADR 0017 — see point 4).
- The **web page layout is not yet live-verified by this codebase**. The standing rule
  (feasibility §5) forbids writing selectors from memory, so this decision deliberately stops
  short of prescribing page mechanics; it fixes the *shape* and the *gate*.

The includeStory precedent ([ADR 0014](0014-story-inclusion-hidden-list-reconciliation.md)) is
directly on point: for a *whitelist* platform list whose rendered rows can each be classified,
the well-defined apply is a **whole-list reconciliation** — every rendered row has exactly one
correct target state as a pure function of the desired membership. That shape is idempotent
(a settled row is never re-touched, so a resumed run carries the complete list), bounded (a
change cap, not an item cap, touches the platform), and — critically — it *discovers* the
"everyone else" the user wants removed: the reconciliation scan reads the rendered list, and the
removals fall out of it, instead of a second enumeration mechanism the page may not offer.

## Decision

Close Friends management (spec §13.5) is:

1. **A new privacy-list kind, `close_friends`, with multiple lists per account.** The platform's
   single list is the *target*; the local lists are saved definitions of it. Applying one
   replaces the platform's membership with exactly that list's members, and the UI states that
   applying a second list supersedes the first's.
2. **Membership pool: the people the account follows** (amended 2026-11-22 — the original
   wording pinned the pool to followers; the census's gate outcome forced this revision, and
   the user chose the following pool over the mutuals-only alternative). Candidates are the
   latest snapshot's **following** set and the picker's pool is pinned to the Following view;
   the editor badges pool members who do not follow back ("doesn't follow you back") so the
   one-way-follow consequence is in sight before a pick; one-way followers (follow the account,
   are not followed back) are excluded from the pool because the web page cannot render or
   commit them. The API rejects members beyond the **5,000** platform cap (never truncating).
   This keeps the apply total: the page renders and commits exactly the people the account
   follows — the pool is that set, so every pick is committable (the 200-row render cap
   is handled at apply-time by the search fallback, not by excluding picks).
3. **Apply = supervised whole-list reconciliation** on `accounts/close_friends/`
   (new operation type `APPLY_CLOSE_FRIENDS_SELECTION`, ADR 0013's supervised model): every
   rendered row's target is a pure function of membership — *in the list → keep; not in the
   list → remove* — and every member absent from the rendered list is added through the page's
   add flow. One trusted action per change, read back after every change, 150–500 ms randomized
   pace (the 2026-12-19 amendment, below; 1–3 s before it), bounded at 500 changes / 5,000 members
   per run, hard-stop on challenge, stoppable, resumable
   with the **complete** membership (a slice would re-remove a member — ADR 0014's correctness
   rule). An **empty list may be applied** (= remove everyone): the run reconciles against the
   complete (empty) membership and the consent states the consequence (no one is a Close
   Friend; CF-audience content has no audience).
4. **The official export is the authorized read channel for the current platform state** (as
   originally decided; since ADR 0017 the export parser is gone — see the note below). The
   parser gained a `close_friend` entry kind (snapshot-scoped, staleness-labeled) used for two
   things only: seeding a list and the apply preview diff (kept / added / removed, with the
   removals named, quoted in the consent). The **live page is the truth the run reconciles
   against**; the diff is informational and its absence never blocks an apply. Since ADR 0017,
   for browser-only snapshots the seed source and preview diff are an empty, clearly-labeled
   no-op (browser collections carry no Close Friends data); the `close_friend` kind remains in
   the schema for legacy export-era snapshots still in existing databases.
5. **The census is the gate.** Before any agent code or selector for the page: a read-only live
   census records row structure, the remove affordance, the add flow, commit semantics, cap
   display, re-render-on-change, and the hydration race (feasibility §5.6; the agent file header
   in the same session). If the census shows the page cannot be driven safely, the apply degrades
   to **prepare-and-guide** (a typed unsupported result at execute, as with post audience) and
   this ADR is amended with the census outcome; the lists, the export channel, and the editor
   (points 1–2, 4) stand unchanged in that world.

## Alternatives considered

1. **Per-item loop** (search each member and add it; then a second pass to find and remove the
   extras). Rejected: the "remove the extras" half needs the *full* current list first, and the
   reconciliation scan produces it in the same pass with per-change read-backs; the wbloks pages
   re-sort/re-render on every commit, so per-item targets anchored to stale rows lose their rows
   (the hazard ADR 0014's alternative 4 rejected for exactly this reason).
2. **Close Friends as the story-inclusion mechanism.** Rejected, reaffirming ADR 0014's
   alternative 2: it would hide every non-CF follower — including people the user never chose to
   exclude — and bypass the global hidden list the exclusion feature depends on. CF is now managed
   *as itself* (this ADR), which changes nothing about that: story inclusion remains the
   hidden-list complement, and per-content audience selection remains the user's manual act.
3. **A single, unnamed Close Friends state** (no lists). Rejected: the user asked for multiple
   editable lists; the existing `privacy_lists` model supplies them for free, and the multiple-
   definitions/one-platform-list asymmetry is disclosed, not hidden.
4. **Prepare-and-guide only** (the ADR 0010 default). Rejected *as the primary mode* on the same
   grounds as ADR 0013/0014 — the user asked for the action to be performed in their own
   session — but **retained as the fallback** the census gate falls back to (point 5).

## Consequences

- **A fifth supervised action** joins the four (ADR 0013/0014): same consent, visibility,
  stoppability, challenge-stop, pacing, and read-back discipline; the security review gets its
  pass when the code lands. ADR 0013's boundary moves *in the same direction as 0013/0014 did* —
  another supervised action — and nothing previously decided is overturned: CF is an audience
  level, not story privacy, and post audience remains prepared-and-guided. _(Amended
  2026-12-06: post audience — the comparison point here — was removed entirely;
  [ADR 0022](0022-remove-post-audience-feature.md).)_
- **The removal half has a wider blast radius than inclusion's hides.** Removing someone from
  Close Friends changes who can see *existing* content shared to that audience. The consent names
  the count before the run (and the preview diff names the people when the export snapshot is
  available), and every removal is read back — the same "disclose the full blast radius" rule as
  ADR 0014.
- **A third people list** (`close_friend` entries) joins the snapshot model: relationship data
  of the same class as followers/following, so the minimal-collection principle is unchanged
  (messages/media remain ignored). The export parser that produced them was removed 2026-12-01
  (ADR 0017); the kind remains for legacy export-era snapshots.
- **Local lists are capped at 5,000**, and "select all" on a following set larger than 5,000 is
  refused with both numbers named — the platform cap is a workflow bound the user can see, not a
  silent truncation.
- **The agent gains a new page and a hermetic fixture** modeled on the census; the agent file
  header records the census in the same session as the probe (the established discipline). The
  CF pass shares the wbloks page machinery (row read, commit, search re-anchoring, challenge
  detection) but acts on a different page with different semantics — a membership row, not a
  checkbox row — and no selector is assumed to transfer: the census says whether it does.
- **Platform cap at the edge:** if the live list is near 5,000 and the apply adds members, the
  platform may refuse an addition; the read-back detects it, the member is reported `failed`
  (never assumed in), and the run's bound keeps the rest resumable.
- **Supersession:** none. The browser-boundary chain extends (0008 → 0013 → 0014 → 0015, the
  last link now established by the 2026-11-22 census); no existing ADR's decision is replaced.

## Amendment (2026-11-22): census outcome — the gate passes

The read-only census of `accounts/close_friends/` landed (feasibility §5.6; the agent file
header carries the same findings, dated). It passes point 5's gate — the page IS drivable with
the established discipline — and refines point 3:

- **The page is a checklist of the people the account FOLLOWS — not the followers** (the
  long-standing web model: Close Friends is a whitelist over the *following* list). Verified
  two ways, same day: 199 of the 200 rendered rows are in the account's following snapshot
  (the 1 outlier is a follow made after that snapshot — one-way either way), and against the
  account's **live followers modal** (212 rows) the page overlaps by 158: 42 page rows are
  one-way follows, 54 real followers are absent from the page, and ZERO page rows are
  followers the account does not follow. Each row: bold username span (not a link), gray
  display name, avatar, and a `role="button"` "Toggle checkbox" circle — same wbloks family
  as "Hide story from", same affordances, a different state.
- **The 200 is a HARD render cap, verified (2026-11-22):** the account follows 237; the page
  renders 200 and scrolling the panel's container (an inner app-shell div — the window never
  scrolls on settings pages) to the bottom loads nothing (no spinner, no load-more
  affordance, count stable). The reconciliation therefore routes ANY target the rendered 200
  omits — a member to add OR a current CF member to remove in the un-rendered tail — through
  the exact-username search fallback; point 3's re-scan re-anchoring covers the rendered
  region, the search covers the rest.
- **State = the circle's mask token:** `circle-check__filled` (indigo background) = IS a Close
  Friend; `circle__outline` (gray) = is not. (Census account: 1 of 200 checked.)
- **The "add" flow is the panel's search box — and it is a GLOBAL people search, not an
  in-list filter** (unlike the "Hide story from" page's box). Point 3's "members absent from
  the rendered list are added through the page's add flow" therefore reads as: **add = check
  the row** of a member who renders unchecked, or — for a member the rendered list does not
  include (past the 200) — **type the exact username, wait out the debounce + spinner
  (~1–3.5 s), and check the EXACT-match result row** (a query for the followed top row's own
  username settled to 46 rows: exact match first, then lookalikes, none of them followers of
  the account; a no-match query settles to a silent empty list; clearing restores the full
  list ~1.5 s). A search-result row is clicked only on an exact username match, with the row's
  username read back after the click — the results can be arbitrary global accounts. In the
  unfiltered list every row is a followed account, so a row lost to a re-render is re-found by
  RE-SCANNING the list, never via the search box (the story pass's search re-anchoring does
  NOT transfer: that box filters, this one replaces).
- **No Done/Save bar and no "N of 5,000" counter** render. The wbloks immediate-commit pattern
  (row click commits; the pristine page has no commit bar) is expected; a read-only census
  cannot click a row, so point 3's per-click read-back remains the confirmation.
- **Hydration is fast** (~2 s on the census run) but the bounded-poll discipline still
  applies. The follow-up probes (same day) recorded the complete search lifecycle — the
  original census's final spinner state is fully explained.

**Pool decision (2026-11-22, made with the user) — point 2 amended to the following pool:**
the census numbers made the collision concrete — the user's own account has 54 followers the
page cannot render and 42 one-way follows it renders fine — and the user was shown them
(mutuals 187 / following 237 / followers 212, with the mobile-app-vs-web explanation: the app's
picker is follower-based, the web settings page the agent drives follows the older model).
Against the options — followers-only (guaranteed `failed` items; rejected on the evidence),
mutuals-only (the conservative reading of "my close circle"), or the full following set — the
user chose **the people the account follows**: maximum flexibility, with the editor's
"doesn't follow you back" badge making each one-way pick's consequence visible. Point 2 is
rewritten accordingly; points 1, 3, 4, 5 and the consequences stand, with "select all
followers" reading as "select all (of the following pool)".

## Amendment (2026-11-23): implementation complete

All layers landed against the census and the gate is green: the `close_friend`
entry kind and `close_friends` list kind (the v3 schema migration widens the
three CHECK lists; the 5,000 cap stays an application-level bound — create,
replace, and prepare all refuse over-cap lists, never truncating), the
`APPLY_CLOSE_FRIENDS_SELECTION` operation with its consent preview diff, the
agent's `closeFriends` pass (the file header's census section is the
implementation map), the API routes, and the editor (following pool locked,
cap hint, the "doesn't follow you back" badge on one-way follows, the
"current Close Friends (latest snapshot)" seed source, and the picker's
select-all, whose over-cap merge is refused with both numbers). The 5,000 cap is also enforced at the agent's run start
(`closeFriendsMaxWhitelist`), so the bound holds at the platform edge
independently of the application. The security review's Close Friends pass
(`docs/security/review.md` §11) landed in the same session. The census-gate
fallback of point 5 was never needed.

## Amendment (2026-12-19): aggressive reconciliation pace (150–500 ms)

The user directed the whole-list reconciliation passes to run faster: the closeFriends pass (and
the includeStory pass — ADR 0014's amendment) now pace their row changes at **150–500 ms
randomized** (was 1–3 s). The post-flip read-back poll also drops 400 ms → 150 ms (the 8 s
deadline is unchanged).

What does NOT change: the randomization (the safety property — spec §16.3; only the width of the
range changed), the per-flip read-back (no batching — the user declined it), the loop structure,
the stop rules (a challenge hard-stops, no auto-retry), and the per-run bounds (500 changes /
5,000 members). The per-item profile actions keep the 1–3 s pace (ADR 0013). The aggressive pace
raises rate-limit / detection risk; the user accepted this tradeoff (the randomization keeps it
from being a fixed script cadence, and a challenge still hard-stops the run).
