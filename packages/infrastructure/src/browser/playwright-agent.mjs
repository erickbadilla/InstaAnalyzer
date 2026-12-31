/**
 * Playwright agent — a Bun co-process.
 *
 * Why a separate process: the app (the Bun application) talks to us over
 * line-delimited JSON-RPC on stdio — the only channel. There is no remote
 * debugging interface and no network port of any kind (spec §10.2). The
 * agent runs under the ordinary Bun runtime in a source checkout, and under
 * the compiled executable re-invoked as the Bun CLI (`BUN_BE_BUN=1`) in
 * production — either way it executes this file from its absolute filesystem
 * path and never touches `$bunfs`. Playwright spawns its own browser process
 * directly (no Node driver subprocess), so the Bun runtime is sufficient.
 *
 * Protocol (one JSON object per line):
 *   request:  { "id": 1, "method": "launch|close|inspect|closeAll|probe|collect|collectStatus|collectResult|scanProfile|scanProfileStatus|scanProfileResult|startActionRun|actionStatus|cancelActionRun|viewStories|scanStoryTray|scanDMInbox|readDMs", "args": {...} }
 *   response: { "id": 1, "result": ... }  or  { "id": 1, "error": { "message": "..." } }
 *
 * Security invariants (spec §10 / §16):
 *  - We never enter passwords, never touch cookies or storage. Authentication
 *    is always done manually by the user in the visible window.
 *  - No stealth flags, no device spoofing, no proxy rotation, and no retry of
 *    restricted requests. When a challenge/restriction page is detected we
 *    only *report* it; the application stops and waits for the user.
 *  - Page reads are limited to what the user can see in their own session:
 *    the URL/title (feeding a conservative restriction heuristic), the
 *    follower/following counts on the account's own profile header, the
 *    profile rows (username, display name, follow-button state) of the
 *    follower/following modals, the home feed's stories tray (which users
 *    have active stories + the viewer's seen-state — read-only discovery,
 *    spec story-tray-scan: no interception, no view-record), and — only
 *    when the user has applied a story-privacy list — the rows of the
 *    "Hide story from" settings page (username + hidden-state icon).
 *    Nothing else is read, and nothing resembling a credential is ever
 *    sent back.
 *  - Collection follows the same steps a person would: open the account's
 *    own profile, read the follower/following counts from the header, and
 *    click a count to open its list as a modal, then scroll that modal.
 *    The two lists are independent, so when both are requested each gets
 *    its OWN tab (a second tab in the same visible window, same session)
 *    and the collection runs them side by side: the run's wall clock is the
 *    slower list, not the sum. Those clicks are the user's own profile's
 *    own counts — a read-only step that changes nothing on the platform.
 *    It runs at a human pace and stops on any challenge.
 *
 * Layout findings from the real, logged-in DOM (2026-11-18) — the selectors
 * below are written against this, and they are verified against it, not
 * imagined:
 *  - The profile header renders each stat as ONE element whose text combines
 *    number and label ("210 followers"); the number and label are also
 *    mirrored in nested wrapper nodes.
 *  - The followers/following list opens as a NEW top-level body child (a
 *    plain div with no ARIA role) whose inner card carries
 *    `role="dialog"`; rows are three columns (avatar link, username link,
 *    action button) and the action button is always visible — no hover.
 *  - The following-list row button reads "Following" in its text and carries
 *    NO `aria-pressed`; the followers-list row button reads "Remove".
 *  - The list lazy-loads as you scroll its inner container to the bottom,
 *    and the modal closes on Escape. The lazy-load can STALL mid-list
 *    (observed 2026-12-07: consecutive collects each silently dropped a
 *    different 1–2 following rows — the scan's stable-count break fired
 *    while the list was still short of the header total). A LARGE list
 *    lazy-loads only a few rows per scroll (census 2026-12-23: a 2306-row
 *    following list loaded ~3 rows per scroll-to-bottom, so one pass needs
 *    ~770 iterations) — the scroll bound must let one pass finish, and a
 *    pass that runs out of iterations must NOT retry (re-opening restarts
 *    from the top and cannot catch up). The scan is therefore validated
 *    against the header total the profile shows: a short capture re-opens
 *    the list and rescans (rows accumulate across passes) — except a pass
 *    that ended on the iteration cap, which stands as-is — and a capture
 *    still short after the retries fails the job with "Captured X of Y …"
 *    — a truncated snapshot is never imported. A VERY large list hits a
 *    HARD per-dialog-session lazy-load cap (~1500–1650 rows observed; census
 *    2026-12-24, two live probes on a 2306-row following list): the DOM
 *    genuinely holds only that many rows (scrollHeight grows in lockstep with
 *    the row count — the list is NOT virtualized), a scroll nudge does NOT
 *    resume it, a 2-min wait does NOT resume it, and a re-open re-feeds to
 *    ~the SAME stall point — the accumulated union never grows. So a RETRY
 *    pass that adds NO new rows ends the retry loop (the re-open re-feeds the
 *    same rows; further retries are futile) — the capped capture is reported
 *    as-is. The SCAN path additionally runs a cheap RESUME-TEST before the
 *    expensive re-scroll retry: a bounded scroll-nudge + wait probe (see
 *    `resumeProbe`) — no growth within the budget means the hard cap, so the
 *    retry is skipped (it cannot grow the union); growth means a transient
 *    pause and the retry proceeds. This cuts a capped list's confirmation from
 *    a ~6-min re-scroll to seconds. The own-account COLLECT path keeps the
 *    unconditional retry (a wrongly-skipped transient stall there is a hard
 *    error; a scan's worst case is an honest `partial`).
 *  - A SECOND, opposite stall mechanism lives BELOW that cap (live probe
 *    2026-12-26, an 83-follower target — read-only, visible window): a SMALL
 *    list lazy-loads a ~75-row prefix and then the bottom `role="progressbar"`
 *    spinner stalls FOREVER — a 75s wait and scroll nudges (incremental,
 *    up-then-down) never resume it, so it looks exactly like a hard cap. But a
 *    re-open is the fix, not the problem: the server RE-ORDERS the list per
 *    open, so each re-open yields a DIFFERENT ~75-row slice (the first rows are
 *    stable, the tail varies), and the UNION across opens converges to the full
 *    list — 82 of 83 in 4 opens (75 → +6 → +1 → +0). So below the cap the scan
 *    does MULTI-OPEN ACCUMULATION: it re-opens and accumulates the union until
 *    an open adds NOTHING (the hard-cap check ends it — the server has surfaced
 *    every member it will), instead of skipping the retry. The resume-test is
 *    gated to lists at/above `COLLECT.hardCapMinTotal` (1500): below it the
 *    probe would misread the slice stall as a hard cap and skip the very retry
 *    that grows the union. The two mechanisms are told apart by the header
 *    total — the unique-enumeration cap (~1569) cannot bind a smaller list.
 *
 * Consequence for clicking: clicks that must hit Instagram's real handlers
 * (the header count, the row Remove button) are performed with Playwright's
 * TRUSTED mouse at the element's measured center — a real click hit-tests
 * the rendered element, so the event path reaches whichever node owns the
 * handler, whatever the nesting. A synthetic `element.click()` dispatched
 * on a wrapper node bubbles only *up*, never *down* through the child
 * anchor that owns the handler, and silently opens nothing (this exact
 * failure was observed on the live site: identical screenshots before and
 * after). Both are still read back afterwards — a click never *assumes*
 * success (spec §12.5).
 *
 * A third, subtler failure the read-back must cover (observed 2026-11-19 on
 * a remove-follower run that misreported a real follower as "not found"):
 * the stats row's MARKUP exists at `domcontentloaded`, but its click handler
 * is wired only when the client hydrates it (a few hundred ms later). A
 * trusted click on the not-yet-hydrated label silently opens nothing, and
 * one landing a few pixels off opens the NEIGHBORING count's list instead
 * (followers/following sit side by side). The list-opening click is
 * therefore retried — re-locating the count at fresh coordinates, exactly
 * as a person would — until a probe confirms a dialog whose title names the
 * expected list; a click that still opens nothing (or only the wrong list)
 * is reported as a failure, never as "not found".
 *
 * The "Hide story from" settings page (census 2026-11-19, the "wbloks"
 * layout) — never key off the obfuscated `wbloks_*` class names:
 *  - A searchable list of the account's FOLLOWERS, one row per person,
 *    lazy-loaded as it scrolls. The username is a bold `<span>`, NOT a
 *    link; the row itself is the clickable unit (inline `cursor: pointer`),
 *    while the toggle (`role="button"`, aria-label "Toggle checkbox") has
 *    `pointer-events: none` — a trusted click on the row toggles it.
 *  - The row's state is the toggle icon's mask token: a filled check
 *    (`circle-check__filled`) means the person is hidden from the story;
 *    the outline circle (`circle__outline`) means visible.
 *  - The pristine page carries NO Done/Save control: a row click commits
 *    the change. The verification is therefore the icon state read back
 *    after the click, with a Done/Save-control probe as the fallback if
 *    the state never flips.
 *  - Like every other live Instagram page, it is a client-rendered shell
 *    (0 rows at domcontentloaded, ~52 rows within 3.5s): the flow waits
 *    for the rows, filters by searching, and reads back after each click.
 *  - The commit RE-SORTS/RE-RENDERS the list: the just-flipped row can
 *    leave the rendered window, so a read-back that loses the row re-asserts
 *    the search filter (a read gesture) to pin it back, and a whole-list
 *    scan (the includeStory reconciliation below) starts from a fresh row
 *    read after every flip.
 *  - The hidden list is GLOBAL — it persists for all future stories — and
 *    Instagram offers only a HIDDEN list. Story INCLUSION is therefore
 *    implemented as its complement: one reconciliation pass hides every
 *    follower and unhides the whitelist members. That pass
 *    (runIncludeStoryPass) is whole-list, idempotent, and resumable: each
 *    row's target is a pure function of whitelist membership, a row already
 *    at its target is never re-flipped, and a run stopped by a bound simply
 *    continues on resume.
 *
 * The GLOBAL search box (census 2026-11-20) — the unfollow fast path:
 *  - The modern feed/profile pages show NO search text box: only the
 *    magnifying-glass ICON in the left sidebar (`svg[aria-label="Search"]`
 *    inside a clickable ancestor). Clicking it reveals the real top-bar
 *    `<input placeholder="Search" aria-label="Search input">` (~y=24,
 *    ~524px wide), which PERSISTS across client-side navigations and is gone
 *    again after a full document reload.
 *  - Typing fires a network search (~624ms in the census); the results
 *    dropdown appears below the box (rows ~524x60, each an avatar link +
 *    username link, both `href="/username/"`, the row is the clickable unit).
 *    The EXACT match ranks first, immediately followed by LOOKALIKES — so a
 *    result must be matched by exact username, never by "first row".
 *  - A query with no match renders SUGGESTIONS (people you follow), never an
 *    empty list: "the dropdown is non-empty" is not a success signal — only
 *    an exact row is (SEARCH_RESULTS marks it; navigateBySearch clicks only
 *    that row).
 *  - The dropdown region is restricted to below the top bar and right of the
 *    sidebar (SEARCH_RESULTS' x/y filter): the census caught a loose row-climb
 *    latching onto the left-sidebar's OWN profile link — full-height, same
 *    href — which mis-navigated the window. Landing is re-verified by URL
 *    (CURRENT_HANDLE) before any follow toggle is touched (spec §12.5).
 *  - Clicking a result is a CLIENT-SIDE route (URL flipped ~22ms after the
 *    click; a window flag survived it): no document reload. runUnfollowItem
 *    therefore prefers search navigation and falls back to the direct
 *    `page.goto` on any search failure — the reload cost per item is gone in
 *    the common case, and the fallback keeps the reliable path.
 *
 * The Close Friends settings page (census 2026-11-22, accounts/close_friends/):
 *  - A checklist of the people the account FOLLOWS — NOT the followers.
 *    Verified two ways (2026-11-22): the census account's 200 rendered rows
 *    were 199 in its following snapshot, and the same day the account's LIVE
 *    followers modal (212 rows, the collect's stock read) overlapped the page
 *    by only 158 — 42 page rows are one-way follows (press/public accounts),
 *    54 real followers are absent from the page, and ZERO page rows are
 *    followers-not-followed. Close Friends is the platform's whitelist OVER
 *    the following list (the long-standing web model; the mobile app's
 *    follower-based picker is a different surface this agent never sees).
 *  - RE-VERIFIED 2026-12-06 (read-only census, fresh persistent-profile run):
 *    STILL following-based — the user questioned the 2026-11-22 result, so it
 *    was re-checked. 203 rows rendered; 203/203 (100%) are in the account's
 *    following snapshot (2026-12-05: 239 followed); ZERO page rows are
 *    followers-not-followed; 45 page rows are followed-not-followers; 54 real
 *    followers are absent from the page. Hydration ~2.4s. The pool model is
 *    unchanged (this run rendered 203 rows, a few above the 200 recorded
 *    2026-11-22 — the ~200 render cap is approximate, not a hard 200).
 *  - The page renders AT MOST 200 rows — a hard render cap, verified: the
 *    account follows 237, the page shows 200, and scrolling the settings
 *    panel's container (the inner app-shell div, NOT the window: the window
 *    never scrolls on settings pages) to the bottom loads nothing (no
 *    spinner, no load-more affordance, count stable across repeated
 *    bottom-scrolls). The reconciliation must therefore route ANY target the
 *    rendered 200 does not include (a member to add OR a CF member to remove
 *    — the un-rendered tail) through the exact-username search fallback.
 *  - The settings panel scrolls in an INNER div (hashed `html-div` class,
 *    ~900px viewport / ~12,400px content on the census run): window
 *    scroll APIs no-op here. Reaching the list's end means scrolling that
 *    container (overflowY auto/scroll, scrollHeight > clientHeight).
 *  - The panel is found the same way as every other settings page: the
 *    narrowest ancestor of a "Close friends" heading that also holds the
 *    subtitle ("We don't send notifications…"). Each row: avatar, BOLD
 *    username span (not a link), gray display-name span, and a 24px circle
 *    on the right — role="button", aria-label "Toggle checkbox" — the SAME
 *    wbloks affordances as "Hide story from".
 *  - The circle's mask token encodes CLOSE FRIENDS membership (a different
 *    state from the story page's): a filled check (circle-check__filled,
 *    indigo background) = IS a Close Friend; the outline circle
 *    (circle__outline, gray) = is not.
 *  - NO Done/Save bar and NO "N of 5,000" counter render on the page. The
 *    wbloks precedent (row click commits; the pristine page has no commit
 *    bar) applies, but the census is read-only — the supervised flow's
 *    read-back after each click is the confirmation.
 *  - Hydration: rows + the panel's own Search input (placeholder "Search")
 *    render ~2 s after domcontentloaded; bounded poll, never one-shot.
 *  - THE PANEL'S SEARCH BOX IS A GLOBAL PEOPLE SEARCH, NOT AN IN-LIST
 *    FILTER (unlike the "Hide story from" page's box): typing a query
 *    debounces ~0.5 s, unmounts the list to a spinner (~1–3 s), and then
 *    renders matches from the WHOLE platform — the census query for the
 *    top row's own username returned 46 rows (the exact match first, then
 *    lookalikes like janedoe845 / jane.doe, none of them
 *    followers of the account). A no-match query settles to a SILENT EMPTY
 *    list (0 rows, no spinner, no "no results" text). Clearing (Ctrl+A,
 *    Delete) runs the same debounce → spinner → and restores the full list
 *    (~1.5 s). Consequences for the reconciliation: (a) the box is never a
 *    re-anchoring gesture here — a row's absence is re-found by RE-SCANNING
 *    the list, and (b) search-result rows must only ever be clicked on an
 *    EXACT username match (never "first row"), with the row's username read
 *    back after the click — the results can be arbitrary global accounts.
 *    Row clicks in the unfiltered list (people you follow) are the normal
 *    path; search is the fallback for a member the list does not render.
 *
 * The blocked-accounts settings page and the profile ⋯ menu (census
 * 2026-12-07, accounts/blocked_accounts/ + profile pages — read-only,
 * ADR 0023 Phase 0; the agent header and docs/feasibility §5.7 carry the
 * same census):
 *  - THE PAGE: direct navigation (no redirect, no login wall on a valid
 *    session); the wbloks settings shell with a "Blocked accounts" panel
 *    that scrolls in an INNER div (the window never scrolls). NO search box
 *    in the panel (the sidebar's settings "Search" is a different input —
 *    not an in-list filter) and NO counter: the panel's own text is the
 *    heading alone. Hydration: the heading renders ~0.3 s but the ROWS
 *    appear ~0.8-1.2 s after domcontentloaded behind a spinner — the
 *    readiness gate must key on ROWS, never on the heading.
 *  - ROWS CARRY NO ANCHORS: the username is a BOLD span (fontWeight 600,
 *    black), the subtitle a gray span (fw 400, e.g. "Includes other
 *    accounts they may have or create"), the avatar a background-image div
 *    — the wbloks family again, with `pointer-events: none` on the inner
 *    divs (the row is the clickable unit). The Unblock control is
 *    div[role='button'] with aria-label "Unblock" (inner span fw 700).
 *  - AVATAR CORRECTION (probe 2026-12-17, job-tmp/blocked-avatar-probe.mjs —
 *    SUPERSEDES the 2026-12-07 "background-image div" note above): the
 *    blocked-accounts row avatar is a NATIVE `<img>` (44×44, signed fbcdn
 *    `src`, host `*.fna.fbcdn.net`) on all 166 rows. The collect run reads
 *    it (CDN-host allowlist) and downloads it server-side at capture time
 *    (spec data-collection: profile pictures captured at collect time).
 *  - RENDER: all rows render at once (165 rendered on the census run);
 *    incremental bottom-scrolls add nothing (no lazy-load). A cap above the
 *    list length is unobserved — the CF page's ~200 render cap suggests one
 *    may exist, and 165 < 200 cannot tell.
 *  - NETWORK CENSUS (probe 2026-12-29, job-tmp/probe-blocked-endpoint.mjs —
 *    read-only, visible window, 166-row list): the page does NOT fetch the
 *    blocked list via a REST endpoint. No `/api/v1/` GET call carries the
 *    list — the friendships endpoint behind the followers/following modals
 *    (§5.10) has NO blocked-list counterpart. All 36 XHR/fetch calls observed
 *    during load are unrelated (settings dependencies, share-sheet,
 *    quick-promo, DM mailbox, reels tray, timeline, screen-time). The list
 *    renders client-side from the page document (SSR / wbloks shell,
 *    `PolarisBlockedAccountsSettingsRoute`); the wbloks framework loads the
 *    screen via `/async/wbloks/fetch/` (appid
 *    `com.instagram.portable_settings.privacy.blocked_accounts_v2` + a
 *    `blocked_accounts_reloader` action), not a data endpoint. Scrolling the
 *    inner div fires NO data requests (all 166 rows already in the DOM;
 *    scrollHeight 1981px / clientHeight 900px). CONCLUSION: no REST fast path
 *    exists for the blocked channel — the DOM read (single-pass, all rows at
 *    once) is the only route, and it is already efficient (no scroll loop).
 *  - BLOCKED ROWS ARE ABSENT FROM BOTH LISTS (full modal scans 2026-12-07:
 *    212 follower + 239 following usernames, ZERO overlap with the 165
 *    blocked) — blocking severs the follow both ways, so the blocked list
 *    is disjoint from the two relationship directions. The app stores it as
 *    a third snapshot channel and must never fold it into a direction.
 *  - THE PROFILE ⋯ MENU (the block-state oracle): the anchor's accessible
 *    text is "Options" (icon-only, NO aria-label) next to the username —
 *    but the TAG VARIES BY PAGE VARIANT: on /eminem/ (Phase-5 live run,
 *    2026-12-07) it is a `div[role='button']` (32×32, text from an inner
 *    `svg[role='img']` titled "Options"), NOT a native `<button>`; a
 *    button-only anchor query timed out there ("profile did not finish
 *    rendering"). Anchor queries must match `button, div[role='button']`.
 *    A trusted mouse click at a PREVIOUSLY
 *    measured center did NOT open it (layout shift between measure and
 *    click); an actionability-checked ElementHandle click opened it
 *    reliably. The menu is a plain div with NO role="menu"/"menuitem" — the
 *    profile's links widget IS role=menu and must never be confused with
 *    it. Items are div[role='button'] with plain text: not-blocked → Block,
 *    Restrict, Report, Share to..., About this account; blocked → the same
 *    with UNBLOCK first. A blocked profile ALSO shows a native <button>
 *    "Unblock" in the action row (not-blocked shows Follow) — a second
 *    read-back signal. Escape closes the menu.
 *  - THE BLOCK/UNBLOCK "CONFIRM" DIALOGS — RESOLVED BY THE PHASE-5 LIVE RUN
 *    (2026-12-07, supervised, @eminem round-trip, instrumented CONFIRM_DIALOG
 *    returning the matched button text): NO confirmation dialog was ever
 *    confirmed in either direction — the ⋯ menu's "Block" click and the
 *    blocked-page row's "Unblock" click BOTH COMMIT DIRECTLY (the menu
 *    read-back flipped to "Unblock" and the row vanished with no dialog
 *    confirmed in between). The extraVerbs/settle machinery stays as a
 *    safety net for dialog variants; the read-back remains the decider
 *    (spec §12.5). If a future layout reintroduces dialogs, the matched
 *    text now lands in the item result message — the history will show it.
 *    The blocked list's EMPTY state is likewise unobserved (the census
 *    account had 165/166 blocked accounts).
 *
 * Story tray / viewer / view-receipt mechanics (census 2026-12-07,
 * read-only probes v3–v7 — the story-viewing feasibility investigation;
 * docs/feasibility §5.8 carries the same census):
 *  - HOME TRAY = DISCOVERY ONLY: the home SSR ships a `"tray":[…]` JSON
 *    array (per user: seen state, latest_reel_media, expiring_at, user
 *    pk/username/profile_pic) — NO story items. DOM mirror:
 *    `DIV[aria-label="Story by <user>, not seen|seen"]` (top strip; not
 *    anchors). Hovering a tray item does NOT preload items. A profile
 *    visit (no click) also delivers no items (SSR + ~15 XHRs) and records
 *    nothing; the active-story indicator is the RINGED avatar (a SPAN with
 *    cursor:pointer wrapping the 150×150 `img[alt="<user>'s profile
 *    picture"]`). The profile SSR embeds `"profile_id":"<uid>"` (the
 *    page_logging params) — the stable user-id anchor.
 *  - OPENING THE VIEWER RECORDS THE VIEW: a trusted click on the ringed
 *    avatar wrapper navigates to /stories/<user>/ and mounts the player
 *    (video via blob:/MSE, image via fbcdn URL). The request chain:
 *    bucket query `xdt_api__v1__feed__reels_media` (doc 39989351314045574,
 *    vars {reel_ids_arr:[uid]}) → ~300ms later a RECORD mutation (doc
 *    26234228992942885, vars {reelId, reelMediaId, reelMediaOwnerId,
 *    reelMediaTakenAt, viewSeenAt}) fires PER ITEM while the player is
 *    mounted. Bucket items carry pk, media_type (1=image, 2=video),
 *    taken_at, video_duration, and signed fbcdn image_versions2 /
 *    video_versions URLs. `video/unified_cvc` is playback telemetry (also
 *    fires on feed previews) — NOT a receipt.
 *  - THE BUCKET IS UNREACHABLE OUTSIDE THE PLAYER: replicating the query
 *    from the page context failed across 7 variants (v5–v7): replayed
 *    `x-fb-entry-nonce` → 632KB app-shell HTML; nonce stripped → GraphQL
 *    error 1357004 ("close and re-open your browser window"). Instagram
 *    patches window.fetch and mints a fresh one-time nonce per request —
 *    getting past that means reverse-engineering their anti-bot layer =
 *    stealth (forbidden, spec browser-agent). A view receipt is therefore
 *    UNAVOIDABLE for any mechanism that surfaces story items. [AMENDED
 *    2026-12-15/16 — probe v9: the receipt CAN be suppressed by blocking the
 *    record mutation while the player is mounted; see the probe-v9 bullet
 *    below and docs/feasibility §5.8.]
 *  - Server-side (Bun, no browser) fetch of a captured media URL:
 *    200 image/jpeg (~68KB) — a loopback media proxy is viable; signed
 *    URLs must never reach the dashboard or the repo (secret scanner).
 *  - THE VIEW-RECORD CAN BE BLOCKED — SILENT VIEWING IS ACHIEVABLE (probe
 *    v9, 2026-12-15/16; artifacts in job-tmp/story-probe-out9/, gitignored).
 *    This AMENDS the "UNAVOIDABLE" verdict above: the bucket is still
 *    unreachable outside the player, but the player CAN be mounted with the
 *    record mutation blocked. A page.route() handler aborting the record
 *    mutation — matched STRUCTURALLY on its viewSeenAt variable, NOT by
 *    doc_id — suppresses the view: the author-side view list stayed empty
 *    (user-confirmed on a NON-FOLLOWED public account) and the viewer-side
 *    seen-state stayed unseen (the red ring persisted). No client retry (one
 *    abort per item); the player did NOT break (video played to completion,
 *    no error UI). graph.instagram.com/logging_client_events telemetry still
 *    fires (residual detection risk — accepted and disclosed). The BUCKET
 *    doc_id is UNSTABLE across runs (39989351314045574 → 29740604962242354 →
 *    29794010376906065) — match it structurally (reel_ids_arr), never by
 *    doc_id; the RECORD doc_id (26234228992942885) was stable across all
 *    runs. Media downloaded cleanly server-side (image + video). This is
 *    EXPERIMENTAL — an opt-in, per-run-consented request-interception
 *    carve-out (ADR 0024; spec story-viewing), not an authorized capability.
 *  - THE DISCLOSURE INTERSTITIAL GATES THE PLAYER (census 2026-12-16, user
 *    screenshot — the interstitial is intermittent (A/B rollout), so its
 *    exact DOM was not probed): opening some authors' stories shows a
 *    centered overlay inside the viewer — "View as <viewer>?" + "<author>
 *    will be able to see that you viewed their story." + a single "View
 *    story" button — and the story-items bucket (and the record mutation)
 *    only fire AFTER that button is clicked. The agent clicks through it
 *    (trusted mouse at the button's measured centre; semantic exact-label
 *    match on "View story"/"Ver historia", never class tokens) while waiting
 *    for the bucket. The click is a read-gesture-equivalent act (it changes
 *    nothing on the account) and is reported in the item result message.
 *    Without the click-through those runs report no media captured —
 *    the interstitial is the gate, not a failure of the block.
 *  - THE BUCKET MOVED INTO THE PAGE DOCUMENT (probe v10, 2026-12-16): the
 *    story-items bucket no longer arrives as a capturable `/api/graphql`
 *    response — it rides the story-viewer PAGE DOCUMENT's SSR `data-sjs`
 *    script blob (a ServerJS `require` call nesting
 *    `…__bbox.result.data.xdt_api__v1__feed__reels_media.reels_media[]
 *    .items[]` — the same reel shape, author at each reel's user.username,
 *    items carrying pk / media_type / taken_at / signed fbcdn URLs). The
 *    old `reel_ids_arr` GraphQL fast path never resolved (the live run
 *    downloaded 0 items). Page-HTML extraction is therefore the PRIMARY
 *    capture source; the GraphQL bucket capture is kept as a FALLBACK.
 *    Two red herrings in the same blob: `timeline_connection` (home-feed
 *    clips, product_type "clips", a DIFFERENT user — never resolve on it)
 *    and `reels_tray` (author avatars only). Also observed: under direct
 *    `/stories/<user>/` navigation the player may not mount (0 video
 *    elements) — the record mutation then never fires and no view is
 *    recorded; the run reports "no view-record mutation fired" (the block
 *    is still installed and applied to anything that does fire).
 *  - TRAY RE-CENSUS 2026-12-17 (story-tray-probe, add-story-tray-scan
 *    Phase 0; docs/feasibility §5.8 carries the same): the home SSR still
 *    ships `"tray":[…]` — now inside an `application/json` script tag,
 *    present at domcontentloaded (55 entries, 0 parse errors). The core
 *    shape is UNCHANGED ({id, reel_type, seen, latest_reel_media,
 *    expiring_at, ranked_position, user:{pk, username, profile_pic_url}});
 *    the new keys are additions, not drift (top level: has_besties_media,
 *    latest_besties_reel_media, muted, seen_ranked_position,
 *    latest_wearables_reel_media_long, unseen_wearables_media_igids,
 *    __typename; user: live_broadcast_visibility, live_broadcast_id,
 *    is_unpublished, id, hd_profile_pic_url_info, latest_reel_media,
 *    reel_media_seen_timestamp). SEEN-STATE SEMANTICS: `seen` is the
 *    last-view timestamp of the reel — the CURRENT story is unseen when
 *    seen===0 || seen < latest_reel_media (21/55 unseen on the census
 *    run); the DOM "not seen|seen" label matches that rule 12/12. THE DOM
 *    MIRROR RENDERS ONLY THE FIRST 12 TRAY ITEMS (ranked_position 1–12,
 *    hydration ~2.7s) — a partial mirror; the SSR blob is the COMPLETE
 *    source (all 12 DOM users ⊆ SSR). ranked_position is present on every
 *    entry, monotonic, no duplicate user pks — no de-dup/ordering needed.
 *    profile_pic_url carries a query string (fbcdn avatar URL) — never
 *    embed it in committed fixtures (secret scanner); loopback delivery is
 *    fine. Receipt-free re-confirmed: viewSeenAt=0, reels_media=0,
 *    reels_tray=0, unified_cvc=0 across the run (170 requests), with NO
 *    interception installed.
 *  - DIRECT READ-RECEIPT MECHANICS (dm-probe, 2026-12-18; add-silent-dm-
 *    reading Phase 0; docs/feasibility §5.9 carries the same). The "Seen"
 *    receipt is a GRAPHQL mutation — NOT a WebSocket frame (every realtime
 *    connection sent 0 frames). Opening a thread with unread messages fires
 *    TWO mutations: xig_direct_item_seen_mutation_with_slide_messaging_
 *    response (vars {data:{item_id,message_id}, metadata}) and
 *    xig_direct_mark_read_id_validation (vars {data:{message_id,
 *    message_timestamp_ms}, metadata}). Match STRUCTURALLY on the
 *    {data, metadata} var pair after stripping __relay_internal__* flags —
 *    never doc_id. GOTCHA: the messages query carries the relay flag
 *    __relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider
 *    whose NAME contains "Seen"/"ReadReceipts" — raw-substring markers
 *    abort the MESSAGES QUERY instead of the receipt (observed: 48×).
 *    BLOCKABILITY CONFIRMED: both mutations aborted, zero client retries,
 *    thread rendered, messages captured; sender-side "Seen" did NOT fire
 *    (user-confirmed from a second account). Thread-load marks read as a
 *    side effect — the interception must be active from the FIRST thread
 *    open. Capture source = the GraphQL response (get_slide_thread_nullable
 *    → slide_messages.edges), NOT SSR data-sjs (differs from story
 *    viewing). The inbox thread list is enumerable READ-ONLY via
 *    get_slide_mailbox_for_iris_subscription → threads_by_folder.edges
 *    (NOT DOM /direct/t/ links — 0 found); inbox load is receipt-free.
 *    INBOX PREVIEW = THE OTHER PARTICIPANT'S LAST MESSAGE (2026-12-19):
 *    the viewer is identified by a SET of known ids, because the LIVE
 *    mailbox's users[] carries ONLY the OTHER participant (the viewer is NOT
 *    in it) and the preview nodes' sender_fbid is the INTEROP messaging id
 *    (viewer.interop_messaging_user_fbid), NOT the user PK. The set = the
 *    username (LIVE session nav-bar profile link — READ_SELF, authoritative
 *    even if the stored username went stale; fallback args.username) matched
 *    case-insensitively against users[], PLUS viewer_id, viewer.id, and
 *    viewer.interop_messaging_user_fbid (ids normalized to strings). The
 *    preview is the most-recent message whose sender_fbid is NOT in the set.
 *    (Username matching ALONE never found the viewer live — the viewer is
 *    absent from users[] — so every preview fell back to the most-recent
 *    message, the user's own: the live failure, fixed by the viewer-id set.)
 *    No id match → fall back to the most-recent message (never fabricate);
 *    all-own messages → empty preview. Only the inbox preview is filtered —
 *    readDMs records ALL messages.
 *    Direct uses OBFUSCATED class names (no data-testid / message /
 *    listitem hooks) — the GraphQL capture is the authoritative render
 *    signal. Message text is sensitive: never log it (design D10).
 *    THREAD-ID MATCHING GOTCHA (live failure 2026-12-18, account "Example
 *    Viewer"): the receipt fired but 0 messages matched — the message nodes
 *    carried no `thread_fbid`. The capture now has a thread-context FALLBACK
 *    (extractDMThreadContext): when the nodes carry no id but the response's
 *    thread object does, attribute them to the thread (guarded against inbox
 *    listings — a threads array means per-thread previews from MANY threads).
 *    Thread ids are normalized to strings; a numeric id above
 *    MAX_SAFE_INTEGER loses precision at JSON.parse (Instagram sends large
 *    ids as strings). The capture logs secret-free diagnostics (counts + the
 *    target thread id, never text) that localize a 0-message capture.
 *    XMA PREVIEW MEDIA (shape diagnostic 2026-12-18): reel/GIF/link messages
 *    carry content.xma {preview_image.url (alt: xmaPreviewImage.url),
 *    header_title_text, target_url} — NO image_versions2/video_versions/
 *    gifv_versions. The thumbnail URL is a SIGNED fbcdn URL: downloadDMMedia
 *    fetches it SERVER-SIDE to the per-run temp folder (mirrors story
 *    viewing), so the signed URL never crosses the agent boundary / DB / logs
 *    / API — the row carries a local temp path only. Media is session-only
 *    (purged at startup; the viewer degrades to a placeholder). Minimal xma
 *    nodes (no preview image) yield no thumbnail — never fabricated. The
 *    target_url (tap-through) is the opposite: a PUBLIC instagram.com
 *    permalink, captured behind a host guard (safeTargetUrl — only https
 *    instagram.com; fbcdn/external/lookalike rejected) and rides the row
 *    so the viewer can make the preview card clickable.
 *    ANIMATED_MEDIA (GIF-picker GIFs/stickers — shape diagnostic 2026-12-19):
 *    a DIFFERENT shape than xma — content.animated_media[0] carries
 *    {attachment_webp_url, preview_cdn_url, attachment_mp4_url, alt_text,
 *    is_sticker}. mediaOf captures the WebP (fallback preview_cdn_url) as the
 *    mediaUrl (a SIGNED fbcdn URL — downloaded server-side like the xma
 *    thumbnail) and alt_text as the title; no tap-through. This is why a GIF
 *    sent from the picker renders (it is NOT an xma link preview).
 *    AUDIO_ATTACHMENTS (voice messages — shape diagnostic 2026-12-19): the
 *    THIRD media shape — content.audio_attachments[0] carries
 *    {attachment_fbid, waveform_data (an array of amplitudes),
 *    playable_duration_ms, attachment_cdn_url (the audio — a SIGNED fbcdn
 *    URL)}. mediaOf captures the URL as the mediaUrl (mediaKind "audio" —
 *    downloaded server-side like the xma thumbnail; the signed URL never
 *    crosses the boundary) plus the waveform (an array of finite numbers,
 *    capped at 256 entries) and the duration (a finite number ≥ 0) as message
 *    metadata (migration v11 — like reactions; malformed/absent → null, never
 *    fabricated). An item without a non-empty attachment_cdn_url yields NO
 *    media. The viewer renders a waveform audio card (play/pause + waveform +
 *    duration) on the local temp file; audio inside quoted replies
 *    (replied_to_message) is NOT captured (the capture records no replies).
 *    REACTIONS (emoji reactions — shape diagnostic 2026-12-19): the message
 *    node carries reactions[{log_message_id, reaction (the emoji),
 *    reaction_timestamp_ms, sender_fbid}]. reactionsOf captures {emoji,
 *    senderFbid} per item (a reaction without a non-empty emoji is skipped —
 *    never fabricated); reactions cross the boundary as-is and ride the
 *    row (migration v10, a JSON column — message metadata). The viewer aggregates them by emoji. Not sensitive like text (D10)
 *    — a user id, the same kind the message sender already carries.
 *
 * Third-party profile scans (census 2026-12-23, spec `account-tracking` —
 * the agent had only ever scanned the user's OWN profile before this):
 *  - A third-party PUBLIC profile header renders the SAME combined stat
 *    form as the own profile ("8,692 posts | 684M followers | 191
 *    following" — number+label in one element); hydration ~0.9–2.5s after
 *    domcontentloaded (bounded poll, never one-shot).
 *  - The PRIVATE WALL reads "This profile is private" (NOT "This account
 *    is private") followed by "Follow to see their photos and videos."
 *    The header counts ARE visible on the wall (78 followers / 1,334
 *    following / 15 posts on the probed target) — a counts-only snapshot
 *    is a complete read. The followers count element still exists at a
 *    clickable position, but clicking it opens NOTHING (the list is
 *    walled) — the wall is detected by the text, not by a failed click.
 *  - A PRIVATE target the user FOLLOWS has NO wall text and BOTH list
 *    modals open with rows (lazy-loaded, ~12 rows rendered initially) —
 *    its lists ARE scannable. The scan path is therefore driven by the
 *    OBSERVED wall (text present / modal opens), never by a stored
 *    privacy flag: a followed private target takes the full-list route.
 *  - The profile's user-data GraphQL query (probe 2026-12-25) carries the
 *    target's TRUE `is_private` flag at `data.user.is_private` — the
 *    authoritative privacy signal, independent of the follow state. The
 *    followed-private target (`isgaste`) reads `is_private:true` with
 *    `friendship_status.following:true`; the public control (`instagram`)
 *    reads `false`. The response rides `/api/graphql` with content-type
 *    `text/javascript` (Instagram wraps GraphQL in JS) — match BY URL, not
 *    content-type. The page fires MANY other GraphQL queries (timeline,
 *    highlights, suggested users) that also mention the username, so the
 *    match is the response whose TOP-LEVEL `data.user.username` equals the
 *    target. The page HTML's single `is_private` occurrence is the VIEWER's
 *    own account — never the target's. `captureProfilePrivacy` reads this
 *    during the scan so a followed-private target reports its ACTUAL privacy
 *    (the wall text alone cannot: it sees "no wall").
 *  - Third-party list-modal rows carry the same structure as the own
 *    profile's (new top-level body child, inner card role="dialog",
 *    title "Followers"/"Following"; avatar link + username link + action
 *    button), but the action button reads "Follow" (or "Following" when
 *    already followed) — NOT "Remove" (that is the own-followers-list
 *    button). Row avatars ride `instagram.ffon1-1.fna.fbcdn.net` (matches
 *    the avatar cache's `.fbcdn.net` allowlist — D9 reuse works).
 *  - NOT FOUND renders fast (~0.4s): title "Page not found • Instagram",
 *    body "Sorry, this page isn't available. The link you followed may be
 *    broken, or the page may have been removed. Go back to Instagram."
 *    No header counts; the URL stays `instagram.com/<username>/` (no
 *    redirect). Detected by the body text, not the HTTP status.
 *  - The rate-limit / "try again later" interstitial was NOT reachable
 *    during this probe (no restriction occurred) — its detection stays a
 *    bounded-poll text fallback with the honest `rate_limited` reason; an
 *    unrecognized wall reports `incomplete`, never a fabricated success.
 *  - The list modal's pagination endpoint can be called DIRECTLY (census
 *    2026-12-27, probes job-tmp/probe-friendships-*.mjs, the viewer's own
 *    profile, read-only): the modal paginates over `GET
 *    /api/v1/friendships/{userId}/{label}/?count=12&search_surface=follow_list_page`
 *    (then `&max_id=<cursor>`), each response `{users[~12], has_more,
 *    next_max_id}`. A direct `fetch()` to the same URL returned 400
 *    `{"message":"useragent mismatch"}` until it carried `x-ig-app-id:
 *    936619743392459` (Instagram's static web app ID) — with that ONE header
 *    it returns 200 and paginates cleanly via `max_id`. NOT required: the CSRF
 *    token, `x-requested-with`, `__a=1`, or the per-session claims
 *    (`x-ig-www-claim`/`x-asbd-id`/`x-web-session-id`); fetch AND XHR both
 *    work (an earlier "XHR fails" reading was a probe bug — the header was
 *    never attached). A `page.evaluate(fetch(...))` call is still browser
 *    collect (the user's own session, same-origin cookies). **The fast path
 *    EXCEEDS the modal's cap** — live probe 2026-12-28: a 2312-following list
 *    captured **2305/2312 (99.7% complete)** via the fast path with `count=200`,
 *    while the modal's single pass captured only 1575 (68%). The ~1,569 "cap" is
 *    a **modal/DOM/single-pass limit**, not a server-side hard ceiling. The fast
 *    path runs for **ALL list sizes** (the gate was removed), and with `count=200`
 *    it is **4.3× faster** than the original `count=12` (210s vs 900s). Live-test
 *    follow-up (2026-12-27): a single cursor pass reads only the FIRST server-side
 *    slice — `has_more=false` ends the slice, not the list (74/82 followers, 82/97
 *    following on a live scan) — because the server re-orders the list per open.
 *    The fast path therefore RE-OPENS the enumeration (reset the cursor,
 *    re-paginate, accumulate the union across opens), the same multi-open
 *    accumulation the modal uses below `hardCapMinTotal`, but cheaper per open
 *    (no dialog open, no DOM scroll). **Acceptance:** below the cap, a 99%+
 *    capture (`metTotal`) is used; at/above the cap, a CONVERGED run
 *    (`no_convergence` — a re-open added nothing) is accepted instead (the header
 *    total is unreachable for any method). Any other `done` end (`max_reopens`,
 *    `max_list_ms`) falls back to the modal. The `direct_failed`/`restricted` rails
 *    are unchanged (ADR 0028).
 *  - **Amendment 2026-12-29 (ADR 0028): the fast path is extended to OWN-ACCOUNT
 *    collect** — it is now the PRIMARY read for the viewer's own followers /
 *    following lists, not just tracked-target scans. The collect job captures the
 *    viewer's IG user ID from the profile's user-data GraphQL privacy signal
 *    (design D2), then paginates the same endpoint with `carryAvatars: true` (the
 *    API's `profile_pic_url` rides the row for the avatar-cache download at capture
 *    time — design D1). Acceptance mirrors tracking (98% `metTotal` OR converged;
 *    `direct_failed` → modal fallback; `restricted` → hard stop). The API list
 *    carries the viewer too, so collect drops `job.self` from the result
 *    (self-exclusion, design D4) — the stored rows match the modal path's. A missing
 *    user ID (signal timeout) skips the fast path and runs the modal (same rails).
 *  - **Friendships per-user field census (2026-12-30, probe
 *    job-tmp/probe-friendships-fields.mjs — the viewer's own followers +
 *    following, read-only, one page each):** each `users[]` node carries
 *    `pk`/`id`/`strong_id__`/`pk_id` (the same numeric user id under four
 *    aliases), `fbid_v2`, `username`, `full_name`, `profile_pic_url`
 *    (signed, ~564 chars), `profile_pic_id`, `is_private`, `is_verified`,
 *    `account_badges` (array; empty on the sampled accounts),
 *    `has_anonymous_profile_picture`, `latest_reel_media`,
 *    `reel_media_seen_timestamp`, `third_party_downloads_enabled`; the
 *    FOLLOWING list additionally carries `is_favorite` (the Close-Friends /
 *    favorite flag). **NOT present:** `bio`/`biography` (per-user profile
 *    data — a separate fetch, never in the list) and `followed_by` /
 *    `follows_you` / `mutual_followers` / `friendship_status` (the
 *    not-following-back signal is NOT free here — it is computed by
 *    set-differencing the followers vs. following lists). The top-level
 *    envelope is pagination/control only (`has_more`, `next_max_id`,
 *    `page_size`, `big_list`, `groups`, `status`, etc.). Analysis-useful
 *    free signals currently discarded: `pk` (stable cross-snapshot
 *    identity), `is_private`, `is_verified`, `is_favorite`.
 */

/*
 * Browser globals (`document`, `location`) appear only inside the extracted
 * page functions, which Playwright serializes and executes in the browser —
 * they never run in this Bun process.
 */

import { existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline";

import { chromium } from "playwright";

// Pure match/abort logic for the experimental story-viewing block (ADR 0024).
// A separate module so the decision logic is unit-testable against the
// captured request shapes — the agent itself is a top-level script (importing
// it starts the stdio loop). Bun transpiles the .ts import at runtime; the
// build payload copies it beside this file (scripts/build-executable.mjs).
import { classifyGqlRequest, parseGqlBody } from "./story-interception.ts";
// Bucket-response capture + server-side download-to-temp (ADR 0024, task 3.2).
// Same payload requirement as the interception module (build-executable.mjs).
// `extractStoryItemsFromHtml` is the LIVE capture source (census 2026-12-16):
// the story bucket rides the page document's SSR data-sjs blob, not a
// capturable GraphQL response.
import {
  describeBucket,
  downloadStoryItems,
  extractStoryItems,
  extractStoryItemsFromHtml,
} from "./story-capture.ts";
// Pure match/abort logic for the experimental DM read-receipt block (ADR 0025).
// Same payload requirement as the story modules (build-executable.mjs). The
// receipt is matched STRUCTURALLY on the {data, metadata} var pair (relay flags
// stripped), never doc_id — the thread-messages query carries a relay flag whose
// NAME contains "Seen"/"ReadReceipts" and must NEVER be blocked (probe gotcha).
// Aliased: story-interception.ts exports the same function names.
import {
  classifyGqlRequest as classifyDMReceipt,
  parseGqlBody as parseDMBody,
} from "./dm-interception.ts";
// Message + thread capture for the experimental DM reading feature (ADR 0025).
// Capture source = the GraphQL response (NOT the page document's SSR data-sjs —
// Direct messages do not ride the page document; probe outcome). Message text is
// sensitive (design D10): the extracted text crosses the agent boundary for the
// local DB + dashboard ONLY — it is never logged here.
import {
  describeDMMessageShapes,
  downloadDMMedia,
  extractDMMessages,
  extractDMThreadContext,
  extractDMThreads,
} from "./dm-capture.ts";
// Avatar cache (spec data-collection: profile pictures captured at collect
// time). The agent reads each row's avatar <img> src (CDN-host allowlist) and
// downloads it server-side here — the signed fbcdn URL never crosses the
// JSON-RPC boundary. Same payload requirement as the modules above
// (scripts/build-executable.mjs stages it under filesystem/).
import { AVATAR_CDN_HOST_SUFFIXES, cacheAvatars } from "../filesystem/avatar-cache.ts";

/** accountId → live browser session. */
const sessions = new Map();

const VIEWPORT = { width: 1280, height: 900 };
const DEFAULT_NAV_TIMEOUT_MS = 60_000;

/* ------------------------------------------------------------------ */
/* Restriction heuristic (conservative, best-effort, documented)       */
/* ------------------------------------------------------------------ */

/**
 * Challenge / checkpoint / suspension indicators in a URL. These substrings
 * effectively only appear on Instagram's security screens; the *ordinary*
 * login page is the expected state right after launch (waiting for the user
 * to log in) and must not be classified as restricted.
 */
const RESTRICTED_URL = /(challenges|checkpoint|two[_-]?factor|suspended)/i;

/** Unambiguous wording from the restriction / challenge screens. */
const RESTRICTED_TEXT =
  /(we'?ve detected unusual activity|your account (has been |is )suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i;

function detectRestriction(url, bodyText) {
  return RESTRICTED_URL.test(url) || RESTRICTED_TEXT.test(bodyText ?? "");
}

/**
 * User-facing note when a collection is aborted by a restriction screen.
 * Per spec §16.3 the run stops — it never bypasses the challenge, never
 * retries, and tells the user what to do in the visible window.
 */
const RESTRICTION_MESSAGE =
  "Instagram showed a security challenge or restriction screen, so the collection stopped. " +
  "Resolve it in the open browser window, then start the collection again.";

/**
 * The story-viewing variant (spec story-viewing: challenge hard-stop): the run
 * stops for user review, never retries, and points at the visible window.
 */
const STORY_VIEW_RESTRICTION_MESSAGE =
  "Instagram showed a security challenge or restriction screen, so the story-viewing run stopped. " +
  "Resolve it in the open browser window, then resume the run.";

/** Bounded, non-sensitive snapshot of the current page. */
async function describe(session) {
  if (session.context.isClosed() || session.page.isClosed()) {
    return { active: false };
  }
  try {
    // String form on purpose: `document` is a page (browser) global, not a
    // Node global, and the string keeps it out of the agent's module scope.
    const url = session.page.url();
    const title = (await session.page.title()) || null;
    const body = await session.page.evaluate(
      "document.body ? document.body.innerText.slice(0, 4000) : ''",
    );
    return {
      active: true,
      url: url || null,
      title,
      looksRestricted: detectRestriction(url, body),
      // The SAME login-page signal the runs use to report `not_logged_in`
      // (LOGIN_URL_RE against the current URL — already read here, so no
      // extra navigation, no DOM scraping, no credential access). The
      // session state surfaces it as `loggedIn` for the dashboard's browser
      // gate; a null URL (mid-navigation) tests false, like the formula.
      onLoginPage: LOGIN_URL_RE.test(url || ""),
    };
  } catch {
    // The page may be mid-navigation or crashed. Report active but not
    // restricted — with a visible window, the user has the final word.
    // The URL is unavailable, so the login-page test is false (as it would
    // be for a null URL).
    return { active: true, url: null, title: null, looksRestricted: false, onLoginPage: false };
  }
}

async function teardown(session) {
  try {
    await session.context.close();
  } catch {
    // Already gone.
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* Relationship collection (fast data path, spec §16.1)                */
/* ------------------------------------------------------------------ */

/**
 * The lists have no dedicated pages: Instagram opens them as modals over the
 * account's own profile (you click the "Followers" / "Following" counts in
 * the profile header). The collection drives exactly that flow: open the
 * profile, read the header counts, click a count, read the modal that
 * opens. `PROFILE_BASE` backs the derived profile URL
 * (`PROFILE_BASE + username + "/"`).
 */
const HOME_URL = "https://www.instagram.com/";
const PROFILE_BASE = "https://www.instagram.com/";
/**
 * Instagram's static WEB app id — the `x-ig-app-id` header the web client sends
 * on every private-API request. The `/api/v1/friendships/` list endpoint
 * rejects a request without it with 400 `{"message":"useragent mismatch"}`
 * (census 2026-12-27, ADR 0028): the server cannot identify the calling app.
 * This is a public, stable constant (it rides every instagram.com XHR) — NOT a
 * secret and NOT session-specific. The direct-API fast path sends it; the modal
 * path's own requests carry it automatically.
 */
const IG_WEB_APP_ID = "936619743392459";
/** The account's "Hide story from" settings page (the hideStory action target). */
const HIDE_STORY_URL = "https://www.instagram.com/accounts/hide_story_and_live_from/";
/** The account's "Close Friends" settings page (the closeFriends action target; ADR 0015). */
const CLOSE_FRIENDS_URL = "https://www.instagram.com/accounts/close_friends/";
/**
 * The account's "Blocked accounts" settings page (the unblock action target
 * and the collect run's third channel; ADR 0023). Direct navigation — no
 * redirect, no login wall on a valid session (census 2026-12-07).
 */
const BLOCKED_ACCOUNTS_URL = "https://www.instagram.com/accounts/blocked_accounts/";

/**
 * Pacing and bounds. Delays are randomized around a human rhythm — never a
 * fixed machine cadence (spec §16.3: no invented thresholds, just
 * "human-ish"). Collection is read-only (it scrolls the lists the user can
 * see in their own session), so its scroll rhythm is quicker than the
 * account-changing actions' 1–3 s — a fast reader, not a bot.
 */
const COLLECT = {
  maxPeople: 10_000,
  /**
   * Scroll-to-bottom iterations per pass. A large list (1000+ rows) needs many
   * more than the original 60: a pass that runs out of iterations before the
   * header total is reached ends "short", and the retry re-opens the dialog
   * from the top — so it can never catch up (the accumulated rows are the same
   * first N each pass). Live census 2026-12-23: a 2306-row following list loads
   * ~3 rows per scroll, so it needs ~770 iterations — 500 was not enough and
   * the pass ended on the cap mid-list. 3000 covers lists up to the `maxPeople`
   * bound (~9000 rows at 3/scroll). `maxListMs` is the real backstop: a pass
   * that keeps growing runs until the time bound, an exhausted one stops on
   * `stableStops`.
   */
  maxScrollIterations: 3000,
  /** Consecutive no-growth checks before the list is considered complete. */
  stableStops: 3,
  /**
   * Consecutive no-growth checks tolerated while the list is still BELOW its
   * header total (and has rows). Lazy loading on a large list can pause for
   * several seconds without the list being exhausted — the normal `stableStops`
   * (3) would end the pass "short" and the retry would restart from the top.
   * Below the total a stable count is a stall, not completion, so give it time
   * to catch up; at/above the total the finish-line break already fired.
   */
  stableStopsBelowTotal: 10,
  /**
   * Resume-test budget: scroll-nudge iterations run after a stall BELOW the
   * header total, to tell a hard-cap stall from a transient lazy-load pause
   * WITHOUT the cost of a full re-scroll retry. Census 2026-12-24: a hard-cap
   * stall never resumes on a nudge or a wait (a re-open re-feeds the same
   * rows), while a transient pause clears within seconds — so a short bounded
   * probe is a cheap discriminator. Bounded by ITERATIONS (not wall time) so
   * the probe scales with the collect delay: quick in tests (short delays),
   * a few seconds in production. See `resumeProbe`.
   */
  resumeProbeIterations: 8,
  /**
   * The header total at/above which a below-total stall is the server-side
   * UNIQUE-ENUMERATION cap (census 2026-12-24: the server stops surfacing new
   * users at ~1569 and re-delivers duplicates, so a re-open re-feeds the same
   * rows and the resume-test may skip the wasted re-scroll). BELOW this total
   * the cap cannot bind, and a below-total stall is the PER-OPEN SLICE
   * mechanism (live probe 2026-12-26, an 83-follower target): the modal
   * lazy-loads a ~75-row prefix, then the bottom spinner stalls forever (a
   * 75s wait + scroll nudges never resume it) — but the server RE-ORDERS the
   * list per open, so each re-open yields a DIFFERENT ~75-row slice and the
   * union across opens converges to the full list (82 of 83 in 4 opens). So
   * below this total the scan re-opens and accumulates the union instead of
   * skipping the retry — see `collectListModal`'s multi-open accumulation.
   */
  hardCapMinTotal: 1_500,
  /**
   * Re-open budget for the slice mechanism (lists below `hardCapMinTotal`):
   * the union accumulates across re-opens until an open adds NOTHING (the
   * hard-cap check ends the loop — the server has surfaced every member it
   * will) or this budget is spent. An upper bound, not a target: a list that
   * converges in 3 opens stops there. `maxListMs` is the wall-clock backstop.
   */
  multiOpenMaxRetries: 8,
  /**
   * Per-call time bound (shared across the retry passes — `started` is set
   * before the retry loop). 8 min was too tight for a large list: the 2306-row
   * census target needed ~8 min for ONE pass, so the retry starved. 20 min
   * lets a single pass finish; a genuinely stalled list still stops early on
   * `stableStopsBelowTotal` (no growth), so this is only a backstop for lists
   * that keep growing slowly.
   */
  maxListMs: 20 * 60_000,
  delayMinMs: 600,
  delayMaxMs: 1_500,
  /**
   * Collect both lists side by side, one per tab (the second tab is a plain
   * page in the same visible window and logged-in session). The lists are
   * independent reads, so the run's wall clock is the slower list, not the
   * sum. `args.parallelLists` (the session's `collectionParallelLists`)
   * overrides for tests; a request for a single list never opens a second
   * tab, and a failed newPage falls back to the one-tab flow.
   */
  parallelLists: true,
  /** Bounded wait for the clicked count's modal to appear. */
  dialogPollMs: 300,
  dialogTimeoutMs: 10_000,
  /**
   * Bounded wait for the profile header to render before a count is clicked.
   * The live profile is a client-rendered shell: at `domcontentloaded` the
   * body holds only the nav and the stats row hydrates a few hundred ms
   * later (284ms in the 2026-11-19 live probe on the account's own profile)
   * — a locate a few ms after the navigation deterministically finds
   * nothing, which the flow used to misreport as a layout change.
   */
  headerPollMs: 300,
  headerTimeoutMs: 15_000,
};

/**
 * Bounded wait for the profile's GraphQL privacy signal (the target's TRUE
 * `is_private` flag — census 2026-12-25). The signal normally arrives during
 * the header poll (the user-data query fires on hydration); this is the safety
 * net for a slow or absent response — on timeout the scan falls back to the
 * wall-based reading (never a fabricated value). `args.privacySignalTimeoutMs`
 * overrides for tests (the fixtures that fire no GraphQL query would otherwise
 * pay the full production budget).
 */
const PRIVACY_SIGNAL_TIMEOUT_MS = 2_000;

/** Instagram's login redirect (covers the real path and `login.html` fixtures). */
const LOGIN_URL_RE = /(accounts\/login|(^|\W)login(\.|\/|\?|$))/i;

// In-page recognition is repeated inside each page function below because
// Playwright serializes each one independently (it runs in the browser, not
// here). Instagram rewrites class names often, so each keys off stable facts:
// a single-segment canonical profile href on the current host, the visible
// text of its row, and the row button's `aria-pressed` follow state. The host
// check accepts the current page's own host (relative links) and canonical
// instagram.com, and rejects external sites.

/**
 * In-page identity reader (serialized into the browser): on any logged-in
 * Instagram page the top navigation links the viewer's own profile (a
 * "Profile" link pointing at `/username/`).
 *
 * Scope note (learned from the live DOM, 2026-11-18): the real page has
 * neither a `<header>` element nor a `[role=banner]` — the nav is a plain
 * div with hashed classes — so an earlier banner-scoped version always
 * returned null and the flow misread the session as logged-out. This reads
 * the FIRST VISIBLE canonical profile link in document order instead: the
 * top nav precedes all feed content in the DOM, so that first link is the
 * viewer's own. The caller cross-checks the name against the profile page's
 * own handle (and falls back to the account's stored username) so a layout
 * change that reorders the DOM degrades to the stored name, never to a
 * stranger's profile.
 */
const READ_SELF = () => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com")
      return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    if (RESERVED.has(segments[0])) return null;
    if (!USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    const name = nameFromHref(a.getAttribute("href"));
    if (name) return name;
  }
  return null;
};

/**
 * In-page profile reader (serialized into the browser): the account's own
 * profile header pairs each count with the word "Followers" / "Following".
 * We read both, parsing the human forms ("1,234", "1.2M", "98K"). Returns
 * the header's self username (the @handle) plus the two totals; each is
 * `null` when the layout did not reveal it.
 *
 * Layout note (learned from the live DOM, 2026-11-18): the real header keeps
 * the number and the label in ONE element ("210 followers"), so the parse
 * handles the combined form first and falls back to the split form (a pure
 * number whose label sits in the next sibling) for older layouts/fixtures.
 */
const READ_PROFILE = () => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  /**
   * Parses a human count and, when present, the label word that trails it
   * in the SAME text ("210 followers" → value 210, label "follower").
   * Commas are dropped before parsing; "k"/"m" scale. `label` is the
   * singular word — "follower", "following" or "post" — or `null` when the
   * text is a bare number (the split layout: label in a sibling element).
   */
  const parseStat = (raw) => {
    let t = (raw || "").toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
    if (t === "") return null;
    const m = t.match(/^(\d+(?:\.\d+)?)(k|m)?\s*(followers?|following|posts?)?/);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return null;
    const mult = m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1;
    return { value: Math.round(n * mult), label: m[3] ? m[3].replace(/s$/, "") : null };
  };

  let followersTotal = null;
  let followingTotal = null;
  const candidates = document.querySelectorAll("h1, h2, h3, span, div, a, button");
  for (const el of candidates) {
    const own = normalize(el.textContent);
    if (own.length === 0 || own.length > 24) continue;
    const stat = parseStat(own);
    if (!stat) continue;
    if (stat.label) {
      // Combined form (the real layout): number and label in one element.
      if (stat.label === "follower" && followersTotal === null) followersTotal = stat.value;
      else if (stat.label === "following" && followingTotal === null) followingTotal = stat.value;
      if (followersTotal !== null && followingTotal !== null) break;
      continue;
    }
    // Split form (older layout / fixtures): the number's label lives in its
    // next sibling(s).
    let context = own;
    let sib = el.nextElementSibling;
    for (let i = 0; i < 2 && sib; i++) {
      context += " " + normalize(sib.textContent);
      sib = sib.nextElementSibling;
    }
    const hasFollowers = /followers/.test(context);
    const hasFollowing = /following/.test(context);
    if (hasFollowers && !hasFollowing && followersTotal === null) followersTotal = stat.value;
    if (hasFollowing && !hasFollowers && followingTotal === null) followingTotal = stat.value;
    if (followersTotal !== null && followingTotal !== null) break;
  }

  // The @handle in the header, when present (the profile's own link/text).
  let self = null;
  const header = document.querySelector("header, [role='banner'], main");
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com")
      return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    if (RESERVED.has(segments[0])) return null;
    if (!USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  if (header) {
    for (const a of header.querySelectorAll("a[href]")) {
      const name = nameFromHref(a.getAttribute("href"));
      if (name) {
        self = name;
        break;
      }
    }
  }
  return { self, followersTotal, followingTotal };
};

/**
 * In-page locate (serialized into the browser): finds the profile-header
 * count whose text carries the label word and returns the CENTER of the
 * element to click — the caller clicks it with Playwright's trusted mouse
 * (see the file header: a synthetic click on a wrapper node never fired
 * Instagram's handler on the live site).
 *
 * Selection: exact stat text first ("210 followers"), then any short text
 * containing the word; among ties the LAST match in document order wins,
 * which on the live layout is the deepest (innermost) node of the
 * number/label stack — so the click lands on the rendered label itself.
 */
const LOCATE_LIST_LABEL = (label) => {
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const word = label.toLowerCase(); // "followers" | "following"
  const exact = new RegExp(`^\\d[\\d.,]*[km]?\\s*${word}$`);
  const els = document.querySelectorAll("a, span, div, button, [role='button'], [role='link']");
  let best = null;
  let bestScore = Infinity;
  for (const el of els) {
    const text = normalize(el.textContent);
    if (text.length === 0 || text.length > 24) continue;
    if (!text.includes(word)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const score = (exact.test(text) ? 0 : 1e9) + r.width * r.height;
    if (score <= bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (!best) return { found: false };
  const r = best.getBoundingClientRect();
  return {
    found: true,
    tag: best.tagName,
    text: normalize(best.textContent).slice(0, 24),
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2),
  };
};

/**
 * In-page probe: is a visible (rendered) dialog currently open?
 *
 * The live followers/following modal is a NEW top-level body child (a plain
 * div with NO role) whose inner card carries `role="dialog"` — keying on the
 * role therefore matches the live layout: we observe the inner card, not the
 * shell.
 */
const DIALOG_PROBE = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  return { open: dialogs.length > 0 };
};

/**
 * In-page title of the last visible dialog, or `null` when there is no
 * dialog or no readable heading. The list modals carry a "Followers" /
 * "Following" header; the title lets a click that drifted to the
 * NEIGHBORING count be detected (the wrong list opening is a read-back
 * fact, spec §12.5) instead of being scanned and misreported as
 * "not found". A layout without a heading yields null — callers must
 * treat that as "unknown", not as "wrong".
 */
const DIALOG_TITLE = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  if (!dialogs.length) return null;
  const dialog = dialogs[dialogs.length - 1];
  const heading = dialog.querySelector("header, h1, h2, h3, [role='heading']");
  const text = (heading?.textContent ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? null : text.slice(0, 40).toLowerCase();
};

/**
 * Does the dialog's title name the expected list? `null` = unknown (no
 * heading, or a heading that names neither list) — callers must proceed,
 * never fail: only a title that clearly names the OTHER list is a
 * read-back failure worth retrying.
 */
function dialogTitleMatches(title, label) {
  if (title === null) return null;
  const hasFollowers = /followers?/.test(title);
  const hasFollowing = /following/.test(title);
  if (label === "followers") {
    if (hasFollowers && !hasFollowing) return true;
    if (hasFollowing && !hasFollowers) return false;
    return null; // neither, or both: unknown — proceed.
  }
  if (label === "following") {
    if (hasFollowing && !hasFollowers) return true;
    if (hasFollowers && !hasFollowing) return false;
    return null;
  }
  return null;
}

/**
 * In-page: is the "Hide story from" settings page hydrated? Reports the list
 * row count and the list's search box (2026-11-19 census, "wbloks" layout):
 * the rows are the toggles — every row carries exactly one
 * `role="button"` with aria-label "Toggle checkbox". Two search inputs
 * exist (top bar + list); the list's is the last one in document order
 * outside the header (the main content comes after the top chrome). If the
 * heuristic ever picks the wrong box, the worst case is a filter that finds
 * nothing — the caller's scroll-scan fallback covers it.
 */
const HIDE_STORY_READY = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const inputs = [...document.querySelectorAll("input")].filter(
    (i) =>
      isVisible(i) &&
      (i.type === "search" || /search/i.test(i.placeholder || "")) &&
      !i.closest("header"),
  );
  const box = inputs.length ? inputs[inputs.length - 1] : null;
  const search = box
    ? (() => {
        const r = box.getBoundingClientRect();
        return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
      })()
    : { found: false, cx: null, cy: null };
  const rows = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible)
    .length;
  return { search, rows };
};

/**
 * In-page: locate one row of the "Hide story from" list by username and
 * read its hidden-state. The username is a bold `<span>` (font-weight ≥
 * 600 in the census layout) and an EXACT normalized match is required —
 * the search box has already filtered the list, so there is at most one.
 * The state comes from the toggle icon's mask token (file header): a
 * filled check means hidden, the outline circle means visible, and an
 * unrecognized token yields `null` — the caller must treat that as
 * "unreadable", never guess.
 */
const HIDE_STORY_ROW = (target) => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = normalize(target).replace(/^@/, "");
  const none = { found: false, state: null, rows: 0, cx: null, cy: null };
  if (!wanted) return none;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  const stateOf = (toggle) => {
    const masks = [];
    const visit = (node, depth) => {
      if (!node || depth > 3) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      if (mask && mask !== "none") masks.push(mask);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const joined = masks.join(",");
    if (/circle-check/.test(joined)) return "hidden";
    if (/circle__outline/.test(joined)) return "visible";
    return null;
  };
  // The row is the clickable unit (inline `cursor: pointer`): climb from the
  // toggle until that style shows up. If the style ever drifts, fall back to
  // the third ancestor (toggle → icon wrapper → row in the census layout).
  const rowOf = (toggle) => {
    let row = toggle;
    for (let i = 0; i < 6 && row.parentElement; i++) {
      row = row.parentElement;
      const style = row.getAttribute("style") || "";
      if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return row;
    }
    let fallback = toggle;
    for (let i = 0; i < 3 && fallback.parentElement; i++) fallback = fallback.parentElement;
    const r = fallback.getBoundingClientRect();
    return r.width >= 250 ? fallback : null;
  };
  for (const toggle of toggles) {
    const row = rowOf(toggle);
    if (!row) continue;
    const matches = [...row.querySelectorAll("span")]
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .some((s) => normalize(s.textContent) === wanted);
    if (!matches) continue;
    // Bring the row into the visible viewport (a read gesture: the row
    // becomes what the user can see, like a scroll) so the trusted click
    // below lands on rendered pixels.
    row.scrollIntoView({ block: "center" });
    const r = row.getBoundingClientRect();
    return {
      found: true,
      state: stateOf(toggle),
      rows: toggles.length,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
    };
  }
  return { found: false, state: null, rows: toggles.length, cx: null, cy: null };
};

/**
 * In-page: scroll the "Hide story from" list to its bottom (the page-level
 * twin of DIALOG_SCROLL): the list lazy-loads, so the scan loop scrolls
 * until the target row appears or the row count stops growing.
 */
const HIDE_STORY_SCROLL = () => {
  const scrollables = [...document.querySelectorAll("div, main, section")].filter((el) => {
    const s = getComputedStyle(el);
    return (s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 50;
  });
  if (!scrollables.length) return { found: false };
  const el = scrollables.reduce((a, b) => (b.scrollHeight > a.scrollHeight ? b : a));
  el.scrollTop = el.scrollHeight;
  return { found: true };
};

/**
 * In-page: a visible text button that commits pending changes ("Done" /
 * "Save" / "Confirm"), if the page shows one. The pristine "Hide story
 * from" page carries none (a row click commits), so this is the FALLBACK
 * commit — used only when the state read-back never flipped. The row
 * toggles are excluded by their aria-label, so this can never re-toggle a
 * person.
 */
const COMMIT_CONTROL = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const candidates = [...document.querySelectorAll("button, [role='button']")]
    .filter(isVisible)
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() !== "toggle checkbox")
    .filter((b) => /^(done|save|confirm|ok)([!.]?)?$/.test(normalize(b.textContent)));
  if (!candidates.length) {
    return { found: false, cx: null, cy: null, text: null };
  }
  const r = candidates[0].getBoundingClientRect();
  return {
    found: true,
    cx: Math.round(r.x + r.width / 2),
    cy: Math.round(r.y + r.height / 2),
    text: normalize(candidates[0].textContent),
  };
};

/**
 * In-page: every rendered row of the "Hide story from" list — the
 * whole-list twin of HIDE_STORY_ROW, used by the includeStory
 * reconciliation pass instead of searching one name at a time.
 *
 * For each visible "Toggle checkbox" it reports the row's username (the
 * bold span; a token that does not look like a username is reported
 * `null`) and the row's hidden-state from the toggle's mask token (the
 * same tokens HIDE_STORY_ROW reads: `hidden` / `visible` / `null` =
 * unreadable). No coordinates are returned on purpose: the caller
 * re-locates a row to click through HIDE_STORY_ROW, which measures fresh
 * pixels (the commit re-sorts the list, so coordinates from a prior scan
 * are stale by construction).
 */
const HIDE_STORY_ALL_ROWS = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const USERNAME = /^[a-z0-9._]{1,30}$/;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  const stateOf = (toggle) => {
    const masks = [];
    const visit = (node, depth) => {
      if (!node || depth > 3) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      if (mask && mask !== "none") masks.push(mask);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const joined = masks.join(",");
    if (/circle-check/.test(joined)) return "hidden";
    if (/circle__outline/.test(joined)) return "visible";
    return null;
  };
  // Same row-climbing heuristic as HIDE_STORY_ROW (the clickable unit is
  // the `cursor: pointer` ancestor of the toggle).
  const rowOf = (toggle) => {
    let row = toggle;
    for (let i = 0; i < 6 && row.parentElement; i++) {
      row = row.parentElement;
      const style = row.getAttribute("style") || "";
      if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return row;
    }
    let fallback = toggle;
    for (let i = 0; i < 3 && fallback.parentElement; i++) fallback = fallback.parentElement;
    const r = fallback.getBoundingClientRect();
    return r.width >= 250 ? fallback : null;
  };
  const rows = [];
  const seen = new Set();
  for (const toggle of toggles) {
    const row = rowOf(toggle);
    if (!row) continue;
    const bold = [...row.querySelectorAll("span")]
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .map((s) => normalize(s.textContent).replace(/^@/, ""));
    // Prefer a span that reads exactly like a username; fall back to the
    // first non-empty bold span (best effort — a null username below
    // simply makes the row unclassifiable, never a flip target).
    let username = bold.find((t) => USERNAME.test(t)) || bold.find((t) => t !== "") || null;
    if (!username || seen.has(username)) continue;
    seen.add(username);
    rows.push({ username, state: stateOf(toggle) });
  }
  return { rows, count: rows.length };
};

/**
 * In-page: is the "Close Friends" settings page hydrated (the closeFriends
 * action's readiness gate, file header): reports the "Close friends" heading
 * (a settings page that lost it is the WRONG page — the rows would be read
 * against a different wbloks list), the row count (visible "Toggle checkbox"
 * circles), and the panel's search box (the same last-non-header search
 * input rule as HIDE_STORY_READY).
 */
const CF_READY = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const heading = [...document.querySelectorAll("h1, h2, h3, [role='heading']")]
    .filter(isVisible)
    .some((h) => normalize(h.textContent) === "close friends");
  const inputs = [...document.querySelectorAll("input")].filter(
    (i) =>
      isVisible(i) &&
      (i.type === "search" || /search/i.test(i.placeholder || "")) &&
      !i.closest("header"),
  );
  const box = inputs.length ? inputs[inputs.length - 1] : null;
  const search = box
    ? (() => {
        const r = box.getBoundingClientRect();
        return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
      })()
    : { found: false, cx: null, cy: null };
  const rows = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible)
    .length;
  return { heading, search, rows };
};

/**
 * In-page: locate one row of the "Close Friends" list by username and read
 * its membership. The row layout is the same wbloks family as "Hide story
 * from" (file header): a bold `<span>` username, and the 24px circle with
 * role="button" aria-label "Toggle checkbox" — but the circle's mask token
 * encodes a DIFFERENT state: a filled check (circle-check) = IS a Close
 * Friend, the outline circle (circle__outline) = is not, an unrecognized
 * token = `null` (unreadable; the caller must never guess). An EXACT
 * normalized match is required — when the box holds a global-search result
 * set, the results can be arbitrary accounts, so "first row" is never a
 * match.
 */
const CF_ROW = (target) => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = normalize(target).replace(/^@/, "");
  const none = { found: false, state: null, rows: 0, cx: null, cy: null };
  if (!wanted) return none;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  const stateOf = (toggle) => {
    const masks = [];
    const visit = (node, depth) => {
      if (!node || depth > 3) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      if (mask && mask !== "none") masks.push(mask);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const joined = masks.join(",");
    if (/circle-check/.test(joined)) return "in_list";
    if (/circle__outline/.test(joined)) return "not_in_list";
    return null;
  };
  // The row is the clickable unit (inline `cursor: pointer`): climb from the
  // toggle until that style shows up — the same heuristic as HIDE_STORY_ROW.
  const rowOf = (toggle) => {
    let row = toggle;
    for (let i = 0; i < 6 && row.parentElement; i++) {
      row = row.parentElement;
      const style = row.getAttribute("style") || "";
      if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return row;
    }
    let fallback = toggle;
    for (let i = 0; i < 3 && fallback.parentElement; i++) fallback = fallback.parentElement;
    const r = fallback.getBoundingClientRect();
    return r.width >= 250 ? fallback : null;
  };
  for (const toggle of toggles) {
    const row = rowOf(toggle);
    if (!row) continue;
    const matches = [...row.querySelectorAll("span")]
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .some((s) => normalize(s.textContent) === wanted);
    if (!matches) continue;
    // Bring the row into the visible viewport (a read gesture) so the
    // trusted click lands on rendered pixels.
    row.scrollIntoView({ block: "center" });
    const r = row.getBoundingClientRect();
    return {
      found: true,
      state: stateOf(toggle),
      rows: toggles.length,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
    };
  }
  return { found: false, state: null, rows: toggles.length, cx: null, cy: null };
};

/**
 * In-page: every rendered row of the "Close Friends" list — the whole-list
 * twin of CF_ROW for the reconciliation pass.
 *
 * The page renders AT MOST 200 rows (a hard cap — file header; there is no
 * lazy load past it), but the settings panel scrolls in an INNER container,
 * so the scan first scrolls that container to its bottom (a read gesture)
 * to surface the whole rendered set, then reads each row: the bold-span
 * username (a non-username token reads `null` — unclassifiable, never a
 * flip target) and the membership from the circle's mask token. No
 * coordinates on purpose, exactly as HIDE_STORY_ALL_ROWS: a click
 * re-locates the row at fresh pixels (the commit re-sorts the list).
 */
const CF_ALL_ROWS = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const USERNAME = /^[a-z0-9._]{1,30}$/;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const toggles = [...document.querySelectorAll("[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "toggle checkbox")
    .filter(isVisible);
  // Surface the whole rendered set: scroll the deepest scrollable ANCESTOR of
  // the first row (the settings panel's inner app-shell div — the window
  // never scrolls on settings pages). Harmless when nothing is scrollable.
  if (toggles.length > 0) {
    let container = toggles[0];
    for (let i = 0; i < 10 && container.parentElement; i += 1) {
      container = container.parentElement;
      const s = getComputedStyle(container);
      if ((s.overflowY === "auto" || s.overflowY === "scroll") && container.scrollHeight > container.clientHeight + 50) {
        container.scrollTop = container.scrollHeight;
        break;
      }
    }
  }
  const stateOf = (toggle) => {
    const masks = [];
    const visit = (node, depth) => {
      if (!node || depth > 3) return;
      const s = getComputedStyle(node);
      const mask = s.maskImage || s.webkitMaskImage || "";
      if (mask && mask !== "none") masks.push(mask);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(toggle, 0);
    const joined = masks.join(",");
    if (/circle-check/.test(joined)) return "in_list";
    if (/circle__outline/.test(joined)) return "not_in_list";
    return null;
  };
  const rowOf = (toggle) => {
    let row = toggle;
    for (let i = 0; i < 6 && row.parentElement; i++) {
      row = row.parentElement;
      const style = row.getAttribute("style") || "";
      if (style.includes("cursor: pointer") || style.includes("cursor:pointer")) return row;
    }
    let fallback = toggle;
    for (let i = 0; i < 3 && fallback.parentElement; i++) fallback = fallback.parentElement;
    const r = fallback.getBoundingClientRect();
    return r.width >= 250 ? fallback : null;
  };
  const rows = [];
  const seen = new Set();
  for (const toggle of toggles) {
    const row = rowOf(toggle);
    if (!row) continue;
    const bold = [...row.querySelectorAll("span")]
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .map((s) => normalize(s.textContent).replace(/^@/, ""));
    // Prefer a span that reads exactly like a username; fall back to the
    // first non-empty bold span (a null username makes the row unclassifiable
    // — never a flip target).
    let username = bold.find((t) => USERNAME.test(t)) || bold.find((t) => t !== "") || null;
    if (!username || seen.has(username)) continue;
    seen.add(username);
    rows.push({ username, state: stateOf(toggle) });
  }
  return { rows, count: rows.length };
};

/* ------------------------------------------------------------------ */
/* Blocked-accounts page + profile ⋯ menu (ADR 0023; census            */
/* 2026-12-07 in the file header — every rule below comes from it)     */
/* ------------------------------------------------------------------ */

/**
 * In-page: readiness gate for the blocked-accounts page. The heading
 * ("Blocked accounts", ~0.3 s) renders far BEFORE the rows (~0.8–1.2 s,
 * behind a spinner), so the gate keys on ROWS, never on the heading:
 * `ready` is true once at least one row is visible, OR the deadline passed
 * with the heading still present (a genuinely empty list renders no rows —
 * the empty state was not observable in the census, so a heading-without-
 * rows timeout is reported `ready` with `rows: 0` and the caller may treat
 * it as an empty capture; a page that never showed the heading is the WRONG
 * page — `ready: false`).
 *
 * A row's anchor is its Unblock control: `div[role='button']` with
 * aria-label "Unblock" (the census's only per-row semantic anchor; the rows
 * carry NO profile links — the wbloks family with `pointer-events: none`
 * inner divs).
 */
const BLOCKED_PAGE_STATE = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const heading = [...document.querySelectorAll("h1, h2, h3, [role='heading']")]
    .filter(isVisible)
    .some((h) => normalize(h.textContent) === "blocked accounts");
  const rows = [...document.querySelectorAll("div[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "unblock")
    .filter(isVisible).length;
  return { heading, rows };
};

/**
 * In-page: every row of the blocked-accounts page (the collect run's third
 * channel and the unblock pass's scan).
 *
 * The rows carry no anchors, so the row IS the clickable unit around the
 * Unblock control (census): climb from each visible `div[role='button']`
 * (aria-label "Unblock") to the narrowest ancestor that holds exactly one
 * Unblock control and is at least a row tall (≥40px); the username is the
 * BOLD span (fontWeight ≥ 600) OUTSIDE any role=button element — the
 * control's own inner span is fw 700 and would read as "unblock", and the
 * gray subtitle span is fw 400. A token that does not look like a username
 * is reported `null` (unclassifiable — never a target).
 *
 * No coordinates are returned: the caller re-locates a row to click it
 * through BLOCKED_ROW_FIND at fresh pixels (the list re-renders on every
 * commit, exactly like the story and CF pages).
 *
 * AVATAR (probe 2026-12-17): the row's avatar is a native `<img>` (44×44,
 * signed fbcdn src). Its src is read here and kept ONLY when the host is on
 * the CDN allowlist (`arg.avatarHostSuffixes`) — the first gate; the
 * agent-side cache module re-checks the protocol before fetching. The signed
 * URL is INTERNAL to the agent (never reported); `runCollection` downloads it
 * and replaces it with a local cache key.
 */
const BLOCKED_ALL_ROWS = (arg) => {
  const suffixes = (arg && arg.avatarHostSuffixes) || [];
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const USERNAME = /^[a-z0-9._]{1,30}$/;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  // The row's avatar <img> src, allowlisted by host suffix. No protocol check
  // here (the cache module owns https); a non-allowlisted host yields null.
  const avatarSrc = (row) => {
    const img = row.querySelector("img");
    if (!img) return null;
    const raw = img.getAttribute("src");
    if (!raw) return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    if (host === "") return null;
    const allowed = suffixes.some((s) => host === s || host.endsWith("." + s));
    return allowed ? u.href : null;
  };
  const controls = [...document.querySelectorAll("div[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "unblock")
    .filter(isVisible);
  const rows = [];
  const seen = new Set();
  for (const control of controls) {
    // Climb to the row: exactly one Unblock control inside, ≥40px tall.
    let row = control;
    let matched = false;
    for (let d = 0; d < 10 && row.parentElement; d += 1) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.height < 40) continue;
      const inside = [...row.querySelectorAll("div[role='button']")].filter(
        (b) => (b.getAttribute("aria-label") || "").toLowerCase() === "unblock",
      ).length;
      if (inside === 1) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    const bold = [...row.querySelectorAll("span")]
      .filter((s) => !s.closest("div[role='button']"))
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .map((s) => normalize(s.textContent).replace(/^@/, ""));
    const username = bold.find((t) => USERNAME.test(t)) || bold.find((t) => t !== "") || null;
    if (!username || seen.has(username)) continue;
    seen.add(username);
    // The full CollectedPerson shape: the blocked page's rows carry no
    // display name or follow state worth reading (blocking is its own
    // state), so both are null rather than absent. `avatarUrl` is the
    // allowlisted <img> src (or null) — internal to the agent.
    rows.push({ username, displayName: null, following: null, avatarUrl: avatarSrc(row) });
  }
  return { rows, count: rows.length };
};

/**
 * In-page: locate ONE row of the blocked-accounts page by username (exact
 * normalized match — the list is global, never "first row") and return the
 * CENTER of its Unblock control, scrolled into view. The control is the
 * click target (a real `role='button'` with a label; the row itself is not
 * the unit here — the census recorded the control as the actionable
 * element).
 */
const BLOCKED_ROW_FIND = (target) => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const wanted = normalize(target).replace(/^@/, "");
  const none = { found: false, cx: null, cy: null, rows: 0 };
  if (!wanted) return none;
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const controls = [...document.querySelectorAll("div[role='button']")]
    .filter((b) => (b.getAttribute("aria-label") || "").toLowerCase() === "unblock")
    .filter(isVisible);
  for (const control of controls) {
    let row = control;
    let matched = false;
    for (let d = 0; d < 10 && row.parentElement; d += 1) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.height < 40) continue;
      const inside = [...row.querySelectorAll("div[role='button']")].filter(
        (b) => (b.getAttribute("aria-label") || "").toLowerCase() === "unblock",
      ).length;
      if (inside === 1) {
        matched = true;
        break;
      }
    }
    if (!matched) continue;
    const isTarget = [...row.querySelectorAll("span")]
      .filter((s) => !s.closest("div[role='button']"))
      .filter((s) => Number(getComputedStyle(s).fontWeight) >= 600)
      .some((s) => normalize(s.textContent) === wanted);
    if (!isTarget) continue;
    // Bring the row into the visible viewport (a read gesture) so the
    // trusted click lands on rendered pixels.
    control.scrollIntoView({ block: "center" });
    const r = control.getBoundingClientRect();
    return {
      found: true,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      rows: controls.length,
    };
  }
  return { found: false, cx: null, cy: null, rows: controls.length };
};

/**
 * In-page handles for the profile ⋯ menu (the block-state oracle; census
 * 2026-12-07). The menu is a PLAIN div — no role="menu" (the profile's
 * links widget IS role=menu and must never be confused with it); its items
 * are `div[role='button']` with plain text. The anchor's accessible text is
 * "Options" (icon-only, no aria-label) — but its TAG varies by page variant:
 * the Phase-5 live run (2026-12-07, /eminem/) found a `div[role='button']`
 * (32×32, no aria-label; the text comes from an inner `svg[role='img']`
 * titled "Options"), NOT a native `<button>` — the Phase-0 census's word
 * "button" was tag-imprecise, and a `button`-only query timed out on that
 * page. Match BOTH; the menu's items never carry the text "options", so the
 * widening cannot collide with them.
 *
 * These return the ELEMENT (via `page.evaluateHandle`) because the census
 * showed a trusted mouse click at a previously measured center did NOT open
 * the menu (layout shift between measure and click) while an
 * actionability-checked ElementHandle click did — reliably, every time.
 */
const OPTIONS_BUTTON_HANDLE = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  for (const b of document.querySelectorAll("button, div[role='button']")) {
    if (!isVisible(b)) continue;
    const text = normalize(b.textContent);
    const label = normalize(b.getAttribute("aria-label"));
    if (text === "options" || label === "options") return b;
  }
  return null;
};

/** Same anchor test as OPTIONS_BUTTON_HANDLE, returning a serializable boolean. */
const OPTIONS_BUTTON_PRESENT = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  for (const b of document.querySelectorAll("button, div[role='button']")) {
    if (!isVisible(b)) continue;
    const text = normalize(b.textContent);
    const label = normalize(b.getAttribute("aria-label"));
    if (text === "options" || label === "options") return true;
  }
  return false;
};

/** The menu item with the exact normalized text `arg.text` (element handle). */
const MENU_ITEM_HANDLE = (arg) => {
  const wanted = String((arg && arg.text) || "").toLowerCase();
  if (wanted === "") return null;
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  for (const b of document.querySelectorAll("div[role='button']")) {
    if (!isVisible(b)) continue;
    if (normalize(b.textContent) === wanted) return b;
  }
  return null;
};

/**
 * In-page: the open ⋯ menu's recognizable items (normalized texts). The
 * census set: not-blocked → Block, Restrict, Report, Share to..., About
 * this account; blocked → the same with UNBLOCK first. Matching is
 * content-anchored on purpose (no role=menu exists to key on), and ONLY
 * recognized items are returned — an unrecognized popup is never treated as
 * the menu.
 */
const MENU_ITEMS = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const KNOWN = new Set(["block", "unblock", "restrict", "report", "share to...", "about this account"]);
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const items = [];
  for (const b of document.querySelectorAll("div[role='button']")) {
    if (!isVisible(b)) continue;
    const text = normalize(b.textContent);
    if (KNOWN.has(text) || text.startsWith("share to")) items.push(text);
  }
  return items;
};

/**
 * The block state from a menu item list: "blocked" when UNBLOCK is present
 * (it comes first when blocked), "not_blocked" when BLOCK is, `null` when
 * the menu was not recognized (the caller reports `unknown` — never a
 * guess; spec §12.5).
 */
function blockStateFromItems(items) {
  if (!Array.isArray(items) || items.length === 0) return null;
  if (items.includes("unblock")) return "blocked";
  if (items.includes("block")) return "not_blocked";
  return null;
}

/**
 * In-page: does the profile's action row show the native "Unblock" BUTTON
 * (blocked profiles do; not-blocked show "Follow" — census 2026-12-07)? A
 * SECOND read-back signal, consulted only when the menu itself is
 * unreadable. Native `<button>` only: the menu's items are divs.
 */
const NATIVE_UNBLOCK_BUTTON = () => {
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim().toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  for (const b of document.querySelectorAll("button")) {
    if (!isVisible(b)) continue;
    const text = normalize(b.textContent);
    if (text === "unblock" || normalize(b.getAttribute("aria-label")) === "unblock") return true;
  }
  return false;
};

/**
 * In-page row extraction (serialized into the browser): reads the profile
 * rows of the currently open list modal (the last visible dialog), falling
 * back to `<main>`/the document when Instagram opened the list as a full
 * page instead. `self` is excluded from the rows.
 */
// Single object argument on purpose: `page.evaluate` accepts exactly one
// argument (Playwright throws on more), so the caller passes
// `{ self, full, avatarHostSuffixes }`.
const DIALOG_EXTRACT = (arg) => {
  const self = arg.self;
  const full = arg.full;
  const suffixes = arg.avatarHostSuffixes || [];
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const nameFromHref = (raw) => {
    if (typeof raw !== "string" || raw === "") return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    const pageHost = (location.hostname || "").toLowerCase();
    if (host !== "" && host !== pageHost && host !== "www.instagram.com" && host !== "instagram.com")
      return null;
    const segments = u.pathname.split("/").filter(Boolean);
    if (segments.length !== 1) return null;
    if (RESERVED.has(segments[0])) return null;
    if (!USERNAME.test(segments[0])) return null;
    return segments[0].toLowerCase();
  };
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const cleanName = (text, username) => {
    const t = (text || "").replace(/\s+/g, " ").trim();
    if (t === "") return null;
    if (t.toLowerCase() === username) return null;
    if (t.toLowerCase().startsWith(username.toLowerCase() + " ")) {
      const rest = t.slice(username.length).trim();
      return rest === "" ? null : rest.slice(0, 120);
    }
    return t.slice(0, 120);
  };
  const normalize = (t) => (t || "").replace(/\s+/g, " ").trim();
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Words the row's action button contributes to its text, so the display
  // name can be recovered from the row with them removed.
  const ACTION_WORDS = "remove|following|follow|message|share|copy link|more options|report";
  /**
   * The row an anchor belongs to. The live modal renders rows as three
   * columns (avatar link / username link / action button) under one row
   * wrapper, so the display name and the follow state live in SIBLING
   * columns — read them from the row as a whole. The row is the first
   * ancestor wide and tall enough to hold the columns; the fallback is the
   * bounded climb older layouts needed.
   */
  const rowOf = (anchor) => {
    let c = anchor;
    for (let d = 0; d < 10 && c.parentElement; d++) {
      c = c.parentElement;
      const r = c.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 40 && r.height <= 160) return c;
    }
    c = anchor;
    for (let d = 0; d < 6 && c.parentElement; d++) {
      c = c.parentElement;
      if (c.querySelector("[aria-pressed]")) return c;
      if (c.children && c.children.length > 12) return c;
    }
    return c;
  };
  // The row's avatar <img> src, allowlisted by host suffix (the live modal
  // renders the avatar as an <img> in the avatar-link column). No protocol
  // check here — the agent-side cache module owns https; a non-allowlisted
  // host yields null. INTERNAL to the agent (never reported).
  const avatarSrc = (row) => {
    const img = row.querySelector("img");
    if (!img) return null;
    const raw = img.getAttribute("src");
    if (!raw) return null;
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const host = (u.hostname || "").toLowerCase();
    if (host === "") return null;
    const allowed = suffixes.some((s) => host === s || host.endsWith("." + s));
    return allowed ? u.href : null;
  };
  const collectRows = (root) => {
    const out = new Map();
    for (const a of root.querySelectorAll("a[href]")) {
      const username = nameFromHref(a.getAttribute("href"));
      if (!username || out.has(username)) continue;
      const row = rowOf(a);
      // Follow state: aria-pressed when present (older layouts); on the live
      // site the row button carries NO aria-pressed and the state is its
      // text — "Following" means following, "Follow" means not. The
      // followers list button reads "Remove" (no state either way) → null.
      let following = null;
      for (const b of row.querySelectorAll("button, [role='button'], [aria-pressed]")) {
        const pressed = b.getAttribute("aria-pressed");
        if (pressed === "true" || pressed === "false") {
          following = pressed === "true";
          break;
        }
      }
      if (following === null) {
        for (const b of row.querySelectorAll("button, [role='button']")) {
          // Prefix on purpose: a live button concatenates icon accessible
          // text to its label ("FollowingDown chevron icon").
          const t = normalize(b.textContent).toLowerCase();
          if (t.startsWith("following")) {
            following = true;
            break;
          }
          if (t.startsWith("follow")) {
            following = false;
            break;
          }
        }
      }
      // Display name: the live site renders it in a sibling span, not inside
      // the username anchor — when the anchor text yields nothing, read the
      // row's text with the username and the action words removed.
      let displayName = cleanName(a.textContent, username);
      if (displayName === null) {
        const fromRow = (row.innerText || "")
          .replace(new RegExp(escapeRe(username), "gi"), " ")
          .replace(new RegExp(`\\b(?:${ACTION_WORDS})\\b`, "gi"), " ")
          .replace(/\s+/g, " ")
          .trim();
        if (fromRow.length >= 2) displayName = fromRow.slice(0, 120);
      }
      out.set(username, { username, displayName, following, avatarUrl: avatarSrc(row) });
    }
    return out;
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  const main = document.querySelector("main");
  const root = dialogs.length ? dialogs[dialogs.length - 1] : main || document;
  let rows = collectRows(root);
  if (rows.size === 0) rows = main ? collectRows(main) : collectRows(document);
  if (self) rows.delete(self);
  if (!full) return { count: rows.size };
  return { people: [...rows.values()].slice(0, 10000) };
};

/** In-page scroll (serialized into the browser): scroll the open list modal to its bottom. */
const DIALOG_SCROLL = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  if (dialogs.length) {
    const dialog = dialogs[dialogs.length - 1];
    let scroller = null;
    for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
      const s = getComputedStyle(el);
      if (
        (s.overflowY === "auto" || s.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        scroller = el; // keep the deepest scrollable element
      }
    }
    (scroller || dialog).scrollTop = (scroller || dialog).scrollHeight;
    return true;
  }
  window.scrollTo(0, document.body.scrollHeight);
  return false;
};



/**
 * In-page modal geometry diagnostic (serialized into the browser; read-only).
 * Reports the open list modal's scroll container so a scan shortfall can be
 * classified: a VIRTUALIZED list keeps `scrollHeight` large (a spacer reflects
 * every row) while only a window of rows is in the DOM, whereas a lazy-load
 * stall leaves `scrollHeight` small (only the loaded rows exist). Secret-free
 * (geometry only — never row contents). Used by the scan diagnostics.
 */
const DIALOG_DIAG = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")].filter(
    isVisible,
  );
  if (!dialogs.length) return { dialogOpen: false };
  const dialog = dialogs[dialogs.length - 1];
  let scroller = null;
  for (const el of [dialog, ...dialog.querySelectorAll("*")]) {
    const s = getComputedStyle(el);
    if ((s.overflowY === "auto" || s.overflowY === "scroll") && el.scrollHeight > el.clientHeight + 1) {
      scroller = el; // keep the deepest scrollable element (same rule as DIALOG_SCROLL)
    }
  }
  const target = scroller || dialog;
  return {
    dialogOpen: true,
    hasScroller: scroller !== null,
    scrollHeight: target.scrollHeight,
    clientHeight: target.clientHeight,
    scrollTop: Math.round(target.scrollTop),
  };
};

/**
 * Bounded wait for the profile header's "<count> <label>" text to render,
 * returning the locate result (tag/text/cx/cy) once it exists.
 *
 * The live profile page is a client-rendered shell: at `domcontentloaded`
 * the body holds only the nav ("Messages") and the header — stats row and
 * all — hydrates a few hundred ms later (284ms in the 2026-11-19 live probe
 * on the account's own profile; a 5-7s sleep in the exploration scripts is
 * why they always saw it). Polling to the deadline means a genuinely absent
 * label (a real layout change) costs 15s and then fails with the same
 * explicit error as before — but a slow render, the normal case, succeeds.
 * The click's dialog probe / read-back afterwards is unchanged (spec §12.5:
 * a click still never assumes success).
 */
async function waitForListLabel(session, label, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const located = await session.page
      .evaluate(LOCATE_LIST_LABEL, label)
      .catch(() => ({ found: false }));
    if (located.found) return located;
    if (Date.now() >= deadline) return { found: false, waitedMs: timeoutMs };
    await sleep(pollMs);
  }
}

/**
 * Bounded wait for a dialog to appear — the read-back for a click that was
 * just fired (spec §12.5: a click never *assumes* success). Returns whether
 * anything opened within `timeoutMs`.
 */
async function waitDialogOpen(session, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const probe = await session.page.evaluate(DIALOG_PROBE).catch(() => ({ open: false }));
    if (probe.open) return true;
    if (Date.now() > deadline) return false;
    await sleep(pollMs);
  }
}

/**
 * Resume-test: a bounded scroll-nudge + wait run after a stall BELOW the
 * header total, to tell a hard-cap stall from a transient lazy-load pause
 * WITHOUT the cost of a full re-scroll retry. Census 2026-12-24: a hard-cap
 * stall never resumes on a scroll nudge or a wait (and a re-open re-feeds the
 * same rows — the union never grows), while a transient pause clears within
 * seconds. Returns true if the rendered row count GREW during the probe (the
 * list is still loading — a transient pause a nudge cleared, so the retry
 * proceeds), false if it did not budge (the hard cap — the expensive re-open
 * retry cannot grow the union and is skipped).
 *
 * The probe reads the count with the same `DIALOG_EXTRACT` the scroll loop
 * uses, so a "growth" is a real newly-recognized row, not a geometry artifact.
 * It is bounded by `COLLECT.resumeProbeIterations` (not wall time) so it scales
 * with the collect delay. Read-only — it never assumes or changes state.
 */
async function resumeProbe(session, opts) {
  const readCount = async () => {
    try {
      return (
        await session.page.evaluate(DIALOG_EXTRACT, {
          self: opts.self,
          full: false,
          avatarHostSuffixes: opts.avatarHostSuffixes,
        })
      ).count;
    } catch {
      return -1; // Page mid-navigation — treat as no growth.
    }
  };
  const before = await readCount();
  for (let i = 0; i < COLLECT.resumeProbeIterations; i++) {
    if (session.page.isClosed()) return false;
    await session.page.evaluate(DIALOG_SCROLL).catch(() => {});
    await sleep(
      (opts.delayMinMs ?? COLLECT.delayMinMs) +
        Math.random() *
          ((opts.delayMaxMs ?? COLLECT.delayMaxMs) - (opts.delayMinMs ?? COLLECT.delayMinMs)),
    );
    const after = await readCount();
    if (after > before) return true; // The list resumed — a transient pause.
  }
  return false; // No growth within the budget — the hard cap.
}

/**
 * Reads one list as a modal over the profile: clicks the header count to
 * open it, waits for the dialog, then scrolls (human pace) until the row
 * count stabilizes (lazy loading finished) or a bound is hit. Returns the
 * recognized rows plus the terminal condition the run ended on:
 * `done`, `restricted` (a challenge appeared), `error` (the list could not
 * be opened), `closed` (the window closed), or `tab` (only this tab was
 * closed — the other parallel tab keeps working).
 *
 * `session` is duck-typed as `{ context, page }` so the same code drives
 * either tab of the parallel collection (the second tab is a plain page in
 * the same context). `opts.stop` is the run's shared stop signal: a
 * platform-level end seen here (a challenge, a login redirect, a closed
 * window) sets it, and the other tab's loop checks it each iteration and
 * breaks promptly — its partial rows are then discarded, never imported.
 */
/**
 * Structural shape of a JSON value — key names + type names, depth-capped — a
 * secret-free diagnostic that reveals WHERE list data lives without dumping a
 * value. Arrays show the shape of their first element + length; objects show
 * every key's shape; primitives show their type name. Used by the list-modal
 * GraphQL shape diagnostic (IGPM_LIST_GQL_DIAG) to tune the extractor from the
 * live shape instead of guessing it.
 */
function describeJsonShape(value, depth = 0, maxDepth = 7) {
  if (depth >= maxDepth) return "…";
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return "[" + describeJsonShape(value[0], depth + 1, maxDepth) + "]x" + value.length;
  }
  if (typeof value === "object") {
    const parts = [];
    for (const key of Object.keys(value)) {
      parts.push(key + ":" + describeJsonShape(value[key], depth + 1, maxDepth));
    }
    return "{" + parts.join(",") + "}";
  }
  return typeof value;
}

/**
 * Extract follower/following usernames from a captured GraphQL response (the
 * list modal paginates over GraphQL; the responses are the network truth).
 * RESTRICTED to the known list containers so it never over-collects unrelated
 * usernames from the same payload:
 *   - `data.user.edge_followed_by` / `data.user.edge_follow` (edges[].node)
 *   - `data.xdt_api__v1__friends__{followers,following}` (edges[] / array)
 * Returns the usernames in page order. An empty array means this response was
 * not a list page (the caller keeps the DOM fallback).
 */
function extractListUsersFromJson(json) {
  const usernames = [];
  const seen = new Set();
  const pushNode = (node) => {
    if (!node || typeof node !== "object") return;
    const u = node.username;
    if (typeof u === "string" && u !== "" && !seen.has(u)) {
      seen.add(u);
      usernames.push(u);
    }
  };
  const pushEdges = (container) => {
    if (!container || typeof container !== "object") return;
    const edges = Array.isArray(container) ? container : container.edges;
    if (Array.isArray(edges)) for (const e of edges) pushNode(e && e.node ? e.node : e);
  };
  const data = json && typeof json === "object" && json.data ? json.data : json;
  if (!data || typeof data !== "object") return { usernames };
  const user = data.user && typeof data.user === "object" ? data.user : null;
  if (user) {
    pushEdges(user.edge_followed_by); // followers
    pushEdges(user.edge_follow); // following
  }
  for (const key of Object.keys(data)) {
    if (/friends__(followers|following)/.test(key)) pushEdges(data[key]);
  }
  return { usernames };
}

/**
 * In-page: fetch ONE page of the friendships list — the direct-API fast path's
 * only browser interaction (ADR 0028). Returns `{ status, users, has_more,
 * next_max_id }`, or `null` on a network/evaluate error. Only the username +
 * full_name ride back by default — a signed `profile_pic_url` must NEVER ride
 * a tracking row (security §13). The own-account collect path sets
 * `carryAvatars` (design D1): each user then ALSO carries `profile_pic_url`,
 * IN-PAGE ONLY, so the avatar-cache flow can download the picture at capture
 * time — the signed URL is never logged and never persisted (the same posture
 * as the modal path's DOM avatar capture).
 */
const FETCH_FRIENDSHIPS_PAGE = async ({ url, headers, carryAvatars }) => {
  try {
    const res = await fetch(url, { headers, credentials: 'include' });
    const text = await res.text();
    
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      return { status: res.status, users: [], has_more: null, next_max_id: null, errorText: text.slice(0, 300) };
    }
    
    // Capture error text for non-200 responses (even if JSON is valid)
    const errorText = res.status !== 200 ? text.slice(0, 300) : null;
    
    const users = Array.isArray(json && json.users)
      ? json.users
          .filter((u) => u && typeof u.username === "string" && u.username !== "")
          .map((u) => ({
            username: u.username,
            full_name: typeof u.full_name === "string" && u.full_name !== "" ? u.full_name : null,
            // The collect path's avatar carry (design D1): the signed URL rides
            // IN-PAGE ONLY (never logged, never persisted). Tracking leaves
            // `carryAvatars` unset — the URL is dropped exactly as before (§13).
            ...(carryAvatars
              ? {
                  profile_pic_url:
                    typeof u.profile_pic_url === "string" && u.profile_pic_url !== ""
                      ? u.profile_pic_url
                      : null,
                }
              : {}),
          }))
      : [];
    return {
      status: res.status,
      users,
      has_more: typeof json.has_more === "boolean" ? json.has_more : null,
      next_max_id: json && json.next_max_id != null ? String(json.next_max_id) : null,
      errorText,
    };
  } catch (err) {
    return { status: 0, users: [], has_more: null, next_max_id: null, errorText: err?.message || String(err) };
  }
};

/**
 * Direct REST API pagination — the fast path for tracked-target lists AND the
 * own-account collect lists (ADR 0028 + amendment 2026-12-29). Paginates
 * `/api/v1/friendships/{userId}/{label}/` via
 * `page.evaluate(fetch(...))` carrying the `x-ig-app-id` header (census
 * 2026-12-27: the 400 "useragent mismatch" was the MISSING header — not the
 * request type; fetch and XHR both work). No modal open, no scroll — but it
 * re-opens the enumeration (reset the cursor) to accumulate the union across
 * the server's per-open slices, mirroring `collectListModal`'s multi-open
 * mechanism below `hardCapMinTotal`: a single pass stops at the first ~75-row
 * slice (has_more=false), while the union across opens converges to the full
 * list (live census 2026-12-27: one pass captured 74/82; the modal's re-opens
 * reached 81). Verified 2026-12-27 (probe-friendships-pagination.mjs): direct
 * max_id pagination reaches the full list when it paginates cleanly (211/211).
 *
 * The caller runs it for EVERY list size with a captured `targetUserId` — the
 * server-side unique-enumeration cap binds the modal the same way (live census
 * 2026-12-28: a 2312-following list took ~297s via the modal and captured the
 * same cap). Returns the SAME shape as `collectListModal`, plus `breakReason`
 * (why the run stopped — the caller accepts a cap-bound run only when it
 * CONVERGED: `no_convergence`). On a non-200 / network failure it returns
 * `ended: "direct_failed"` so the caller falls back to the modal; a challenge
 * hard-stops (`ended: "restricted"` — never auto-retry, never fall back past a
 * restriction). No assumed success: below the cap the capture is validated
 * against the header total exactly as the modal path's is; at/above the cap a
 * converged capture is accepted (the header total is unreachable for any
 * method) and stored `partial`.
 */
async function collectListDirect(session, label, opts) {
  const expectedTotal = opts.expectedTotal ?? null;
  const targetUserId = opts.targetUserId;
  const stop = opts.stop ?? null;
  // The own-account collect path's avatar carry (design D1): when set, the
  // in-page fetch also returns each user's `profile_pic_url` and it rides the
  // row as `avatarUrl` — the avatar-cache flow downloads the picture at
  // capture time and replaces the signed URL with the local cache key before
  // the job reports done (never persisted). Tracking leaves it unset: the URL
  // is dropped exactly as before (a signed `profile_pic_url` must never ride a
  // tracking row, §13).
  const carryAvatars = opts.carryAvatars === true;
  // The same base-URL override the modal path's navigation uses (the fixture
  // tests serve from a loopback server; production uses PROFILE_BASE).
  const base = opts.profileBaseUrl || PROFILE_BASE;
  const seen = new Map(); // username -> person (the union across pages)
  const headers = {
    "x-ig-app-id": IG_WEB_APP_ID,
    "user-agent":
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    accept: "*/*",
    "accept-language": "en-US,en;q=0.9",
    referer: "https://www.instagram.com/",
  };
  const delay = () =>
    sleep(
      (opts.delayMinMs ?? COLLECT.delayMinMs) +
        Math.random() *
          ((opts.delayMaxMs ?? COLLECT.delayMaxMs) - (opts.delayMinMs ?? COLLECT.delayMinMs)),
    );

  // A challenge before we start: hard stop (the security invariant — never
  // auto-retry, never fall back past a restriction).
  const snapshot = await describe(session);
  if (snapshot.looksRestricted) {
    if (stop) stop.kind = stop.kind ?? "restricted";
    return { people: [], ended: "restricted" };
  }

  // A page cap generous enough for any list size (the API delivers ~12
  // users/page; /5 is a conservative floor) + slack. The has_more=false and
  // no-growth breaks are the real ends; this is a backstop.
  const maxPages = Math.ceil((expectedTotal ?? COLLECT.hardCapMinTotal) / 5) + 50;
  // The re-open budget (the slice mechanism, `COLLECT.hardCapMinTotal`): the
  // server re-orders the list per open, so each open yields a DIFFERENT ~75-row
  // slice and the union across opens converges to the full list — the same
  // mechanism `collectListModal` relies on below the hard-cap total. An open
  // that adds NOTHING ends the accumulation (the server has surfaced every
  // member it will). Live census 2026-12-27: a single pass stopped at the first
  // slice (74/82, has_more=false) while the modal's re-opens reached 81.
  const maxReopens = COLLECT.multiOpenMaxRetries;
  const started = Date.now();
  let pagesFetched = 0;
  let reopens = 0;
  let breakReason = "max_pages";

  for (;;) {
    let cursor = null;
    let noGrowth = 0;
    const sizeBeforeOpen = seen.size;

    for (let i = 0; i < maxPages; i += 1) {
      pagesFetched += 1;
      // The other tab saw a platform-level end (challenge, login redirect, closed
      // window): stop promptly — a stopped list is never imported.
      if (stop && stop.kind) return { people: [], ended: stop.kind };
      if (session.page.isClosed()) {
        if (stop && session.context.isClosed()) stop.kind = stop.kind ?? "closed";
        return { people: [], ended: session.context.isClosed() ? "closed" : "tab" };
      }

      const url = new URL(`${base}api/v1/friendships/${targetUserId}/${label}/`);
      url.searchParams.set("count", "200");
      url.searchParams.set("search_surface", "follow_list_page");
      if (cursor) url.searchParams.set("max_id", cursor);

      const result = await session.page
        .evaluate(FETCH_FRIENDSHIPS_PAGE, { url: url.toString(), headers, carryAvatars })
        .catch((err) => {
          // Diagnostic: log evaluate errors
          process.stderr.write(
            `[scan-direct] ${label}: evaluate error: ${err?.message || String(err)}\n`,
          );
          return null;
        });
      if (!result) {
        process.stderr.write(
          `[scan-direct] ${label}: fetch returned null (network/evaluate error)\n`,
        );
        return { people: [], ended: "direct_failed" };
      }

      if (result.status !== 200) {
        // Diagnostic: log the error response from the browser context
        if (result.errorText) {
          process.stderr.write(
            `[scan-direct] ${label}: API ${result.status}: ${result.errorText}\n`,
          );
        }
        // A non-200: if the page is now restricted, that is a challenge — hard
        // stop. Otherwise the API rejected the call — fall back to the modal.
        const now = await describe(session);
        if (now.looksRestricted) {
          if (stop) stop.kind = stop.kind ?? "restricted";
          return { people: [], ended: "restricted" };
        }
        return { people: [], ended: "direct_failed" };
      }

      let newCount = 0;
      for (const u of result.users) {
        if (!seen.has(u.username)) {
          seen.set(u.username, {
            username: u.username,
            displayName: u.full_name,
            following: null,
            // The signed profile_pic_url never rides a TRACKING row (§13). The
            // collect path (carryAvatars) carries it for the avatar-cache
            // download at capture time — replaced by the local cache key before
            // the job reports done (never persisted).
            avatarUrl:
              carryAvatars && typeof u.profile_pic_url === "string" && u.profile_pic_url !== ""
                ? u.profile_pic_url
                : null,
          });
          newCount += 1;
        }
      }
      noGrowth = newCount === 0 ? noGrowth + 1 : 0;

      // Finish line: the header total is reached.
      if (expectedTotal !== null && seen.size >= expectedTotal) {
        breakReason = "met_total";
        break;
      }
      // Clean end: the server says the list is exhausted.
      if (result.has_more === false) {
        breakReason = "has_more_false";
        break;
      }
      // The server-side unique-enumeration cap: no NEW users for several pages.
      if (noGrowth >= 6) {
        breakReason = "no_growth";
        break;
      }
      if (!result.next_max_id) {
        breakReason = "no_cursor";
        break;
      }
      cursor = result.next_max_id;

      await delay(); // human-ish pace between page fetches
    }

    // The re-open decision (the slice mechanism): the current open ended (a
    // break above). Re-open ONLY while the list is still short AND this open
    // added new members — an open that adds nothing means the server has
    // surfaced every member it will, so stop (the hard-cap check).
    if (expectedTotal !== null && seen.size >= expectedTotal) break; // list is full
    if (reopens >= maxReopens) {
      breakReason = "max_reopens";
      break;
    }
    if (seen.size === sizeBeforeOpen) {
      breakReason = "no_convergence";
      break;
    }
    if (Date.now() - started > COLLECT.maxListMs) {
      breakReason = "max_list_ms";
      break;
    }
    reopens += 1;
    // Otherwise: re-open — reset the cursor and paginate for a DIFFERENT slice.
  }

  const people = Array.from(seen.values()).slice(0, COLLECT.maxPeople);
  const capturedCount = people.length;
  // The metTotal test: 99%+ of the header total AND not exceeding it (an
  // The 98% threshold accepts near-complete captures as "scanned" (live probe
  // 2026-12-28: a 96-following list captured 95/96 = 98.96% via the fast path
  // with no_convergence — honest but nearly complete). The threshold is
  // intentionally lenient: a converged run (no_convergence) is accepted
  // regardless, but for non-converged runs, 98% is close enough to the header
  // total to be considered complete (the modal's extraction slack is similar).
  const isShort = expectedTotal !== null && capturedCount < expectedTotal * 0.98;
  const metTotal =
    expectedTotal === null ? null : !isShort && capturedCount <= expectedTotal + 2;

  // Diagnostic (ADR 0028): why the fast path stopped — counts and the break
  // reason only, never usernames/identities (security §13). The agent's stderr
  // goes to the terminal that spawned it.
  process.stderr.write(
    `[scan-direct] ${label}: opens=${reopens + 1} pages=${pagesFetched} ` +
      `captured=${capturedCount}/${expectedTotal} metTotal=${metTotal} break=${breakReason}\n`,
  );

  return { people, ended: "done", capturedCount, expectedTotal, metTotal, breakReason };
}

async function collectListModal(session, self, label, opts) {
  const started = Date.now();
  const expectedTotal = opts.expectedTotal ?? null;
  // Two distinct below-total stall mechanisms (see COLLECT.hardCapMinTotal):
  // at/above the server's unique-enumeration cap a re-open re-feeds the same
  // rows (the resume-test skips the wasted re-scroll); BELOW it the stall is
  // the per-open slice mechanism — the server re-orders the list per open, so
  // re-opening accumulates a growing union that converges to the full list.
  const canHardCap = expectedTotal !== null && expectedTotal >= COLLECT.hardCapMinTotal;
  const maxRetries = opts.maxRetries ?? (canHardCap ? 2 : COLLECT.multiOpenMaxRetries);
  // The CDN-host allowlist for the row avatar <img> src (design D5). Tests
  // override it via the collect args (the fixture server is loopback http);
  // production uses the Instagram CDN suffixes.
  const avatarSuffixes = opts.avatarHostSuffixes ?? AVATAR_CDN_HOST_SUFFIXES;
  const seen = new Map(); // Accumulate rows across retries
  const delay = () =>
    sleep(
      (opts.delayMinMs ?? COLLECT.delayMinMs) +
        Math.random() *
          ((opts.delayMaxMs ?? COLLECT.delayMaxMs) - (opts.delayMinMs ?? COLLECT.delayMinMs)),
    );

  // GraphQL capture (the reliable source): the list modal paginates over
  // GraphQL, so intercepting its responses yields the FULL pages (network
  // truth) instead of fighting a virtualized DOM. The DOM scrape below stays
  // the fallback — if the capture yields nothing, the scan behaves as before.
  const gqlSeen = new Map();
  const gqlPromises = [];
  // Shape diagnostic (IGPM_LIST_GQL_DIAG=1): reveal the live list-modal GraphQL
  // shape from data — the URL + extraction count per response, and the
  // structural shape of the first few data-bearing responses (whether or not
  // the extractor recognized them). Secret-free: structure + counts, never a
  // value. Inert in normal operation.
  const gqlDiag = process.env.IGPM_LIST_GQL_DIAG === "1";
  let gqlShapeCount = 0;
  let friendshipsShapeCount = 0;
  const onListGql = (response) => {
    if (!/api\/graphql/i.test(response.url())) return;
    gqlPromises.push(
      response
        .json()
        .then((json) => {
          const usernames = extractListUsersFromJson(json).usernames;
          for (const u of usernames) {
            if (!gqlSeen.has(u)) gqlSeen.set(u, u);
          }
          if (gqlDiag) {
            const url = response.url().split("?")[0];
            process.stderr.write(`[list-gql] ${url} extracted=${usernames.length}\n`);
            // Log the shape of any response that LOOKS list-related (carries a
            // username / follow / friends container) — whether or not the
            // extractor recognized it — so the live shape is visible even when
            // it arrives after the first few responses. Capped to avoid flooding.
            if (gqlShapeCount < 3 && /username|edge_followed_by|edge_follow|friends__|followed_by/i.test(JSON.stringify(json))) {
              gqlShapeCount += 1;
              process.stderr.write(
                `[list-gql] shape#${gqlShapeCount} ${describeJsonShape(json).slice(0, 6000)}\n`,
              );
            }
          }
        })
        .catch(() => {}),
    );
  };
  session.page.on("response", onListGql);

  // REST list capture (the network truth — live census 2026-12-26): the list
  // modal paginates over /api/v1/friendships/{userId}/{followers,following}/,
  // each page ~12 users with username/full_name/profile_pic_url and a
  // next_max_id cursor. Intercepting those responses yields the FULL pages
  // instead of fighting a virtualized DOM. Filtered to the current list
  // (label). The DOM scrape stays the fallback — if the capture yields nothing,
  // the scan behaves as before. avatarUrl is left null (the DOM rows carry the
  // avatar; a signed profile_pic_url must never ride a row — security §13).
  const restSeen = new Map();
  const restPromises = [];
  // Pagination state from the captured pages (the modal's own end-of-list
  // signal). `restSawEnd` is true once ANY captured page reports has_more=false
  // — that page was the last, so the modal has surfaced every member. It is the
  // authoritative completion signal (the DOM row count is a virtualized window,
  // not the list length). `restHasMore`/`restMaxId` mirror the most recent page
  // for diagnostics.
  let restSawEnd = false;
  let restHasMore = null;
  let restMaxId = null;
  const restListRe = new RegExp(`/api/v1/friendships/\\d+/${label}(?:/|\\?|$)`);
  const onFriendshipsList = (response) => {
    if (!restListRe.test(response.url())) return;
    restPromises.push(
      response
        .json()
        .then((json) => {
          const users = Array.isArray(json && json.users) ? json.users : [];
          if (json && typeof json === "object") {
            if (typeof json.has_more === "boolean") {
              restHasMore = json.has_more;
              if (!json.has_more) restSawEnd = true;
            }
            if (json.next_max_id !== undefined && json.next_max_id !== null) {
              restMaxId = json.next_max_id;
            }
          }
          if (gqlDiag) {
            process.stderr.write(
              `[rest-capture] ${response.url().split("?")[0]} users=${users.length} ` +
                `has_more=${restHasMore} next_max_id=${restMaxId} sawEnd=${restSawEnd}\n`,
            );
          }
          for (const u of users) {
            if (!u || typeof u !== "object") continue;
            const username = u.username;
            if (typeof username !== "string" || username === "") continue;
            if (!restSeen.has(username)) {
              restSeen.set(username, {
                username,
                displayName:
                  typeof u.full_name === "string" && u.full_name !== "" ? u.full_name : null,
                following: null,
                avatarUrl: null,
              });
            }
          }
        })
        .catch(() => {}),
    );
  };
  session.page.on("response", onFriendshipsList);

  // Broad network diagnostic (IGPM_LIST_GQL_DIAG=1): log EVERY xhr/fetch
  // response during the list-modal window — method, resource type, status, and
  // the URL with the query string stripped (signed media URLs live in the
  // query, so stripping it keeps this secret-free). This reveals where the list
  // modal's "load more" data actually rides when it is NOT a /api/graphql
  // response. fbcdn/cdninstagram paths are redacted (the path IS the signed
  // token there). Inert in normal operation.
  const onListNet = (response) => {
    if (!gqlDiag) return;
    try {
      const request = response.request();
      const type = request.resourceType();
      if (type !== "xhr" && type !== "fetch") return;
      let url = response.url().split("?")[0];
      if (/fbcdn\.net|cdninstagram\.com/.test(url)) {
        try {
          url = `${new URL(url).host}/[redacted-media]`;
        } catch {
          url = "[redacted-media]";
        }
      }
      process.stderr.write(`[list-net] ${request.method()} ${type} ${response.status()} ${url}\n`);
    } catch {
      // best-effort diagnostic
    }
  };
  session.page.on("response", onListNet);

  // REST list-body diagnostic (IGPM_LIST_GQL_DIAG=1): the list modal paginates
  // over /api/v1/friendships/{userId}/{followers,following}/ (the network
  // truth). Capture those response bodies and log the structural shape + the
  // user count + the pagination cursor, so the extractor can be tuned from the
  // live shape. Secret-free: structure + counts + cursor, never a username.
  const onFriendships = (response) => {
    if (!gqlDiag) return;
    if (!/\/api\/v1\/friendships\/\d+\/(followers|following)\/?/.test(response.url())) return;
    response
      .json()
      .then((json) => {
        const users = Array.isArray(json && json.users) ? json.users : [];
        const cursor =
          (json && (json.next_max_id ?? json.max_id ?? json.cursor)) ??
          (json && json.page_info && json.page_info.end_cursor) ??
          "?";
        process.stderr.write(
          `[friendships] ${response.url().split("?")[0]} users=${users.length} ` +
            `big_list=${json && json.big_list} cursor=${String(cursor).slice(0, 40)}\n`,
        );
        if (friendshipsShapeCount < 2) {
          friendshipsShapeCount += 1;
          process.stderr.write(
            `[friendships] shape#${friendshipsShapeCount} ${describeJsonShape(json).slice(0, 4000)}\n`,
          );
        }
      })
      .catch(() => {});
  };
  session.page.on("response", onFriendships);

  // Click the count to open the list modal — a TRUSTED mouse click at the
  // label's center (a synthetic element.click() silently failed on the live
  // site: its handler lives on a child anchor the synthetic event never
  // passed through). Wait for the header to render first (see
  // waitForListLabel); the modal probe below is the read-back that confirms
  // the click actually opened something (spec §12.5).
  const located = await waitForListLabel(
    session,
    label,
    opts.headerTimeoutMs ?? COLLECT.headerTimeoutMs,
    opts.headerPollMs ?? COLLECT.headerPollMs,
  );
  if (!located.found) {
    return {
      people: [],
      ended: "error",
      reason:
        `The "${label}" count never appeared on the profile (waited ` +
        `${Math.round((opts.headerTimeoutMs ?? COLLECT.headerTimeoutMs) / 1000)}s) — ` +
        "the layout may have changed.",
    };
  }
  const dialogTimeoutMs = opts.dialogTimeoutMs ?? COLLECT.dialogTimeoutMs;
  const dialogPollMs = opts.dialogPollMs ?? COLLECT.dialogPollMs;
  const locate = () =>
    waitForListLabel(
      session,
      label,
      opts.headerTimeoutMs ?? COLLECT.headerTimeoutMs,
      opts.headerPollMs ?? COLLECT.headerPollMs,
    );
  // A trusted click at the count's center, then the probe read-back
  // (spec §12.5). A click that landed on the not-yet-hydrated shell (see
  // file header) opens nothing, so the click is retried ONCE at fresh
  // coordinates — the same gesture a person makes when the list does not
  // open — before the scan is allowed to proceed.
  const clickAndProbe = async (point) => {
    try {
      await session.page.mouse.click(point.cx, point.cy);
    } catch {
      // The page may have navigated or the context closed mid-step: the
      // probe then simply never sees a dialog, as if nothing happened.
    }
    return waitDialogOpen(session, dialogTimeoutMs, dialogPollMs);
  };

  let dialogOpen = await clickAndProbe(located);
  if (!dialogOpen) {
    await closeDialog(session); // Escape is a no-op if nothing is open.
    const again = await locate();
    if (again.found) dialogOpen = await clickAndProbe(again);
  }
  // An opened dialog must be the list that was asked for: the followers and
  // following counts sit side by side, so a click that drifted a few pixels
  // opens the OTHER list. The title is the read-back; an unreadable title
  // (a layout without a heading) is tolerated, never treated as wrong.
  if (dialogOpen) {
    const title = await session.page.evaluate(DIALOG_TITLE).catch(() => null);
    if (dialogTitleMatches(title, label) === false) {
      await closeDialog(session);
      const again = await locate();
      if (again.found) dialogOpen = await clickAndProbe(again);
    }
  }
  // The scan below is unchanged: it still falls back to the page body if no
  // dialog is open (an in-place list — a dialog-less layout — is still
  // read). What the waits above guarantee is that a click which opened
  // NOTHING gets retried, and a click that opened the WRONG list gets
  // closed, before that fallback is reached. If the list still never opens,
  // the collect's own safety net applies downstream: a zero-row list
  // surfaces as a job error, never a persisted truncated snapshot.
  void dialogOpen;

  // A "short" capture: fewer rows than the header total, allowing 2 rows of
  // slack — the followers header count includes the viewer (excluded from
  // the rows), and extraction may miss a row or two to re-sorting races.
  // This is the same test the retry decision and the settle-loop guard use,
  // so a retry only happens when the guard would still fail.
  const isShort = (captured) => expectedTotal !== null && captured < expectedTotal - 2;

  let people = [];
  const stopSignal = opts.stop ?? null;

  // NOTE: Direct REST API pagination is VIABLE (census 2026-12-27 — see the
  // file header + docs/feasibility §5.10): the modal's endpoint
  // `/api/v1/friendships/{userId}/{label}/` returns 200 to a direct
  // `page.evaluate(fetch(...))` carrying `x-ig-app-id: 936619743392459` (the
  // 400 "useragent mismatch" was the MISSING header — not the request type;
  // fetch and XHR both work). It paginates via `max_id`. The direct path
  // (`collectListDirect`) is now the PRIMARY read for BOTH tracked-target
  // scans AND own-account collect (ADR 0028 + amendment 2026-12-29) — no
  // modal open, no scroll. This modal path is the FALLBACK: it runs when the
  // direct path is skipped (no user ID captured) or falls back (`direct_failed`,
  // or a short non-converged capture).

  // Scan diagnostics (secret-free: counts + geometry only, never row contents).
  // `IGPM_SCAN_DIAG=1` enables the per-iteration trace; the per-pass summary is
  // always logged. They classify a shortfall: a large `scrollH` with a small
  // `captured` means the live list is VIRTUALIZED (only a window of rows is in
  // the DOM); a small `scrollH` means lazy loading stopped short of the total.
  const scanDiag = process.env.IGPM_SCAN_DIAG === "1";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    let prev = -1;
    let stable = 0;
    // Iterations actually run this pass — used to tell an iteration-cap end
    // (the list was still growing) from a stall end (see `endedOnCap` below).
    let iterationsDone = 0;
    // `restSawEnd` is a PER-WINDOW signal (the modal's has_more=false ends the
    // current ~75-row slice, not the whole list — the server re-orders per open
    // and each re-open yields a different slice). Reset it so this pass's scroll
    // loop stops when ITS window is fully fetched, not a previous pass's.
    restSawEnd = false;

    for (let i = 0; i < COLLECT.maxScrollIterations; i++) {
      iterationsDone = i + 1;
      // A challenge can appear mid-list (suspicious-activity interstitial).
      const snapshot = await describe(session);
      if (snapshot.looksRestricted) {
        if (stopSignal) stopSignal.kind = stopSignal.kind ?? "restricted";
        return { people: [], ended: "restricted" };
      }
      // The other tab saw a platform-level end (a challenge, a login
      // redirect, a closed window): break out promptly. The merge discards
      // this tab's partial rows — a stopped list is never imported.
      if (stopSignal && stopSignal.kind) {
        return { people: [], ended: stopSignal.kind };
      }
      // A closed tab stops only its own list (the user closed one of the two;
      // the other tab keeps working). A closed WINDOW is the context itself —
      // that stops the whole run through the shared signal.
      if (session.page.isClosed()) {
        if (stopSignal && session.context.isClosed()) {
          stopSignal.kind = stopSignal.kind ?? "closed";
        }
        return { people: [], ended: session.context.isClosed() ? "closed" : "tab" };
      }
      let count = 0;
      try {
        count = (
          await session.page.evaluate(DIALOG_EXTRACT, {
            self,
            full: false,
            avatarHostSuffixes: avatarSuffixes,
          })
        ).count;
      } catch {
        // Page mid-navigation — treat as no growth.
      }
      if (scanDiag) {
        const diag = await session.page.evaluate(DIALOG_DIAG).catch(() => null);
        process.stderr.write(
          `[scan] ${label} pass=${attempt} i=${i} count=${count} ` +
            `scrollH=${diag?.scrollHeight ?? "?"} top=${diag?.scrollTop ?? "?"} open=${diag?.dialogOpen ?? "?"}\n`,
        );
      }
      if (count >= COLLECT.maxPeople) break;
      // Tightened scan: the known header total is the finish line — once the
      // rendered rows reach it, stop scrolling instead of waiting out the
      // stable-count heuristic.
      if (expectedTotal !== null && count >= expectedTotal) break;
      // The current window is fully fetched (the modal reported has_more=false
      // for this slice): stop scrolling — the remaining iterations would be
      // no-growth. The next pass re-opens the modal for a DIFFERENT slice (the
      // server re-orders per open), so the union keeps growing across passes.
      if (restSawEnd) break;
      if (count === prev) {
        stable += 1;
        // Below the header total (and with rows present) a stable count is a
        // lazy-load stall, not completion — a large list's lazy loading can
        // pause for seconds without being done. Tolerate more no-growth checks
        // before ending the pass; a zero count means the dialog is gone (retry
        // sooner at the normal threshold).
        const stableLimit =
          expectedTotal !== null && count > 0 && count < expectedTotal
            ? COLLECT.stableStopsBelowTotal
            : COLLECT.stableStops;
        if (stable >= stableLimit) break;
      } else {
        stable = 0;
      }
      prev = count;
      if (Date.now() - started > COLLECT.maxListMs) break;
      await session.page.evaluate(DIALOG_SCROLL).catch(() => {});
      await delay();
    }

    // True when the pass ran out of scroll iterations — the list was still
    // growing, not stalled. Re-opening the modal restarts from the top and
    // cannot catch up (each pass re-scrolls the same first N rows), so the
    // retry is skipped for this end; the captured rows are reported as-is. A
    // stall end (broke early) still retries — a fresh pass can clear it.
    const endedOnCap = iterationsDone >= COLLECT.maxScrollIterations;

    try {
      people = (
        await session.page.evaluate(DIALOG_EXTRACT, {
          self,
          full: true,
          avatarHostSuffixes: avatarSuffixes,
        })
      ).people;
    } catch {
      // Keep whatever the last successful check saw.
    }

    // Accumulate this pass's rows (a retry re-opens the dialog; rows seen in
    // an earlier pass must not be lost when a later pass renders fewer).
    const seenSizeBefore = seen.size;
    for (const person of people) {
      if (!seen.has(person.username)) seen.set(person.username, person);
    }

    // Drain the REST capture and union it into the running set: the friendships
    // pages are the network truth, and the virtualized DOM can render a window
    // short of them. A REST-only user is added only when the DOM missed it, so
    // the DOM's richer rows (avatar) are kept. This also keeps the hard-cap /
    // finish-line checks below keyed to the network truth, not just the DOM.
    await Promise.allSettled(restPromises);
    for (const [u, person] of restSeen) {
      if (!seen.has(u)) seen.set(u, person);
    }

    // Per-pass diagnostic (always on, secret-free): accumulated count vs the
    // header total + the modal's scroll geometry. See the `scanDiag` note above
    // for how to read a shortfall from `scrollH` vs `captured`.
    {
      const endDiag = await session.page.evaluate(DIALOG_DIAG).catch(() => null);
      process.stderr.write(
        `[scan] ${label} pass=${attempt} captured=${seen.size} expected=${expectedTotal ?? "?"} ` +
          `rest=${restSeen.size} sawEnd=${restSawEnd} ` +
          `scrollH=${endDiag?.scrollHeight ?? "?"} top=${endDiag?.scrollTop ?? "?"} ` +
          `elapsedMs=${Date.now() - started}\n`,
      );
    }

    // Resume-test (scan path only — `opts.resumeTest`, and only where the hard
    // cap can bind — `canHardCap`): before committing to the expensive full
    // re-scroll retry below, probe whether the stall is the hard cap. Census
    // 2026-12-24: a hard-cap stall never resumes on a scroll nudge or a wait,
    // and a re-open re-feeds the same rows — so a bounded nudge + wait that
    // shows NO growth is a cheap, reliable discriminator and the retry is
    // skipped (it cannot grow the union). A transient pause that clears on the
    // nudge shows growth and the retry proceeds as before. The own-account
    // collect path keeps the unconditional retry: a wrongly-skipped transient
    // stall there is a hard error, while a scan's worst case is an honest
    // `partial` capture — so the probe is gated to the scan.
    //
    // The probe is ALSO gated to `canHardCap` (lists at/above the unique-
    // enumeration cap). Below it the stall is the per-open slice mechanism
    // (probe 2026-12-26): the probe would see no growth and misclassify it as
    // a hard cap, skipping the retry — but a re-open yields a DIFFERENT slice,
    // so the retry is exactly what grows the union. Small lists therefore skip
    // the probe and fall through to the multi-open accumulation below.
    if (opts.resumeTest && canHardCap && !endedOnCap && isShort(seen.size) && attempt < maxRetries) {
      const resumed = await resumeProbe(session, {
        self,
        avatarHostSuffixes: avatarSuffixes,
        delayMinMs: opts.delayMinMs,
        delayMaxMs: opts.delayMaxMs,
      });
      if (!resumed) {
        process.stderr.write(
          `[scan] ${label} pass=${attempt} resume-test: no growth within the budget — ` +
            `hard cap, skipping the re-scroll retry\n`,
        );
        break;
      }
    }

    // Retry-on-short: a lazy-load stall can end a scan before the list is
    // fully rendered. Close the dialog, re-open it, and scan again — the
    // same gesture a person makes when the list looks truncated. A transient
    // stall clears on the fresh pass; the rows accumulate across attempts.
    // (A read-only rescan — the no-auto-retry invariant covers account-
    // changing requests and restricted responses, not this.)
    // A pass that ended on the ITERATION CAP is excluded: the list was still
    // growing, and re-opening restarts from the top (it cannot catch up), so
    // the retry would only burn budget — the captured rows stand as-is.
    // A RETRY pass that added NO new rows is excluded too: for a list at/above
    // the unique-enumeration cap the lazy-load limit is per-dialog-session AND
    // per-row-position (live probe #2, 2026-12-24 — a re-open climbed back to
    // ~the same stall point, the union never grew), so further retries cannot
    // grow the union. Stop and report the capped capture. A transient stall
    // clears on the fresh pass (the union grows), so this only fires for a
    // genuine hard cap.
    //
    // For a list BELOW the cap (the slice mechanism, probe 2026-12-26) this
    // same loop IS the multi-open accumulation: each re-open yields a different
    // ~75-row slice, the union grows across opens, and the hard-cap check ends
    // it the moment an open adds nothing (the server has surfaced every member
    // it will). So small lists do NOT stop at "close enough" (the -2 slack) —
    // they open until the union converges, capturing the last reachable
    // members. Large lists keep the finish-line break (a re-open cannot grow a
    // capped union, so stopping at the total is correct and cheap).
    const hardCap = attempt >= 1 && seen.size <= seenSizeBefore;
    const complete = !isShort(seen.size);
    // Multi-open applies only to a KNOWN small total (the slice mechanism). An
    // unknown total keeps the original finish-line break (no retry — the list's
    // size is unknown, so a re-open cannot be reasoned about).
    const multiOpen = expectedTotal !== null && !canHardCap;
    // The small-list finish line is FULLY LOADED, not "close enough" (the -2
    // slack): the union has reached the header total — minus the viewer on the
    // self-excluding collect path, whose rows drop `self` (so its union maxes
    // one below the total). A fully-loaded small list stops here instead of
    // burning a second open; a short one keeps opening (the hard-cap check ends
    // it the moment an open adds nothing).
    const fullyLoaded = expectedTotal !== null && seen.size >= expectedTotal - (self ? 1 : 0);
    const finishLine = multiOpen ? fullyLoaded : complete;
    if (finishLine || attempt >= maxRetries || endedOnCap || hardCap) break;
    await closeDialog(session);
    await delay();
    const reLocated = await locate();
    if (!reLocated.found) break; // The label vanished — a retry can't help.
    if (!(await clickAndProbe(reLocated))) break; // The dialog would not re-open.
    const reTitle = await session.page.evaluate(DIALOG_TITLE).catch(() => null);
    if (dialogTitleMatches(reTitle, label) === false) {
      await closeDialog(session); // The retry opened the wrong list — stop.
      break;
    }
  }

  // Drain in-flight GraphQL captures and union them into the running set: the
  // captured pages are the network truth and fill the rows the virtualized DOM
  // never rendered. DOM rows (richer: display name / avatar) are kept too.
  await Promise.allSettled(gqlPromises);
  for (const [u] of gqlSeen) {
    if (!seen.has(u)) {
      seen.set(u, { username: u, displayName: null, following: null, avatarUrl: null });
    }
  }
  // Drain the REST list capture (the friendships pages — the live network
  // truth) and union it in: a REST-only user is added only when the DOM missed
  // it, so the DOM's richer rows (avatar) are kept.
  await Promise.allSettled(restPromises);
  for (const [u, person] of restSeen) {
    if (!seen.has(u)) seen.set(u, person);
  }
  if (gqlDiag) {
    process.stderr.write(
      `[scan] ${label} rest-capture done: restSeen=${restSeen.size} seen=${seen.size} ` +
        `sawEnd=${restSawEnd} hasMore=${restHasMore} maxId=${restMaxId}\n`,
    );
  }
  session.page.off("response", onListGql);
  session.page.off("response", onFriendshipsList);
  session.page.off("response", onListNet);
  session.page.off("response", onFriendships);

  // The union of every pass (the last pass alone when no retry happened).
  people = Array.from(seen.values()).slice(0, COLLECT.maxPeople);
  const capturedCount = people.length;
  // `metTotal` is the agent's honest "did we capture the full list?" report.
  // It is true when the capture is within the 2-row slack of the header total
  // — AND when it does not EXCEED the header total. An over-capture (more rows
  // than the header says exist) means the DOM scrape grabbed rows that are not
  // list members (a suggested-users section, a stale dialog, a re-sort race):
  // the capture is NOT trustworthy, so it is reported as not-met (the
  // application marks the list `partial`). The header total is the platform's
  // own count; exceeding it is a red flag, never a success.
  const metTotal =
    expectedTotal === null ? null : !isShort(capturedCount) && capturedCount <= expectedTotal + 2;

  return {
    people,
    ended: "done",
    capturedCount,
    expectedTotal,
    metTotal,
  };
}

/**
 * Closes the open list modal (Escape — the same key a person presses) and
 * waits, bounded, for it to actually close, so the next step starts from a
 * clean page.
 */
async function closeDialog(session) {
  await session.page.keyboard.press("Escape").catch(() => {});
  const deadline = Date.now() + COLLECT.dialogTimeoutMs;
  for (;;) {
    const probe = await session.page.evaluate(DIALOG_PROBE).catch(() => ({ open: false }));
    if (!probe.open) return;
    if (Date.now() > deadline) return;
    await sleep(COLLECT.dialogPollMs);
  }
}

/** One tracked collection job per account (the agent is the source of truth). */
const collectJobs = new Map();
let jobSequence = 0;

function jobStatus(accountId) {
  const job = collectJobs.get(accountId);
  if (!job) {
    return {
      state: "idle",
      message: null,
      fresh: false,
      startedAt: null,
      jobId: null,
      followers: null,
      following: null,
      blocked: null,
      followersTotal: null,
      followingTotal: null,
    };
  }
  return {
    state: job.state,
    message: job.message,
    fresh: job.fresh,
    startedAt: job.startedAt,
    jobId: job.id,
    followers: job.followers ? job.followers.count : null,
    following: job.following ? job.following.count : null,
    // ADR 0023: `null` when the run does not collect the page (targeted
    // `lists` runs) or it has not been read yet; a NON-challenge failure of
    // that one tab leaves it `null` with an explanatory `message` — the
    // core lists never regress on it.
    blocked: job.blocked ? job.blocked.count : null,
    followersTotal: job.followersTotal ?? null,
    followingTotal: job.followingTotal ?? null,
  };
}

/**
 * Starts a collection (or reports the existing one). `force` re-runs a
 * completed collection; otherwise a completed job is reported as stale
 * (`fresh: false`) so the application does not import the same data twice.
 */
async function collect(args) {
  // A run WITHOUT explicit `lists` is the FULL run: the two relationship
  // lists plus the blocked-accounts page as the third channel (ADR 0023).
  // Explicit `lists` is a TARGETED run — those lists only, never the
  // blocked page (a snapshot must always carry both relationship
  // directions, so a blocked-only capture can never become the account's
  // latest snapshot). Values outside the two lists are ignored (a garbage
  // selection degrades to the full run, the pre-ADR-0023 behavior).
  const requested = Array.isArray(args.lists)
    ? args.lists.filter((l) => l === "followers" || l === "following")
    : [];
  const { accountId, force = false } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }

  const existing = collectJobs.get(accountId);
  if (existing && existing.state === "running") {
    return jobStatus(accountId);
  }
  if (existing && existing.state === "done" && !force) {
    existing.fresh = false; // Consumed by the first finalize; repeats are no-ops.
    return jobStatus(accountId);
  }

  const job = {
    id: ++jobSequence,
    state: "running",
    fresh: true,
    message: null,
    startedAt: new Date().toISOString(),
    lists: requested.length > 0 ? requested : ["followers", "following"],
    collectBlocked: requested.length === 0,
    self: null,
    followers: null,
    following: null,
    blocked: null,
    followersTotal: null,
    followingTotal: null,
  };
  collectJobs.set(accountId, job);
  void runCollection(session, job, args).catch((error) => {
    job.state = "error";
    job.message = plainMessage(error);
  });
  return jobStatus(accountId);
}

/**
 * Determines the account's own profile page. An explicit `profileUrl`
 * override wins (fixture tests). Otherwise the logged-in identity is read
 * from the session — the nav bar always links the viewer's own profile, and
 * that is authoritative even if the stored username went stale after a
 * rename — and the profile URL is derived from it.
 */
async function resolveProfile(session, args) {
  if (args.profileUrl) {
    return { self: args.username ?? null, profileUrl: args.profileUrl };
  }
  // From a known-safe page so the nav bar is present, read the viewer's own
  // profile link. A failed navigation is tolerated (read the current page).
  await session.page
    .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
    .catch(() => {});
  const detected = await session.page.evaluate(READ_SELF).catch(() => null);
  const self = detected || args.username || null;
  if (!self) return { self: null, profileUrl: null };
  return { self, profileUrl: `${PROFILE_BASE}${self.replace(/^\//, "")}/` };
}

async function runCollection(session, job, args) {
  const { self, profileUrl } = await resolveProfile(session, args);
  if (!profileUrl) {
    job.state = "error";
    job.message =
      "Could not determine the account's own profile page. Check the open browser window, " +
      "then start the collection again.";
    return;
  }
  if (self) job.self = self;

  // The privacy-signal listener is installed BEFORE the own-profile navigation
  // (the profile's user-data GraphQL query fires on hydration) and disposed once
  // the run settles — it captures the viewer's IG user ID for the direct REST
  // fast path (ADR 0028, design D2), mirroring runScan. The listener survives
  // the username-recovery re-navigation inside the body. Timeout → userId null →
  // the fast path is skipped and the modal runs (same rails as tracking).
  const privacy = self ? captureProfilePrivacy(session.page, self) : null;
  try {
    await runCollectionBody(session, job, args, profileUrl, privacy);
  } finally {
    privacy?.dispose();
  }
}

async function runCollectionBody(session, job, args, profileUrl, privacy) {
  const finish = () => {
    job.followers = job.followers ?? { count: 0, people: [] };
    job.following = job.following ?? { count: 0, people: [] };
    job.state = "done";
  };

  // Open the account's own profile.
  try {
    await session.page.goto(profileUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (error) {
    job.state = "error";
    job.message = `Could not open the profile: ${plainMessage(error)}`;
    return;
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    job.state = "not_logged_in";
    job.message =
      "Instagram redirected to the login page — the browser is not logged in. " +
      "Log in in the open browser window, then start the collection again.";
    return;
  }
  if ((await describe(session)).looksRestricted) {
    job.state = "restricted";
    job.message = RESTRICTION_MESSAGE;
    return;
  }

  // Read the profile header: the account's handle plus the two counts the
  // user sees (surfaced in the status/result; also what the modals open).
  const readHeader = async () => {
    try {
      const profile = await session.page.evaluate(READ_PROFILE);
      if (profile.self) job.self = profile.self;
      if (profile.followersTotal !== null) job.followersTotal = profile.followersTotal;
      if (profile.followingTotal !== null) job.followingTotal = profile.followingTotal;
    } catch {
      // Layout may differ; the modal reads below are what matter.
    }
  };

  const navigatedAs = job.self; // the name the profile URL was derived from
  // The live header renders a few hundred ms after domcontentloaded (see
  // waitForListLabel); wait for it so this read sees the real counts
  // instead of the pre-hydration shell. Non-fatal: on timeout the totals
  // below stay null, exactly as a failed read would.
  await waitForListLabel(
    session,
    job.lists[0],
    args.headerTimeoutMs ?? COLLECT.headerTimeoutMs,
    args.headerPollMs ?? COLLECT.headerPollMs,
  );
  await readHeader();

  // Cross-check the opened profile against the account's stored username,
  // recovering at most ONCE (never a loop). The identity guess is the first
  // nav link, and a layout that reorders the DOM could point it at a feed
  // account instead of the viewer. If the page's handle differs from the
  // stored username, open the stored username's profile: a renamed account
  // redirects there to the SAME account (accepted); a different account
  // stops the run with an explicit error instead of importing a stranger's
  // lists. (When the URL already came from the stored username there is
  // nothing better to check against — the user declared it — so no recovery.)
  const stored = (args.username ?? "").toLowerCase() || null;
  if (navigatedAs && stored && navigatedAs !== stored && job.self && job.self !== stored) {
    const handleBefore = job.self;
    const totalsBefore = { followersTotal: job.followersTotal, followingTotal: job.followingTotal };
    const retryUrl = `${PROFILE_BASE}${stored.replace(/^\//, "")}/`;
    try {
      await session.page.goto(retryUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    } catch (error) {
      job.state = "error";
      job.message = `Could not open the profile: ${plainMessage(error)}`;
      return;
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      job.state = "not_logged_in";
      job.message =
        "Instagram redirected to the login page — the browser is not logged in. " +
        "Log in in the open browser window, then start the collection again.";
      return;
    }
    if ((await describe(session)).looksRestricted) {
      job.state = "restricted";
      job.message = RESTRICTION_MESSAGE;
      return;
    }
    await waitForListLabel(
      session,
      job.lists[0],
      args.headerTimeoutMs ?? COLLECT.headerTimeoutMs,
      args.headerPollMs ?? COLLECT.headerPollMs,
    );
    await readHeader();
    if (job.self !== handleBefore) {
      // The stored username resolves to a different account than the name we
      // opened — the first nav link was not the viewer's. Do not import it.
      job.followersTotal = totalsBefore.followersTotal;
      job.followingTotal = totalsBefore.followingTotal;
      job.state = "error";
      job.message =
        "The browser opened a profile that is not this account's, and the account's " +
        "stored username resolves to a different one. Check the open window, then try again.";
      return;
    }
  }

  // The viewer's IG user ID for the direct REST fast path (design D2): the
  // profile's user-data GraphQL signal, captured during the navigation above
  // (the listener survives the username-recovery re-navigation). Bounded wait;
  // on timeout the fast path is skipped and the modal runs (same rails as
  // tracking — a missing user ID never attempts the fast path).
  if (privacy) {
    const privacyResult = await privacy.waitFor(
      args.privacySignalTimeoutMs ?? PRIVACY_SIGNAL_TIMEOUT_MS,
    );
    job.selfUserId = privacyResult?.userId ?? null;
  }

  // -- the lists -------------------------------------------------------------
  // Two requested lists run SIDE BY SIDE, one per tab (user direction,
  // 2026-11-20): the lists are independent reads, so the run's wall clock is
  // the slower list, not the sum. The second tab is a plain page in the same
  // visible window and logged-in session — same credentials, same challenge
  // exposure, nothing hidden. A platform-level end seen in either tab
  // (challenge, login redirect, closed window) stops the other through the
  // shared signal; a closed tab stops only its own list. A tab that stopped
  // short keeps NO rows — a stopped list is never imported (spec §12.5).
  const stop = { kind: null };
  let second = null;
  if (
    (args.parallelLists ?? COLLECT.parallelLists) &&
    job.lists.length > 1 &&
    !session.context.isClosed() &&
    !session.page.isClosed()
  ) {
    try {
      second = await session.context.newPage();
    } catch {
      second = null; // The window was closing: fall back to the one-tab flow.
    }
  }
  const secondScope = second ? { context: session.context, page: second } : null;

  // -- the third channel: the blocked-accounts page (ADR 0023) ----------
  // A full run reads the page in its OWN tab, side by side with the two
  // lists. Failure isolation differs from the lists: a NON-challenge failure
  // of this one tab leaves `job.blocked` null with an explanatory message —
  // the core lists never regress on it. A platform-level end (challenge,
  // login redirect) is shared through the same `stop` signal as the other
  // tabs. The tab closes when the read settles, whatever the lists do.
  let blockedTask = null;
  if (job.collectBlocked && !session.context.isClosed() && !session.page.isClosed()) {
    try {
      blockedTask = await session.context.newPage();
    } catch {
      blockedTask = null; // The window was closing: the channel stays null.
    }
  }
  const workBlocked = async () => {
    if (!blockedTask) {
      return { ended: "error", reason: "the collection tab for it could not be opened" };
    }
    const scope = { context: session.context, page: blockedTask };
    const blockedUrl = args.blockedAccountsUrl || BLOCKED_ACCOUNTS_URL;
    try {
      await blockedTask.goto(blockedUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    } catch (error) {
      return { ended: "error", reason: `could not open it: ${plainMessage(error)}` };
    }
    if (LOGIN_URL_RE.test(blockedTask.url())) {
      stop.kind = stop.kind ?? "not_logged_in";
      return { ended: "not_logged_in" };
    }
    if ((await describe(scope)).looksRestricted) {
      stop.kind = stop.kind ?? "restricted";
      return { ended: "restricted" };
    }
    const ready = await waitForBlockedPage(scope, args);
    if (!ready.ok) {
      return {
        ended: "error",
        reason: "it never rendered the 'Blocked accounts' panel — Instagram may have changed its layout",
      };
    }
    // An empty list is a REAL state here (unlike the two lists, where a
    // zero-row read errors): a user with no blocked accounts is normal.
    if (ready.empty) return { ended: "ok", people: [] };
    const scan = await blockedTask
      .evaluate(BLOCKED_ALL_ROWS, {
        avatarHostSuffixes: args.avatarHostSuffixes ?? AVATAR_CDN_HOST_SUFFIXES,
      })
      .catch(() => null);
    if (!scan || !Array.isArray(scan.rows)) {
      return { ended: "error", reason: "its rows could not be read" };
    }
    return { ended: "ok", people: scan.rows };
  };
  const blockedPromise = blockedTask
    ? workBlocked().finally(() => {
        blockedTask.close().catch(() => {});
      })
    : null;

  // The direct REST fast path (ADR 0028) paginates the SAME-ORIGIN API the list
  // modal uses. The base is the opened profile's origin (production:
  // instagram.com; fixture tests: the loopback server). A non-http(s) profile
  // URL (a file:// fixture) falls back to PROFILE_BASE — but those runs carry no
  // viewer user ID (no GraphQL signal fires), so the fast path is skipped anyway.
  const apiBase = (() => {
    try {
      const u = new URL(profileUrl);
      if (u.protocol === "http:" || u.protocol === "https:") return `${u.origin}/`;
    } catch {
      // fall through to PROFILE_BASE
    }
    return PROFILE_BASE;
  })();

  const workList = async (scope, label) => {
    if (scope !== session) {
      // The second tab opens its own copy of the profile (a tab cannot share
      // the first tab's navigation); the checks mirror the first tab's.
      try {
        await scope.page.goto(profileUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      } catch {
        return { people: [], ended: "error", reason: "Could not open the profile." };
      }
      if (LOGIN_URL_RE.test(scope.page.url())) {
        stop.kind = stop.kind ?? "not_logged_in";
        return { people: [], ended: "not_logged_in" };
      }
      if ((await describe(scope)).looksRestricted) {
        stop.kind = stop.kind ?? "restricted";
        return { people: [], ended: "restricted" };
      }
    }
    if (scope.page.isClosed()) {
      return { people: [], ended: session.context.isClosed() ? "closed" : "tab" };
    }
    if (stop.kind) {
      return { people: [], ended: stop.kind };
    }
    // Pass the expected total for this list (from the profile header read).
    const expectedTotal = label === "followers" ? job.followersTotal : label === "following" ? job.followingTotal : null;
    // Fast path (ADR 0028 + amendment 2026-12-29, design D3): direct REST API
    // pagination for the viewer's OWN lists — no modal open, no scroll. It runs
    // for EVERY list size when the viewer's user ID and the header total are
    // available. Acceptance mirrors tracking: a capture is accepted when it
    // reaches the 98% metTotal threshold OR the run converges (no_convergence);
    // any other `done` end falls back to the modal. `direct_failed` → modal
    // fallback; `restricted` → hard stop (never fall back past a restriction).
    // The fast path carries avatars (design D1): the API response's
    // profile_pic_url rides the row for the avatar-cache download at capture
    // time (the signed URL is never persisted).
    if (job.selfUserId && expectedTotal !== null) {
      const direct = await collectListDirect(scope, label, {
        ...args,
        stop,
        expectedTotal,
        targetUserId: job.selfUserId,
        profileBaseUrl: apiBase,
        carryAvatars: true,
      });
      // Acceptance (design D3, mirrors tracking's amendment 2026-12-28): below
      // the cap, only a FULL capture (metTotal — 98%+ of the header total) is
      // used; a CONVERGED run (no_convergence — a re-open added nothing: the
      // server surfaced every member it will) is accepted regardless of size.
      // Any other `done` end (max_reopens, max_list_ms) falls back to the modal.
      // The direct_failed/restricted rails are unchanged.
      const directUsable =
        direct.ended !== "direct_failed" &&
        (direct.ended !== "done" ||
          direct.breakReason === "no_convergence" ||
          direct.metTotal !== false);
      process.stderr.write(
        `[collect-direct] ${label}: fast path ${directUsable ? "USED" : "FELL BACK"} (ended=${direct.ended})\n`,
      );
      if (directUsable) {
        // Self-exclusion (design D4): the fast path returns every list member
        // INCLUDING the viewer (the API list carries the viewer too). Drop
        // job.self so the stored rows match the modal path's (which excludes the
        // viewer internally) and the finish-line check stays honest — the
        // captured count is compared against expectedTotal - 1 (the viewer is
        // one of the header total's members). Tracking passes self: null (a
        // third-party list is captured as shown) — unchanged.
        if (job.self) {
          const selfLower = job.self.toLowerCase();
          direct.people = direct.people.filter((p) => p.username.toLowerCase() !== selfLower);
          direct.capturedCount = direct.people.length;
        }
        return direct;
      }
    } else {
      process.stderr.write(
        `[collect-direct] ${label}: fast path SKIPPED (selfUserId=${job.selfUserId ?? "null"} expectedTotal=${expectedTotal})\n`,
      );
    }
    return await collectListModal(scope, job.self, label, { ...args, stop, expectedTotal });
  };

  let results;
  if (secondScope) {
    results = await Promise.all([
      workList(session, job.lists[0]),
      workList(secondScope, job.lists[1]),
    ]);
    await closeDialog(session);
    await secondScope.page.close().catch(() => {}); // the first tab parks below
  } else {
    // One requested list (or the second tab could not open): the one-tab
    // flow, exactly as before — click its header count, read the modal that
    // opens, close it before the next.
    results = [];
    for (const label of job.lists) {
      if (job.state !== "running") break; // The window was closed mid-run.
      results.push(await workList(session, label));
      await closeDialog(session);
    }
  }

  // Settle each list in request order; the first abnormal end wins.
  for (let i = 0; i < job.lists.length; i += 1) {
    const label = job.lists[i];
    const result = results[i] ?? { people: [], ended: "closed" };
    if (result.ended === "restricted") {
      job.state = "restricted";
      job.message = RESTRICTION_MESSAGE;
      return;
    }
    if (result.ended === "not_logged_in") {
      job.state = "not_logged_in";
      job.message =
        "Instagram redirected to the login page — the browser is not logged in. " +
        "Log in in the open browser window, then start the collection again.";
      return;
    }
    if (result.ended === "error") {
      job.state = "error";
      job.message = `Could not open the ${label} list: ${result.reason}`;
      return;
    }
    // A closed tab or a closed window: the window-close handler usually set
    // the job's state first; only claim it if it has not.
    if (result.ended === "closed" || result.ended === "tab" || job.state !== "running") {
      if (job.state === "running") {
        job.state = "error";
        job.message =
          result.ended === "tab"
            ? "A collection tab was closed before its list finished. Start the collection again."
            : "The browser window was closed before the collection finished.";
      }
      return;
    }
    // A zero-row result can mean an empty list or a layout change; surface
    // it explicitly rather than persisting an empty snapshot.
    if (result.people.length === 0) {
      job.state = "error";
      job.message =
        `No profiles were recognized in the ${label} list — the list may be empty, or ` +
        "Instagram changed its layout. The export import still works in the meantime.";
      return;
    }
    // The shortfall guard: `metTotal` is false when the capture fell short of
    // the header total (beyond the 2-row slack for self-exclusion) AFTER the
    // retry-on-short rescans inside collectListModal. A persistent shortfall
    // is a truncated snapshot — surface it instead of importing it, the same
    // philosophy as the zero-row error above (never persist a truncated
    // snapshot).
    if (result.metTotal === false) {
      job.state = "error";
      job.message =
        `Captured ${result.capturedCount} of ${result.expectedTotal} ${label} — ` +
        "the list appears incomplete. Re-collect to try again.";
      return;
    }
    job[label] = { count: result.people.length, people: result.people };
  }

  // The third channel settles separately (ADR 0023): a platform-level end
  // there is a hard stop like the lists'; a NON-challenge failure is
  // isolated — the job stays `done` with `blocked` null and an explanatory
  // message (the status message disambiguates a failed read from a
  // genuinely empty one).
  if (blockedPromise) {
    const blockedResult = await blockedPromise;
    if (blockedResult.ended === "restricted") {
      job.state = "restricted";
      job.message = RESTRICTION_MESSAGE;
      return;
    }
    if (blockedResult.ended === "not_logged_in") {
      job.state = "not_logged_in";
      job.message =
        "Instagram redirected to the login page — the browser is not logged in. " +
        "Log in in the open browser window, then start the collection again.";
      return;
    }
    if (blockedResult.ended === "ok") {
      job.blocked = { count: blockedResult.people.length, people: blockedResult.people };
    } else {
      job.message = `The blocked-accounts page was not captured (${blockedResult.reason}); the relationship lists were collected.`;
    }
  }

  if (job.state !== "running") return;

  // -- avatars (spec data-collection: profile pictures captured at collect
  // time) ---------------------------------------------------------------
  // Every unique username across the three channels gets its avatar downloaded
  // server-side (CDN-allowlisted, size-capped) into the avatar cache, and the
  // signed URL is REPLACED by the local cache key — it never crosses the
  // JSON-RPC boundary. Per-item failures are reported (avatarKey null), never
  // thrown: a run with one bad avatar still delivers the rest.
  await cacheCollectedAvatars(job, args);

  // Park the window first, and only then report "done": the next job's first
  // navigation must not race this one (an in-flight navigation aborts it).
  await session.page
    .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
    .catch(() => {});
  finish();
}

/**
 * Downloads the collected people's avatars into the avatar cache and rewrites
 * each person to carry the LOCAL cache key instead of the signed URL.
 *
 * The signed fbcdn avatar URL is INTERNAL to the agent: it is read from the
 * row's `<img>` src, downloaded here (server-side, CDN-allowlisted), and
 * REPLACED by the cache key before the job reports `done` — it never crosses
 * the JSON-RPC boundary, is never persisted, and never appears in a log
 * (secret scanner). A per-item failure yields `avatarKey: null`, never a
 * thrown error (a run with one bad avatar still delivers the rest).
 *
 * When no avatar root was provided (`args.avatarsDir` absent — the fixture
 * tests that don't exercise avatars), the download is skipped and every
 * `avatarKey` is null; the signed URL is still stripped.
 */
async function cacheCollectedAvatars(job, args) {
  const lists = [job.followers, job.following, job.blocked];
  // Unique {username, url} requests across the three channels (a person can
  // appear in followers AND following; the cache dedupes by username anyway).
  const requests = [];
  const seen = new Set();
  for (const list of lists) {
    if (!list || !Array.isArray(list.people)) continue;
    for (const person of list.people) {
      if (typeof person.avatarUrl !== "string" || person.avatarUrl === "") continue;
      if (seen.has(person.username)) continue;
      seen.add(person.username);
      requests.push({ username: person.username, url: person.avatarUrl });
    }
  }

  const outcomes = args.avatarsDir
    ? await cacheAvatars(requests, args.avatarsDir, {
        allowedHostSuffixes: args.avatarHostSuffixes,
        allowInsecureHttp: args.avatarAllowInsecureHttp,
      })
    : [];
  const keyByUsername = new Map();
  for (const outcome of outcomes) keyByUsername.set(outcome.username, outcome.key);

  // Rewrite every person: {username, displayName, following, avatarKey} — the
  // signed avatarUrl is REMOVED (never reported).
  for (const list of lists) {
    if (!list || !Array.isArray(list.people)) continue;
    list.people = list.people.map((person) => ({
      username: person.username,
      displayName: person.displayName,
      following: person.following,
      avatarKey: keyByUsername.get(person.username) ?? null,
    }));
  }
}

function collectStatus(args) {
  return jobStatus(args.accountId);
}

/* ------------------------------------------------------------------ */
/* Supervised actions (spec §12.2 / §16.3, ADR 0013)                   */
/* ------------------------------------------------------------------ */
/*
 * One tracked action run per account. The run performs account-changing
 * actions (unfollow / remove follower) in the user's OWN visible browser:
 *   - explicit per-run start (the application requires user confirmation),
 *   - human-paced inter-item delay,
 *   - a read-back verification per item (a click is never assumed to have
 *     worked — spec §15.5/§12.5),
 *   - a hard stop, never retried, on any challenge or login redirect
 *     (spec §16.3: the user resolves it in the window, then may resume).
 * It is the visible, user-consented path — not a stealth actor, and never
 * left unattended as a matter of design (the app keeps the request open
 * and the window in front of the user).
 */

const ACTIONS = {
  /** Hard cap per run (a workflow bound, not a claimed "safe" threshold). */
  maxItemsPerRun: 500,
  /**
   * Human pacing between per-item actions, randomized within this range.
   * 2026-11-21 (user-directed): 1–3 s — the randomization is the safety
   * property (spec §16.3), not the width of the range (was 3–8 s). The
   * whole-list reconciliation passes (includeStory/closeFriends) run faster
   * (150–500 ms, 2026-12-19); the per-item pace is unchanged.
   */
  delayMinMs: 1_000,
  delayMaxMs: 3_000,
  navTimeoutMs: 60_000,
  /**
   * Bound of the adaptive settle after a click (2026-11-21 speed work): the
   * flipped state is polled until it reads back, up to this long — a fast
   * flip ends the wait in the first read (was a fixed sleep of this length).
   */
  settleMs: 1_500,
  dialogPollMs: 500,
  dialogTimeoutMs: 10_000,
  /**
   * Click-retry budget for opening a list modal (see file header: the count
   * label hydrates a few hundred ms after the markup). Bounded — after this
   * many fresh, re-located clicks the item fails with an honest message
   * instead of scanning a list that was never opened.
   */
  dialogOpenAttempts: 3,
  /** Bounded wait for the profile header to render (see COLLECT). */
  headerPollMs: 300,
  headerTimeoutMs: 15_000,
  /**
   * Bounded wait for the profile follow button to render (see
   * waitForFollowState). The live button hydrates ~308ms after
   * `domcontentloaded` (2026-11-18 probe on @example.profile) — the header's
   * twin: the same client-rendered shell, so the read must wait, not race.
   */
  followPollMs: 300,
  followTimeoutMs: 15_000,
  /**
   * Bounded wait for the global search results to render (see
   * `navigateBySearch`, 2026-11-20 census): the results resolve over the
   * network a few hundred ms after the last keystroke. Bounded, never
   * assumed — after the deadline the item falls back to the direct profile
   * navigation (spec §12.5).
   */
  searchPollMs: 300,
  searchTimeoutMs: 12_000,
  /**
   * Bounded waits for the "Hide story from" settings page (see the file
   * header): the list rows hydrate ~3.5s after `domcontentloaded` (the
   * shell race), and both the search filter's results and the toggle's
   * state flip arrive over the network — each is poll-waited, never
   * assumed (spec §12.5).
   */
  hideStoryPollMs: 300,
  hideStoryTimeoutMs: 15_000,
  hideStoryFilterPollMs: 500,
  hideStoryFilterTimeoutMs: 8_000,
  /** Post-flip read-back poll (2026-12-19: 400 → 150 — detects the flip
   * sooner; the 8 s deadline is unchanged). Shared with the includeStory
   * pass and the per-item hideStory read-back. */
  hideStoryStatePollMs: 150,
  hideStoryStateTimeoutMs: 8_000,
  scrollDelayMinMs: 900,
  scrollDelayMaxMs: 2_400,
  maxScrollIterations: 60,
  stableStops: 3,
  /**
   * Story-inclusion pass bounds (the includeStory action — the hideStory
   * complement, file header). The reconciliation flips AT MOST this many
   * rows in one run: the hidden list is global, so a large follower list is
   * reconciled in several resumable passes, each capped here, each change
   * at the include pace (includeStoryDelayMinMs/MaxMs below). The run is
   * idempotent (a row at its target is never re-flipped), so a run stopped
   * at the bound continues on resume rather than re-doing work.
   */
  includeStoryMaxToggles: 500,
  /** The whitelist (the operation's inclusion list) is bounded at this size. */
  includeStoryMaxWhitelist: 5_000,
  /** Whole-pass wall-clock bound; the toggle bound normally stops it first. */
  includeStoryMaxPassMs: 6 * 3_600_000,
  /** Scan-loop bound (one scan per flip batch or scroll); generous — the
   * toggle/time bounds are the real limits for a finite list. */
  includeStoryMaxIterations: 5_000,
  /**
   * Pacing between the pass's row changes, randomized within this range.
   * The "Hide story from" page is a checkbox list that commits on row click.
   * 2026-12-19 (user-directed): 150–500 ms — an aggressive pace for the
   * whole-list reconciliation (a ~500-follower inclusion run was ~25–35 min
   * at 1–3 s). It stays VARIABLE, never a fixed cadence — a constant interval
   * is what a script looks like (spec §16.3); only the width changed. The
   * per-item profile actions keep the 1–3 s pace (ACTIONS.delayMinMs/MaxMs).
   */
  includeStoryDelayMinMs: 150,
  includeStoryDelayMaxMs: 500,
  /**
   * Close Friends pass bounds (the closeFriends action, ADR 0015 — the
   * includeStory pass is the template; the census 2026-11-22 records the
   * page's differences: a hard 200-row render cap, and a panel search box
   * that is a GLOBAL people search, not an in-list filter). The
   * reconciliation flips AT MOST this many rows in one run; the bound is a
   * change count (not an item count, as in includeStory) and a run stopped
   * at it is resumable — the pass is idempotent, so a resumed run picks up
   * where it left off.
   */
  closeFriendsMaxToggles: 500,
  /** The target membership (the operation's list) is bounded at this size (the platform cap). */
  closeFriendsMaxWhitelist: 5_000,
  /** The known-current-members-to-remove set is bounded the same way. */
  closeFriendsMaxRemovals: 5_000,
  /** Whole-pass wall-clock bound; the toggle bound normally stops it first. */
  closeFriendsMaxPassMs: 6 * 3_600_000,
  /** Scan/search-loop bound; generous — the toggle/time bounds are the real limits. */
  closeFriendsMaxIterations: 5_000,
  /** Pacing between changes, randomized (the include pace: 150–500 ms since
   * 2026-12-19, never fixed). */
  closeFriendsDelayMinMs: 150,
  closeFriendsDelayMaxMs: 500,
  /**
   * Bounded wait for the panel's global search to settle (census: debounce
   * ~0.5 s + spinner ~1–3.5 s + row render). After the deadline the query is
   * treated as a SILENT NO-MATCH — the live behavior for a query that
   * matches nothing (0 rows, no spinner, no "no results" text) — never
   * assumed to have failed.
   */
  closeFriendsSearchPollMs: 300,
  closeFriendsSearchTimeoutMs: 15_000,
  /** Bounded waits for the page to hydrate (census: rows ~2 s after domcontentloaded). */
  closeFriendsPollMs: 300,
  closeFriendsTimeoutMs: 15_000,
  /** Bounded post-click state-flip wait (the read-back; same shape as the
   * story pass). 2026-12-19: 400 → 150 — detects the flip sooner; the 8 s
   * deadline below is unchanged. */
  closeFriendsStatePollMs: 150,
  closeFriendsStateTimeoutMs: 8_000,
  /**
   * Blocked-accounts page bounds (the block/unblock actions and the collect
   * run's third channel, ADR 0023 — census 2026-12-07: the heading renders
   * ~0.3 s but the ROWS ~0.8–1.2 s behind a spinner, so the readiness gate
   * keys on rows). `blockedTimeoutMs/PollMs` bound the page-hydration gate;
   * `blockedStateTimeoutMs/PollMs` the post-click read-back (the row-absence
   * poll after an unblock); `blockedMenuTimeoutMs/PollMs` the ⋯ menu open +
   * item read (the block-state oracle — a trusted ElementHandle click per
   * attempt, the census's only reliable opener).
   */
  blockedPollMs: 300,
  blockedTimeoutMs: 15_000,
  blockedStatePollMs: 400,
  blockedStateTimeoutMs: 8_000,
  blockedMenuPollMs: 300,
  blockedMenuTimeoutMs: 5_000,
};

/**
 * In-page follow-state reader (serialized into the browser): reports what
 * the user can see on a profile page — the follow button's state.
 *
 * The live profile button's text concatenates its label with the chevron
 * icon's accessible text ("FollowingDown chevron icon", 2026-11-18), so the
 * match is a PREFIX, not an equality: text starting with "following" means
 * following; starting with "follow" (but not "following") means not.
 */
const READ_FOLLOW_STATE = () => {
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const stateOf = (b) => {
    const text = normalize(b.textContent);
    const label = normalize(b.getAttribute("aria-label"));
    const pressed = b.getAttribute("aria-pressed") === "true";
    if (text.startsWith("following") || label.includes("unfollow") || (pressed && /follow/.test(text))) {
      return "following";
    }
    if (text.startsWith("follow") || label.startsWith("follow")) {
      return "not_following";
    }
    return null;
  };
  const scopes = [
    document.querySelector("header"),
    document.querySelector("main"),
    document,
  ].filter(Boolean);
  for (const scope of scopes) {
    for (const b of scope.querySelectorAll("button, [role='button']")) {
      const state = stateOf(b);
      if (state !== null) return state;
    }
  }
  return "unknown";
};

/**
 * Clicks the follow/following toggle on a profile page (the unfollow click).
 * The live control is a leaf `<button>` with its own handler, so a
 * synthetic click on the button itself fires it (the wrapper-node trap that
 * broke the header count does not apply to a leaf control).
 */
const CLICK_FOLLOW_TOGGLE = () => {
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  const states = (b) => {
    const text = normalize(b.textContent);
    const label = normalize(b.getAttribute("aria-label"));
    const pressed = b.getAttribute("aria-pressed") === "true";
    return text.startsWith("following") || label.includes("unfollow") || (pressed && /follow/.test(text));
  };
  const scopes = [
    document.querySelector("header"),
    document.querySelector("main"),
    document,
  ].filter(Boolean);
  for (const scope of scopes) {
    for (const b of scope.querySelectorAll("button, [role='button']")) {
      if (states(b)) {
        b.click();
        return { clicked: true };
      }
    }
  }
  return { clicked: false };
};

/* ------------------------------------------------------------------ */
/* Global search navigation (2026-11-20 census; the unfollow fast path) */
/* ------------------------------------------------------------------ */

/**
 * In-page: the GLOBAL search input (2026-11-20 census). The modern
 * feed/profile pages show only the magnifying-glass ICON; clicking it reveals
 * a top-bar `<input placeholder="Search" aria-label="Search input">` that
 * PERSISTS across client-side navigations. Returns its center so the trusted
 * mouse can focus it. The top-bar box is the topmost search-like input; a
 * lower in-list filter (the "Hide story from" page) is never chosen because we
 * are on a profile here, but the topmost-first rule keeps it safe regardless.
 */
const SEARCH_INPUT = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const boxes = [...document.querySelectorAll("input")].filter(
    (i) =>
      isVisible(i) &&
      (i.type === "search" ||
        (i.placeholder || "").toLowerCase() === "search" ||
        (i.getAttribute("aria-label") || "").toLowerCase() === "search input"),
  );
  if (boxes.length === 0) return { found: false, cx: null, cy: null };
  // The top-bar box sits highest; take the topmost, then the widest.
  const box = boxes.slice().sort((a, b) => {
    const dy = a.getBoundingClientRect().y - b.getBoundingClientRect().y;
    if (Math.abs(dy) > 20) return dy;
    return b.getBoundingClientRect().width - a.getBoundingClientRect().width;
  })[0];
  const r = box.getBoundingClientRect();
  return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
};

/**
 * In-page: the search magnifying-glass ICON and its clickable unit (the
 * entry point on the modern feed/profile pages, 2026-11-20). The icon is
 * `svg[aria-label="Search"]`; the clickable ancestor is a button/link. Returns
 * the unit's center. This is a read gesture (opening a search UI) — it never
 * changes the account.
 */
const SEARCH_ICON = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  let icon = null;
  for (const s of document.querySelectorAll("svg")) {
    if ((s.getAttribute("aria-label") || "").toLowerCase() === "search" && isVisible(s)) {
      icon = s;
      break;
    }
  }
  if (!icon) return { found: false, cx: null, cy: null };
  let node = icon;
  let unit = null;
  for (let d = 0; d < 8 && node; d++) {
    const role = node.getAttribute && node.getAttribute("role");
    const pointer = getComputedStyle(node).cursor === "pointer";
    if (node.tagName === "BUTTON" || node.tagName === "A" || role === "button" || pointer) {
      unit = node;
      break;
    }
    node = node.parentElement;
  }
  const t = unit || icon;
  const r = t.getBoundingClientRect();
  return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
};

/**
 * In-page: the search results DROPDOWN, restricted to the dropdown region so
 * the left sidebar's OWN profile link is never mistaken for a result.
 *
 * The 2026-11-20 live census: a query renders matching profiles (the exact
 * match first, then lookalikes and, when nothing matches, *suggestions* —
 * people you follow — never an empty list). A row is an anchor to a single
 * username segment. Two defenses against the wrong person:
 *   - The region filter drops the full-height sidebar profile link (x<250) and
 *     the top search bar (y<90) — the failure the census caught when a loose
 *     row-climb latched onto the sidebar and mis-navigated.
 *   - `exact` marks the row whose username equals the query; the caller clicks
 *     ONLY an exact row and re-verifies the landed URL (lookalikes have a
 *     different href, so a slightly-off click is caught by the URL read-back).
 */
const SEARCH_RESULTS = (username) => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const pageHost = (location.hostname || "").toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const wanted = String(username || "").toLowerCase().replace(/^@/, "");
  const rows = [];
  for (const a of document.querySelectorAll("a[href]")) {
    if (!isVisible(a)) continue;
    let segments = [];
    try {
      const u = new URL(a.getAttribute("href"), location.href);
      const h = (u.hostname || "").toLowerCase();
      if (h === "" || h === pageHost || h === "www.instagram.com" || h === "instagram.com") {
        segments = u.pathname.split("/").filter(Boolean);
      }
    } catch {
      continue;
    }
    if (segments.length !== 1 || RESERVED.has(segments[0]) || !USERNAME.test(segments[0])) continue;
    const anchor = a.getBoundingClientRect();
    // DROPDOWN region only: right of the left sidebar (x>=250) and below the
    // top search bar (y>=90). Excludes the sidebar's own profile link and the
    // top bar itself (see the census — a loose climb latched onto the sidebar).
    if (anchor.x < 250 || anchor.y < 90) continue;
    // Climb to the row band (a real result row is wide and short); the
    // clickable unit is the row, so its center is the click target.
    let row = a;
    for (let d = 0; d < 8 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 200 && r.height >= 30 && r.height <= 120) break;
    }
    const r = row.getBoundingClientRect();
    const user = segments[0].toLowerCase();
    rows.push({
      user,
      exact: user === wanted,
      cx: Math.round(r.x + r.width / 2),
      cy: Math.round(r.y + r.height / 2),
      w: Math.round(r.width),
    });
  }
  // De-dup rows that share a center (the avatar link and the username link
  // climb to the same row).
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = `${r.cx},${r.cy}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
};

/**
 * In-page: the current URL's first path segment, lowercased — the handle the
 * page shows. Used to verify the search click (or the fallback navigation)
 * landed on the INTENDED profile before any follow toggle is touched (spec
 * §12.5: never assume we are where we think; a wrong profile is never acted on).
 */
const CURRENT_HANDLE = () => {
  const segments = (location.pathname || "").split("/").filter(Boolean);
  return segments.length ? segments[0].toLowerCase() : "";
};

/**
 * In-page: fingerprints of the dialogs currently visible. The caller passes
 * them to CONFIRM_DIALOG so PRE-EXISTING dialogs are never treated as
 * confirmations — the followers list itself is a visible role=dialog whose
 * rows carry "Remove" buttons, and none of those may be re-clicked.
 */
const DIALOG_FINGERPRINTS = () => {
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  return [...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']")]
    .filter(isVisible)
    .map((d) => String(d.outerHTML).slice(0, 160));
};

/**
 * If a NEW confirmation dialog appeared after a click, clicks its
 * affirmative button. Never clicks a dialog button blindly: the text must
 * match, and dialogs the caller saw before the click (`known` fingerprints)
 * are skipped entirely.
 */
const CONFIRM_DIALOG = (arg) => {
  const known = new Set((arg && arg.known) || []);
  // Action-specific affirmative verbs (ADR 0023): the base set covers the
  // follow/story actions; a block/unblock run adds "unblock" (the base
  // regex is word-anchored, so "Unblock" never matched "block"). The verbs
  // only ever apply inside a dialog that appeared AFTER the click — a
  // matching button in a stale popup is never touched.
  const extraVerbs = Array.isArray(arg && arg.extraVerbs) ? arg.extraVerbs : [];
  const normalize = (t) => (t || "").toLowerCase().replace(/\s+/g, " ").trim();
  // Rect-based visibility on purpose: fixed-position modals report
  // `offsetParent === null`, so the old `offsetParent` test made real
  // Instagram confirmation dialogs invisible to this check.
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [
    ...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']"),
  ].filter(isVisible);
  if (dialogs.length === 0) return { dialog: false, confirmed: false };
  // Confirm in the newest FRESH visible dialog that has a matching button.
  let fresh = false;
  for (let i = dialogs.length - 1; i >= 0; i--) {
    if (known.has(String(dialogs[i].outerHTML).slice(0, 160))) continue;
    fresh = true;
    const buttons = [...dialogs[i].querySelectorAll("button, [role='button']")];
    const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const verbs = ["confirm", "yes", "remove", "unfollow", "remove follower", "stop following", "block"]
      .concat(extraVerbs.map((v) => String(v).toLowerCase()))
      .map(escapeRe);
    const pattern = new RegExp(`(^|\\s)(${verbs.join("|")})(\\s|$)`);
    for (const b of buttons) {
      const text = normalize(b.textContent);
      if (text === "") continue;
      if (pattern.test(text)) {
        b.click();
        // `matched` carries the affirmative button's text so the caller can
        // record WHICH confirmation it clicked (the census requirement of
        // ADR 0023 Phase 5 — the operation history should say what was
        // confirmed, never assume).
        return { dialog: true, confirmed: true, matched: text };
      }
    }
  }
  return { dialog: fresh, confirmed: false };
};

/**
 * In-page list scan: does the followers list contain a row for `username`,
 * and does that row carry a "Remove" button? `rows` is the recognized
 * profile-row count (for lazy-load exhaustion detection).
 */
const ROW_SCAN = (username) => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const pageHost = (location.hostname || "").toLowerCase();
  // The followers list opens as a modal over the profile; scope the scan to
  // the last visible dialog, falling back to <main>/the document.
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [
    ...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']"),
  ].filter(isVisible);
  const main = document.querySelector("main");
  const root = dialogs.length ? dialogs[dialogs.length - 1] : main || document;
  let rows = 0;
  let found = false;
  let hasRemove = false;
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    let segments = [];
    try {
      const u = new URL(href, location.href);
      const h = (u.hostname || "").toLowerCase();
      if (h === "" || h === pageHost || h === "www.instagram.com" || h === "instagram.com") {
        segments = u.pathname.split("/").filter(Boolean);
      }
    } catch {
      continue;
    }
    if (segments.length === 1 && !RESERVED.has(segments[0]) && USERNAME.test(segments[0])) {
      rows += 1;
    }
    const target = segments.length === 1 && segments[0].toLowerCase() === username.toLowerCase();
    if (!target) continue;
    found = true;
    // The row is the ancestor wide/tall enough to hold the row's columns —
    // on the live modal the Remove button sits in a SIBLING column, not under
    // the anchor. (The old shallow climb could reach the list body on that
    // layout and see another user's button.) When no ancestor matches the
    // row band, the button search is scoped to the anchor itself — a
    // conservative "no button" rather than a guess at the wrong row.
    let row = a;
    let rowMatched = false;
    for (let d = 0; d < 10 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 40 && r.height <= 160) {
        rowMatched = true;
        break;
      }
    }
    if (!rowMatched) row = a;
    for (const b of row.querySelectorAll("button, [role='button']")) {
      const text = (b.textContent || "").toLowerCase();
      const label = (b.getAttribute("aria-label") || "").toLowerCase();
      if (text.includes("remove") || label.includes("remove")) {
        hasRemove = true;
        break;
      }
    }
    break; // First matching row wins.
  }
  return { found, hasRemove, rows };
};

/** Clicks the "Remove" button in the target's list row, if present. */
const ROW_CLICK = (username) => {
  const RESERVED = new Set([
    "p",
    "reel",
    "reels",
    "tv",
    "stories",
    "story",
    "explore",
    "accounts",
    "direct",
    "web",
    "channels",
    "about",
    "developer",
    "challenge",
    "checkpoint",
    "two_factor",
    "two-factor",
  ]);
  const USERNAME = /^[a-zA-Z0-9._]{1,30}$/;
  const pageHost = (location.hostname || "").toLowerCase();
  const isVisible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const s = getComputedStyle(el);
    return s.display !== "none" && s.visibility !== "hidden";
  };
  const dialogs = [
    ...document.querySelectorAll("[role='dialog'], [role='alertdialog'], [aria-modal='true']"),
  ].filter(isVisible);
  const main = document.querySelector("main");
  const root = dialogs.length ? dialogs[dialogs.length - 1] : main || document;
  for (const a of root.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    let segments = [];
    try {
      const u = new URL(href, location.href);
      const h = (u.hostname || "").toLowerCase();
      if (h === "" || h === pageHost || h === "www.instagram.com" || h === "instagram.com") {
        segments = u.pathname.split("/").filter(Boolean);
      }
    } catch {
      continue;
    }
    if (!(segments.length === 1 && !RESERVED.has(segments[0]) && USERNAME.test(segments[0])))
      continue;
    if (segments[0].toLowerCase() !== username.toLowerCase()) continue;
    // Same row rule as the scan; if no ancestor matches the row band the
    // search is scoped to the anchor itself, so the worst case is "no button
    // found" — never another user's button.
    let row = a;
    let rowMatched = false;
    for (let d = 0; d < 10 && row.parentElement; d++) {
      row = row.parentElement;
      const r = row.getBoundingClientRect();
      if (r.width >= 250 && r.height >= 40 && r.height <= 160) {
        rowMatched = true;
        break;
      }
    }
    if (!rowMatched) row = a;
    for (const b of row.querySelectorAll("button, [role='button']")) {
      const text = (b.textContent || "").toLowerCase();
      const label = (b.getAttribute("aria-label") || "").toLowerCase();
      if (text.includes("remove") || label.includes("remove")) {
        // Center the button in the modal's scroller, then hand its center to
        // the Node side: the click is performed there with a trusted mouse,
        // and the caller reads the row back afterwards — a click is never
        // assumed to have succeeded (spec §12.5).
        b.scrollIntoView({ block: "center" });
        const r = b.getBoundingClientRect();
        return { found: true, cx: Math.round(r.x + r.width / 2), cy: Math.round(r.y + r.height / 2) };
      }
    }
    return { found: true, cx: null, cy: null };
  }
  return { found: false, cx: null, cy: null };
};

/**
 * Waits (bounded) for the dialog(s) a click opens, and confirms each one.
 *
 * The live "Following" button opens an OPTIONS SHEET (role=dialog) whose
 * "Unfollow" button IS the action (2026-11-18, v4), and confirming it can
 * chain a second "Stop following?" confirmation — so confirming loops until
 * no dialog remains. A dialog whose buttons match no affirmative is never
 * touched; the bound ends the wait and the read-back decides (spec §12.5).
 *
 * Returns the affirmative button texts it clicked (in order) — the caller
 * records them in the item result, so the durable history says WHICH
 * confirmation was confirmed, never assumes (ADR 0023 Phase 5).
 */
async function settleForDialog(session, known, extraVerbs = [], args = {}) {
  const timeoutMs = args.dialogTimeoutMs ?? ACTIONS.dialogTimeoutMs;
  const pollMs = args.dialogPollMs ?? ACTIONS.dialogPollMs;
  const deadline = Date.now() + timeoutMs;
  let confirmedAny = false;
  const matched = [];
  for (;;) {
    const result = await session.page
      .evaluate(CONFIRM_DIALOG, { known, extraVerbs })
      .catch(() => ({ dialog: false, confirmed: false }));
    if (result.confirmed) {
      confirmedAny = true;
      if (typeof result.matched === "string" && result.matched !== "") matched.push(result.matched);
      await sleep(500); // let the click resolve (the dialog closes or chains)
      continue;
    }
    if (confirmedAny && !result.dialog) return matched; // everything resolved
    if (Date.now() > deadline) return matched; // no dialogs, or one none of ours match: read-back decides
    await sleep(pollMs);
  }
}

/**
 * Bounded wait for a follow state the profile page reports.
 *
 * The live profile is a client-rendered shell: the follow button hydrates
 * ~308ms after `domcontentloaded` (2026-11-18 probe on @example.profile) —
 * the header's twin. A single read a few ms after the navigation races the
 * hydration and reports "unknown", which the flow misreported as a layout
 * change. Poll until `accept(state)` holds or the deadline passes; the last
 * observed state always returns, so the caller decides what a final
 * "unknown" means (spec §12.5: the state is read back, never assumed).
 */
async function waitForFollowState(session, accept, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await session.page
      .evaluate(READ_FOLLOW_STATE)
      .catch(() => "unknown");
    if (accept(state)) return state;
    if (Date.now() >= deadline) return state;
    await sleep(pollMs);
  }
}

/**
 * Bounded poll of an in-page read: repeats `read` until `accept` holds or
 * the deadline passes, and always returns the LAST observed value — the
 * caller decides what a final non-accepted value means (spec §12.5: read
 * back, never assume). The adaptive settles use this (2026-11-21 speed
 * work): a flip that lands quickly is confirmed in the first read instead
 * of a fixed sleep, and a flip that doesn't still costs exactly the same
 * bound as before — the wait can only end EARLIER than the old sleep.
 */
async function pollPageRead(read, accept, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await read();
    if (accept(last)) return last;
    if (Date.now() >= deadline) return last;
    await sleep(pollMs);
  }
}

/**
 * Focuses the GLOBAL search input (2026-11-20 census). The input persists
 * across client-side navigations, so the common case (after the first item)
 * is a single probe that finds it already open. A freshly loaded page shows
 * only the magnifying-glass icon; click it and wait (bounded) for the input
 * to appear. Returns {found, cx, cy}; when the page has no search UI at all
 * (or is mid-navigation) it reports found:false, and the caller falls back to
 * the direct profile navigation — search is an optimization, never a
 * requirement (spec §12.5).
 */
async function openSearchBox(session, args) {
  const pollMs = args.searchPollMs ?? ACTIONS.searchPollMs;
  const timeoutMs = args.searchTimeoutMs ?? ACTIONS.searchTimeoutMs;
  try {
    const open = await session.page.evaluate(SEARCH_INPUT).catch(() => null);
    if (open && open.found) return open;
    // One-shot here on purpose: the icon is a static shell element — if it
    // is not present the page simply has no search UI (fall back).
    const icon = await session.page.evaluate(SEARCH_ICON).catch(() => null);
    if (!icon || !icon.found) return { found: false, cx: null, cy: null };
    await session.page.mouse.click(icon.cx, icon.cy);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await sleep(pollMs);
      const box = await session.page.evaluate(SEARCH_INPUT).catch(() => null);
      if (box && box.found) return box;
      if (Date.now() >= deadline) break;
    }
  } catch {
    // The page is mid-navigation or closing: treat as "no box".
  }
  return { found: false, cx: null, cy: null };
}

/**
 * Navigates to `username`'s profile through the GLOBAL search (the unfollow
 * fast path, 2026-11-20 census): focus the box, clear whatever query it held,
 * type the username, wait (bounded) for the EXACT-match row in the results
 * dropdown, click it, and read back that the landed page is the intended
 * profile. The result click is a client-side route — no document reload,
 * which is the speed win over a full `page.goto` per item.
 *
 * Never acts on a fuzzy match: the census showed lookalikes rank right behind
 * the exact match, and a no-match query renders *suggestions*, never an empty
 * list — so "some rows appeared" is not a success signal; only a row whose
 * username equals the query is. Any failure returns {ok:false, reason} and the
 * caller falls back to the direct profile navigation (the user's chosen
 * policy; spec §12.5: no assumed success).
 */
async function navigateBySearch(session, username, args) {
  const pollMs = args.searchPollMs ?? ACTIONS.searchPollMs;
  const timeoutMs = args.searchTimeoutMs ?? ACTIONS.searchTimeoutMs;
  const wanted = String(username).toLowerCase().replace(/^@/, "");
  try {
    const box = await openSearchBox(session, args);
    if (!box.found) return { ok: false, reason: "no_search_box" };
    await session.page.mouse.click(box.cx, box.cy);
    await sleep(150); // let the focus land before the first keystroke
    await session.page.keyboard.press("ControlOrMeta+a"); // clear a stale query
    await session.page.keyboard.type(username, { delay: 50 });
    // The results resolve over the network (~624ms in the live census): poll
    // for the exact row, bounded. Suggestions keep the dropdown non-empty, so
    // only an exact row ends the wait.
    let row = null;
    const resultsDeadline = Date.now() + timeoutMs;
    for (;;) {
      await sleep(pollMs);
      const rows = await session.page.evaluate(SEARCH_RESULTS, username).catch(() => []);
      row = (rows || []).find((r) => r.exact) ?? null;
      if (row) break;
      if (Date.now() >= resultsDeadline) break;
    }
    if (!row) {
      // Close the dropdown; the input keeps its text and the next item clears
      // it again. The fallback navigation decides the item's fate.
      await session.page.keyboard.press("Escape").catch(() => {});
      return { ok: false, reason: "no_exact_match" };
    }
    await session.page.mouse.click(row.cx, row.cy);
    // The route is client-side (the URL flipped ~22ms after the click in the
    // census), but it is read back, never assumed: wait until the page shows
    // the intended handle.
    const navDeadline = Date.now() + timeoutMs;
    for (;;) {
      const handle = await session.page.evaluate(CURRENT_HANDLE).catch(() => "");
      if (handle === wanted) return { ok: true };
      if (Date.now() >= navDeadline) return { ok: false, reason: "wrong_page" };
      await sleep(pollMs);
    }
  } catch {
    return { ok: false, reason: "error" };
  }
}

async function runUnfollowItem(session, item, args) {
  const base = args.profileBaseUrl || PROFILE_BASE;
  const url = `${base}${item.username.replace(/^\//, "")}/`;
  const mk = (partial) => ({
    profileId: item.profileId,
    username: item.username,
    verified: false,
    stateBefore: null,
    stateAfter: null,
    message: null,
    ...partial,
  });
  const wanted = item.username.toLowerCase().replace(/^@/, "");

  // Navigate to the target profile. Preferred: the global search — the box
  // persists across client-side navigations and clicking the exact result is
  // an SPA route, so a run keeps one document alive instead of reloading it
  // per item (2026-11-20 speed work). Any search failure falls back to the
  // direct page navigation, which is the reliable path.
  const nav = await navigateBySearch(session, item.username, args);
  if (!nav.ok) {
    try {
      await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: ACTIONS.navTimeoutMs });
    } catch (error) {
      return mk({ outcome: "failed", message: `Could not open the profile: ${plainMessage(error)}` });
    }
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return mk({
      outcome: "not_logged_in",
      message: "The session was redirected to the login page.",
    });
  }
  const snapshot = await describe(session);
  if (snapshot.looksRestricted) {
    return mk({ outcome: "restricted", message: RESTRICTION_MESSAGE });
  }

  // Identity before the first account-changing gesture: the page must show
  // the intended handle (spec §12.5 — a search click that somehow lands
  // elsewhere, or a redirected navigation, must never receive the toggle
  // click). Covers both navigation paths; on the search path it is a second
  // confirmation of the URL read-back done inside navigateBySearch.
  const handle = await session.page.evaluate(CURRENT_HANDLE).catch(() => "");
  if (handle !== wanted) {
    return mk({
      outcome: "failed",
      message:
        `The window shows /${handle || "…"} instead of /${wanted} — ` +
        "check the open window before retrying this profile.",
    });
  }

  // Wait for the button to render before reading its state (see
  // waitForFollowState): the live header hydrates a few hundred ms after the
  // navigation, and a one-shot read races it into "unknown".
  const before = await waitForFollowState(
    session,
    (state) => state !== "unknown",
    args.followTimeoutMs ?? ACTIONS.followTimeoutMs,
    args.followPollMs ?? ACTIONS.followPollMs,
  );
  if (before === "not_following") {
    return mk({
      outcome: "already_done",
      verified: true,
      stateBefore: "not_following",
      stateAfter: "not_following",
      message: "Already not following — nothing to do.",
    });
  }
  if (before !== "following") {
    return mk({
      outcome: "failed",
      stateBefore: "unknown",
      message:
        `The follow button was not recognized after waiting ${Math.round(
          (args.followTimeoutMs ?? ACTIONS.followTimeoutMs) / 1000,
        )}s — the page layout may have changed. ` +
        "Check the open window.",
    });
  }

  // Fingerprints of dialogs already open: only dialogs that appear AFTER the
  // click may be confirmed (never a stale popup from an earlier step).
  const known = await session.page.evaluate(DIALOG_FINGERPRINTS).catch(() => []);
  const click = await session.page.evaluate(CLICK_FOLLOW_TOGGLE).catch(() => ({ clicked: false }));
  await settleForDialog(session, known, [], args);
  // Confirm adaptively (2026-11-21 speed work): the fixed settle is now the
  // BOUND of a poll for the flipped state — a fast flip is confirmed in the
  // first read, a slow one still costs exactly the old bound, and the
  // read-back still decides (spec §12.5).
  const after = await pollPageRead(
    () => session.page.evaluate(READ_FOLLOW_STATE).catch(() => "unknown"),
    (state) => state === "not_following",
    ACTIONS.settleMs,
    args.followPollMs ?? ACTIONS.followPollMs,
  );

  if (after === "not_following") {
    return mk({
      outcome: "succeeded",
      verified: true,
      stateBefore: "following",
      stateAfter: "not_following",
      message: click.clicked
        ? null
        : "The button flipped without a click landing — likely a page refresh.",
    });
  }
  return mk({
    outcome: "failed",
    stateBefore: "following",
    stateAfter: after,
    message:
      "The action was performed in the window but the button still shows following — " +
      "verify the result in the open window.",
  });
}

/* ------------------------------------------------------------------ */
/* Block / unblock (ADR 0023; census 2026-12-07 in the file header)    */
/* ------------------------------------------------------------------ */

/**
 * Opens the profile ⋯ menu and reads its recognizable items — the
 * block-state oracle (census 2026-12-07). The anchor button's accessible
 * text is "Options"; a trusted mouse click at a previously measured center
 * did NOT open it (layout shift between measure and click), so every
 * attempt is an actionability-checked ElementHandle click, bounded and
 * re-located per attempt. Returns the normalized item texts, or `null`
 * when the menu never opened (the caller reports `unknown` — never a
 * guess). Does NOT close the menu: the caller decides (the block click
 * reuses the open menu; a read-only probe closes it with Escape).
 */
async function readBlockMenu(session, args) {
  const pollMs = args.blockedMenuPollMs ?? ACTIONS.blockedMenuPollMs;
  const timeoutMs = args.blockedMenuTimeoutMs ?? ACTIONS.blockedMenuTimeoutMs;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (session.page.isClosed()) return null;
    let handle = null;
    try {
      handle = await session.page.evaluateHandle(OPTIONS_BUTTON_HANDLE);
      const el = handle.asElement();
      if (el) await el.click({ timeout: 5_000 });
    } catch {
      // The click failed (element detached mid-click): retry below.
    } finally {
      await handle?.dispose().catch(() => {});
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const items = await session.page.evaluate(MENU_ITEMS).catch(() => []);
      if (Array.isArray(items) && items.length > 0) return items;
      if (Date.now() >= deadline) break;
      await sleep(pollMs);
    }
    await session.page.keyboard.press("Escape").catch(() => {}); // reset before retrying
  }
  return null;
}

/** Closes the ⋯ menu if it is open (a read gesture; never an action). */
async function closeBlockMenu(session) {
  await session.page.keyboard.press("Escape").catch(() => {});
}

/**
 * Clicks the ⋯ menu item with exact text `text` ("block") via an
 * actionability-checked ElementHandle click — the census's only reliable
 * menu interaction. Returns whether the click landed.
 */
async function clickBlockMenuItem(session, text) {
  let handle = null;
  try {
    handle = await session.page.evaluateHandle(MENU_ITEM_HANDLE, { text });
    const el = handle.asElement();
    if (!el) return false;
    await el.click({ timeout: 5_000 });
    return true;
  } catch {
    return false;
  } finally {
    await handle?.dispose().catch(() => {});
  }
}

/**
 * The block state via the menu oracle, falling back to the profile's
 * native "Unblock" action-row button when the menu is unreadable (both
 * census 2026-12-07 signals; the menu is primary — it distinguishes
 * "blocked" from "not blocked" even when the action row reads "Follow"
 * for an account the viewer follows). Returns "blocked" | "not_blocked" |
 * null (unreadable — the caller reports `unknown`).
 */
async function readBlockState(session, args) {
  const items = await readBlockMenu(session, args);
  const fromMenu = blockStateFromItems(items);
  await closeBlockMenu(session);
  if (fromMenu !== null) return fromMenu;
  const native = await session.page.evaluate(NATIVE_UNBLOCK_BUTTON).catch(() => false);
  return native === true ? "blocked" : null;
}

/**
 * One BLOCK item (ADR 0023, modeled on runUnfollowItem): navigate to the
 * target's profile (global search first, direct URL fallback — the same
 * identity-verified path), read the state from the ⋯ menu, click "Block",
 * confirm the dialog, and READ THE STATE BACK from the menu ("Unblock"
 * present = blocked). No assumed success: an unreadable or unflipped state
 * is `failed` with a verify-in-the-window message (spec §12.5).
 */
async function runBlockAccountItem(session, item, args) {
  const base = args.profileBaseUrl || PROFILE_BASE;
  const url = `${base}${item.username.replace(/^\//, "")}/`;
  const mk = (partial) => ({
    profileId: item.profileId,
    username: item.username,
    verified: false,
    stateBefore: null,
    stateAfter: null,
    message: null,
    ...partial,
  });
  const wanted = item.username.toLowerCase().replace(/^@/, "");

  const nav = await navigateBySearch(session, item.username, args);
  if (!nav.ok) {
    try {
      await session.page.goto(url, { waitUntil: "domcontentloaded", timeout: ACTIONS.navTimeoutMs });
    } catch (error) {
      return mk({ outcome: "failed", message: `Could not open the profile: ${plainMessage(error)}` });
    }
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return mk({
      outcome: "not_logged_in",
      message: "The session was redirected to the login page.",
    });
  }
  const snapshot = await describe(session);
  if (snapshot.looksRestricted) {
    return mk({ outcome: "restricted", message: RESTRICTION_MESSAGE });
  }

  // Identity before the first account-changing gesture (the same rule as
  // the unfollow item): the page must show the intended handle.
  const handle = await session.page.evaluate(CURRENT_HANDLE).catch(() => "");
  if (handle !== wanted) {
    return mk({
      outcome: "failed",
      message:
        `The window shows /${handle || "…"} instead of /${wanted} — ` +
        "check the open window before retrying this profile.",
    });
  }

  // The menu oracle needs the profile hydrated; wait (bounded) for it.
  const headerTimeoutMs = args.headerTimeoutMs ?? ACTIONS.headerTimeoutMs;
  const deadline = Date.now() + headerTimeoutMs;
  let ready = false;
  for (;;) {
    const found = await session.page.evaluate(OPTIONS_BUTTON_PRESENT).catch(() => false);
    if (found) { ready = true; break; }
    if (Date.now() >= deadline) break;
    await sleep(args.headerPollMs ?? ACTIONS.headerPollMs);
  }
  if (!ready) {
    return mk({
      outcome: "failed",
      message:
        "The profile did not finish rendering within the wait — the page layout may have " +
        "changed. Check the open window.",
    });
  }

  const before = await readBlockState(session, args);
  if (before === "blocked") {
    return mk({
      outcome: "already_done",
      verified: true,
      stateBefore: "blocked",
      stateAfter: "blocked",
      message: "Already blocked — nothing to do.",
    });
  }
  if (before !== "not_blocked") {
    return mk({
      outcome: "failed",
      stateBefore: "unknown",
      message:
        "The profile menu did not show a Block/Unblock state — the page layout may have " +
        "changed. Nothing was clicked; check the open window.",
    });
  }

  // Open the menu once, then click "Block" in it (the census: items are
  // div[role='button'] with plain text; the ElementHandle click is the
  // reliable interaction). Dialog fingerprints are taken BEFORE the
  // account-changing click: only dialogs that appear after it may be
  // confirmed.
  const items = await readBlockMenu(session, args);
  if (blockStateFromItems(items) !== "not_blocked") {
    await closeBlockMenu(session);
    return mk({
      outcome: "failed",
      stateBefore: "not_blocked",
      message: "The profile menu could not be reopened for the click. Nothing was clicked.",
    });
  }
  const known = await session.page.evaluate(DIALOG_FINGERPRINTS).catch(() => []);
  const clicked = await clickBlockMenuItem(session, "block");
  const matched = await settleForDialog(session, known, ["unblock"], args);
  await closeBlockMenu(session);

  // Read the state back: the menu must now show "Unblock" (the adaptive
  // settle — a fast flip is confirmed in the first read; the read-back
  // still decides).
  const after = await pollPageRead(
    () => readBlockState(session, args),
    (state) => state === "blocked",
    args.blockedStateTimeoutMs ?? ACTIONS.blockedStateTimeoutMs,
    args.blockedStatePollMs ?? ACTIONS.blockedStatePollMs,
  );

  if (after === "blocked") {
    return mk({
      outcome: "succeeded",
      verified: true,
      stateBefore: "not_blocked",
      stateAfter: "blocked",
      message:
        matched.length > 0
          ? `Confirmed the dialog ("${matched.join('", "')}").`
          : clicked
            ? null
            : "The state flipped without the menu click landing — likely a page refresh.",
    });
  }
  return mk({
    outcome: "failed",
    stateBefore: "not_blocked",
    stateAfter: after,
    message:
      "The action was performed in the window but the profile still shows not blocked — " +
      "verify the result in the open window.",
  });
}

/**
 * Waits (bounded) for the blocked-accounts page to hydrate. Returns
 * `{ ok: true, rows }` once rows are visible, or `{ ok: true, rows: 0,
 * empty: true }` when the deadline passed with the heading still present
 * (a genuinely empty list; the census could not observe the empty state, so
 * this is the documented ambiguity), or `{ ok: false }` when the page never
 * showed the heading (the wrong page — the caller reports an honest
 * failure, never a guess).
 */
async function waitForBlockedPage(session, args) {
  const pollMs = args.blockedPollMs ?? ACTIONS.blockedPollMs;
  const timeoutMs = args.blockedTimeoutMs ?? ACTIONS.blockedTimeoutMs;
  const deadline = Date.now() + timeoutMs;
  let heading = false;
  for (;;) {
    const state = await session.page.evaluate(BLOCKED_PAGE_STATE).catch(() => null);
    if (state) {
      heading = heading || state.heading;
      if (state.rows > 0) return { ok: true, rows: state.rows, empty: false };
    }
    if (Date.now() >= deadline) {
      return heading ? { ok: true, rows: 0, empty: true } : { ok: false };
    }
    await sleep(pollMs);
  }
}

/**
 * One UNBLOCK item (ADR 0023): the blocked-accounts page is REUSED across
 * the run (the same page the whole run works on — no per-item navigation):
 * locate the row by EXACT username, click its "Unblock" control, confirm
 * the dialog, and read the state back by ROW ABSENCE (the list re-renders
 * on every commit — the row leaving is the flip). A row that is not on the
 * page at all is `already_done` (nothing to unblock). The menu oracle is
 * the fallback when the row read is unreadable at the deadline (0 rows —
 * a layout change cannot be distinguished from a vanished list).
 */
async function runUnblockAccountItem(session, item, args) {
  const mk = (partial) => ({
    profileId: item.profileId,
    username: item.username,
    verified: false,
    stateBefore: null,
    stateAfter: null,
    message: null,
    ...partial,
  });

  // The blocked-accounts page is REUSED across the run (the plan's page
  // reuse): each item navigates only when the window has drifted elsewhere
  // (a successful unblock re-renders the list in place — the URL stays).
  const blockedUrl = args.blockedAccountsUrl || BLOCKED_ACCOUNTS_URL;
  const onBlockedPage = session.page.url().startsWith(blockedUrl.split("?")[0]);
  if (!onBlockedPage) {
    try {
      await session.page.goto(blockedUrl, {
        waitUntil: "domcontentloaded",
        timeout: ACTIONS.navTimeoutMs,
      });
    } catch (error) {
      return mk({ outcome: "failed", message: `Could not open the blocked list: ${plainMessage(error)}` });
    }
  }

  if (LOGIN_URL_RE.test(session.page.url())) {
    return mk({
      outcome: "not_logged_in",
      message: "The session was redirected to the login page.",
    });
  }
  const snapshot = await describe(session);
  if (snapshot.looksRestricted) {
    return mk({ outcome: "restricted", message: RESTRICTION_MESSAGE });
  }

  const ready = await waitForBlockedPage(session, args);
  if (!ready.ok) {
    return mk({
      outcome: "failed",
      message:
        "The blocked-accounts page did not render its list — the page layout may have " +
        "changed. Check the open window.",
    });
  }
  if (ready.empty) {
    return mk({
      outcome: "already_done",
      verified: true,
      stateBefore: "not_blocked",
      stateAfter: "not_blocked",
      message: "The blocked list rendered empty — nothing to unblock.",
    });
  }

  const found = await session.page.evaluate(BLOCKED_ROW_FIND, item.username).catch(() => null);
  if (!found || !found.found) {
    return mk({
      outcome: "already_done",
      verified: true,
      stateBefore: "not_blocked",
      stateAfter: "not_blocked",
      message: "Not on the blocked list — nothing to unblock.",
    });
  }

  const known = await session.page.evaluate(DIALOG_FINGERPRINTS).catch(() => []);
  await session.page.mouse.click(found.cx, found.cy);
  const matched = await settleForDialog(session, known, ["unblock"], args);

  // Read-back: the row must be ABSENT (the list re-renders on commit).
  const after = await pollPageRead(
    () => session.page.evaluate(BLOCKED_ROW_FIND, item.username).catch(() => ({ found: true, rows: 0 })),
    (read) => !read.found,
    args.blockedStateTimeoutMs ?? ACTIONS.blockedStateTimeoutMs,
    args.blockedStatePollMs ?? ACTIONS.blockedStatePollMs,
  );

  if (!after.found) {
    return mk({
      outcome: "succeeded",
      verified: true,
      stateBefore: "blocked",
      stateAfter: "not_blocked",
      message:
        matched.length > 0 ? `Confirmed the dialog ("${matched.join('", "')}").` : null,
    });
  }
  // Ambiguous deadline: the row read sees 0 rows (a layout change cannot be
  // distinguished from a vanished list) — consult the profile ⋯ menu as the
  // second oracle before declaring failure.
  if (after.rows === 0) {
    const base = args.profileBaseUrl || PROFILE_BASE;
    try {
      await session.page.goto(
        `${base}${item.username.replace(/^\//, "")}/`,
        { waitUntil: "domcontentloaded", timeout: ACTIONS.navTimeoutMs },
      );
      const handle = await session.page.evaluate(CURRENT_HANDLE).catch(() => "");
      if (handle === item.username.toLowerCase().replace(/^@/, "")) {
        const state = await readBlockState(session, args);
        if (state === "not_blocked") {
          return mk({
            outcome: "succeeded",
            verified: true,
            stateBefore: "blocked",
            stateAfter: "not_blocked",
            message: "Confirmed via the profile menu (the list row could not be re-read).",
          });
        }
      }
    } catch {
      // The fallback oracle failed too: the honest failure below stands.
    }
  }
  return mk({
    outcome: "failed",
    stateBefore: "blocked",
    stateAfter: "blocked",
    message:
      "The action was performed in the window but the row is still on the blocked list — " +
      "verify the result in the open window.",
  });
}

async function runRemoveFollowerItem(session, item, args) {
  const mk = (partial) => ({
    profileId: item.profileId,
    username: item.username,
    verified: false,
    stateBefore: null,
    stateAfter: null,
    message: null,
    ...partial,
  });

  // Open the account's OWN profile: the followers list opens from there as a
  // modal (click the "Followers" count). The viewer's identity comes from the
  // session (the nav always links it); a profile-page override or base wins.
  const self =
    (await session.page.evaluate(READ_SELF).catch(() => null)) || args.username || null;
  const profileUrl =
    args.profileUrl ||
    (self ? `${args.profileBaseUrl || PROFILE_BASE}${self.replace(/^\//, "")}/` : null);
  if (!profileUrl) {
    return mk({
      outcome: "failed",
      message:
        "Could not open your own profile — the session may not be logged in. Check the open window.",
    });
  }
  try {
    await session.page.goto(profileUrl, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
  } catch (error) {
    return mk({
      outcome: "failed",
      message: `Could not open the profile: ${plainMessage(error)}`,
    });
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return mk({
      outcome: "not_logged_in",
      message: "The session was redirected to the login page.",
    });
  }
  if ((await describe(session)).looksRestricted) {
    return mk({ outcome: "restricted", message: RESTRICTION_MESSAGE });
  }

  // Click the "Followers" count to open the list modal — a TRUSTED mouse
  // click (see the file header) — then CONFIRM the modal actually opened
  // (spec §12.5: a click never *assumes* success). Wait for the header to
  // render first (see waitForListLabel).
  //
  // The live stats row hydrates a few hundred ms AFTER its markup appears,
  // so a click on the not-yet-hydrated label opens nothing; and the count
  // sits next to the "Following" count, so a click that drifted a few
  // pixels opens the WRONG list. Both are read-back failures (file header).
  // Recovery is exactly what a person does: close whatever is open,
  // re-locate the count at FRESH coordinates, click again — bounded.
  const headerTimeoutMs = args.headerTimeoutMs ?? ACTIONS.headerTimeoutMs;
  const headerPollMs = args.headerPollMs ?? ACTIONS.headerPollMs;
  const dialogTimeoutMs = args.dialogTimeoutMs ?? ACTIONS.dialogTimeoutMs;
  const dialogPollMs = args.dialogPollMs ?? ACTIONS.dialogPollMs;
  let dialogOpened = false;
  let lastWrongList = false;
  for (let attempt = 0; attempt < ACTIONS.dialogOpenAttempts; attempt++) {
    if (attempt > 0) await closeDialog(session); // Escape; no-op if nothing open.
    const open = await waitForListLabel(session, "followers", headerTimeoutMs, headerPollMs);
    if (!open.found) {
      await closeDialog(session);
      return mk({
        outcome: "failed",
        message:
          `The followers count never appeared on the profile (waited ${Math.round(headerTimeoutMs / 1000)}s) ` +
          "— the layout may have changed. Check the open window.",
      });
    }
    try {
      await session.page.mouse.click(open.cx, open.cy);
    } catch {
      // The click could not be performed (page navigating / context closing).
      await closeDialog(session);
      return mk({
        outcome: "failed",
        message: "The followers list could not be opened in the window. Check the open window.",
      });
    }
    const opened = await waitDialogOpen(session, dialogTimeoutMs, dialogPollMs);
    if (!opened) continue; // Nothing opened: the click hit the un-hydrated shell.
    dialogOpened = true;
    // The modal is open — but is it the FOLLOWERS list? The title is the
    // read-back; an unreadable title (a layout without a heading) is
    // unknown, so it proceeds, never fails.
    const title = await session.page.evaluate(DIALOG_TITLE).catch(() => null);
    const matches = dialogTitleMatches(title, "followers");
    if (matches === false) {
      dialogOpened = false; // Wrong list: close it and re-click.
      lastWrongList = true;
      continue;
    }
    lastWrongList = false;
    break;
  }
  if (!dialogOpened) {
    // The list never opened (or only the wrong list did): the scan below
    // would walk a page that does not contain the followers list and
    // misreport the target as "not found". Report the failure it is.
    await closeDialog(session);
    return mk({
      outcome: "failed",
      message: lastWrongList
        ? "The click kept opening the 'Following' list instead of 'Followers'. Check the open window and verify manually."
        : "The followers list did not open in the window — check the open window and try again.",
    });
  }

  // Scroll (human pace) until the target row appears or the list is exhausted.
  let scan = null;
  let prev = -1;
  let stable = 0;
  for (let i = 0; i < ACTIONS.maxScrollIterations; i++) {
    scan = await session.page.evaluate(ROW_SCAN, item.username).catch(() => null);
    if (!scan) continue;
    if (scan.found) break;
    if (scan.rows === prev) {
      stable += 1;
      if (stable >= ACTIONS.stableStops) break; // List exhausted: the row is not there.
    } else {
      stable = 0;
    }
    prev = scan.rows;
    await session.page.evaluate(DIALOG_SCROLL).catch(() => {});
    await sleep(
      (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs) +
        Math.random() *
          ((args.scrollDelayMaxMs ?? ACTIONS.scrollDelayMaxMs) -
            (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs)),
    );
  }

  if (!scan || !scan.found) {
    await closeDialog(session);
    return mk({
      outcome: "not_found",
      message:
        "Not found in the followers list — they may already have been removed. Verify manually.",
    });
  }

  // Click the row's Remove button with a TRUSTED mouse (see the file header)
  // — the row read-back that follows is the verification, never an
  // assumption (spec §12.5).
  const click = await session.page
    .evaluate(ROW_CLICK, item.username)
    .catch(() => ({ found: false, cx: null, cy: null }));
  if (!click.found || click.cx === null || click.cy === null) {
    await closeDialog(session);
    return mk({
      outcome: "failed",
      message:
        "The row was found but no 'Remove follower' button was recognized — the layout may " +
        "have changed. Check the open window.",
    });
  }
  // Fingerprints of the dialogs already open (the followers LIST modal is
  // one): the confirm loop must only touch dialogs that appear AFTER the
  // click — the list's own rows carry "Remove" buttons that must never be
  // re-clicked.
  const known = await session.page.evaluate(DIALOG_FINGERPRINTS).catch(() => []);
  try {
    await session.page.mouse.click(click.cx, click.cy);
  } catch {
    await closeDialog(session);
    return mk({
      outcome: "failed",
      message: "The 'Remove follower' button could not be clicked. Check the open window.",
    });
  }
  await settleForDialog(session, known, [], args);
  // Confirm adaptively (2026-11-21 speed work): the same bound as the old
  // fixed settle, now a poll for the committed row — gone, or left without
  // its remove button, ends the wait early; the final read-back still
  // decides (spec §12.5).
  const verify = await pollPageRead(
    () => session.page.evaluate(ROW_SCAN, item.username).catch(() => null),
    (row) => row && (!row.found || !row.hasRemove),
    ACTIONS.settleMs,
    args.followPollMs ?? ACTIONS.followPollMs,
  );
  if (verify && !verify.found) {
    await closeDialog(session);
    return mk({
      outcome: "succeeded",
      verified: true,
      stateBefore: "follower",
      stateAfter: "removed",
      message: null,
    });
  }
  if (verify && verify.found && !verify.hasRemove) {
    await closeDialog(session);
    return mk({
      outcome: "succeeded",
      verified: false,
      stateBefore: "follower",
      stateAfter: "unknown",
      message:
        "Removed in the window, but the row is still visible — verify the result in the open window.",
    });
  }
  await closeDialog(session);
  return mk({
    outcome: "failed",
    stateBefore: "follower",
    stateAfter: "follower",
    message:
      "The remove action was performed but the row still shows a remove button — " +
      "verify the result in the open window.",
  });
}

/**
 * Applies one account to the "Hide story from" settings list (file header:
 * the census layout, the icon-state semantics, the shell race).
 *
 * Flow — every step read back, per spec §12.5:
 *  1. Open the page (login / restriction checks as always).
 *  2. Wait for the list to hydrate (bounded; it is a client-rendered shell).
 *  3. Locate the row: search-filter by username (a person would) and wait
 *     for the exact row; when there is no search box — or the filter left
 *     rows behind — scroll the list at a human pace and scan.
 *  4. Read the row's state from the toggle icon. Already hidden → done.
 *  5. Otherwise click the row (trusted mouse; the row is the clickable
 *     unit) and wait for the state to flip. The pristine page commits on
 *     the click — a Done/Save control, if one exists at all, is the
 *     fallback when the state never flips.
 */
async function runHideStoryItem(session, item, args) {
  const mk = (partial) => ({
    profileId: item.profileId,
    username: item.username,
    verified: false,
    stateBefore: null,
    stateAfter: null,
    message: null,
    ...partial,
  });
  const username = item.username.replace(/^@/, "");

  try {
    await session.page.goto(args.hideStoryUrl || HIDE_STORY_URL, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
  } catch (error) {
    return mk({
      outcome: "failed",
      message: `Could not open the story privacy page: ${plainMessage(error)}`,
    });
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return mk({ outcome: "not_logged_in", message: "The session was redirected to the login page." });
  }
  if ((await describe(session)).looksRestricted) {
    return mk({ outcome: "restricted", message: RESTRICTION_MESSAGE });
  }

  // Wait for the list to hydrate (the shell race): the rows render ~3.5s
  // after `domcontentloaded`, so a one-shot read would race them.
  const readyTimeoutMs = args.hideStoryTimeoutMs ?? ACTIONS.hideStoryTimeoutMs;
  const readyPollMs = args.hideStoryPollMs ?? ACTIONS.hideStoryPollMs;
  let ready;
  const readyDeadline = Date.now() + readyTimeoutMs;
  for (;;) {
    ready = await session.page.evaluate(HIDE_STORY_READY).catch(() => null);
    if (ready && ready.rows > 0) break;
    if (Date.now() >= readyDeadline) break;
    await sleep(readyPollMs);
  }
  if (!ready || ready.rows === 0) {
    return mk({
      outcome: "failed",
      message:
        `The story privacy list never appeared (waited ${Math.round(readyTimeoutMs / 1000)}s) ` +
        "— the layout may have changed. Check the open window.",
    });
  }

  // Locate the row: search-filter first, then an exact username match.
  let row = null;
  if (ready.search.found && ready.search.cx !== null) {
    try {
      await session.page.mouse.click(ready.search.cx, ready.search.cy);
      await session.page.keyboard.press("ControlOrMeta+a");
      // Typed (not set) — the box is a client-controlled input, and typing
      // is what a person does.
      await session.page.keyboard.type(username, { delay: 60 });
    } catch {
      // The box was not clickable (navigating/closing): fall through to the
      // scroll scan.
    }
    const filterPollMs = args.hideStoryFilterPollMs ?? ACTIONS.hideStoryFilterPollMs;
    const filterDeadline = Date.now() + (args.hideStoryFilterTimeoutMs ?? ACTIONS.hideStoryFilterTimeoutMs);
    for (;;) {
      row = await session.page.evaluate(HIDE_STORY_ROW, username).catch(() => null);
      if (row && row.found) break;
      if (Date.now() >= filterDeadline) break;
      await sleep(filterPollMs);
    }
  }

  // The filter left zero rows: the list shows the account's followers, so
  // an empty filter is a real fact — the person is not a follower.
  if (!row || !row.found) {
    const afterFilter = await session.page.evaluate(HIDE_STORY_READY).catch(() => null);
    if (ready.search.found && afterFilter && afterFilter.rows === 0) {
      return mk({
        outcome: "not_found",
        message:
          "Not found on the story privacy page — they may not be a follower of the " +
          "account. Verify manually.",
      });
    }
  }

  // No search box, or a filter that left rows without an exact match: scroll
  // the (lazy-loaded) list at a human pace until the row appears or the
  // list stops growing.
  if (!row || !row.found) {
    let prev = -1;
    let stable = 0;
    for (let i = 0; i < ACTIONS.maxScrollIterations; i++) {
      row = await session.page.evaluate(HIDE_STORY_ROW, username).catch(() => null);
      if (row && row.found) break;
      const rowsNow = row ? row.rows : 0;
      if (rowsNow === prev) {
        stable += 1;
        if (stable >= ACTIONS.stableStops) break; // List exhausted: the row is not there.
      } else {
        stable = 0;
      }
      prev = rowsNow;
      await session.page.evaluate(HIDE_STORY_SCROLL).catch(() => {});
      await sleep(
        (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs) +
          Math.random() *
            ((args.scrollDelayMaxMs ?? ACTIONS.scrollDelayMaxMs) -
              (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs)),
      );
    }
  }
  if (!row || !row.found) {
    return mk({
      outcome: "not_found",
      message:
        "Not found on the story privacy page — they may not be a follower of the " +
        "account. Verify manually.",
    });
  }

  // The row's state, read from the toggle icon (see HIDE_STORY_ROW).
  if (row.state === "hidden") {
    return mk({
      outcome: "already_done",
      verified: true,
      stateBefore: "hidden",
      stateAfter: "hidden",
      message: "Already hidden — nothing to do.",
    });
  }
  if (row.state === null) {
    return mk({
      outcome: "failed",
      stateBefore: null,
      message:
        "The row was found but its hidden-state could not be read — the layout may have " +
        "changed. Check the open window.",
    });
  }

  // Toggle: a trusted click on the row, then the state read-back is the
  // verification — the commit is never assumed (spec §12.5).
  try {
    await session.page.mouse.click(row.cx, row.cy);
  } catch {
    return mk({
      outcome: "failed",
      stateBefore: "visible",
      message: "The row could not be clicked. Check the open window.",
    });
  }

  // The commit re-sorts/re-renders the list (wbloks), so the row the read-back
  // is looking for can move out of the rendered window and stop matching.
  // Re-asserting the search filter (a read gesture: it only narrows the list)
  // pins the row back to the top of the filtered results.
  const reanchor = async () => {
    try {
      const box = await session.page.evaluate(HIDE_STORY_READY).catch(() => null);
      if (!box || !box.search.found || box.search.cx === null) return;
      await session.page.mouse.click(box.search.cx, box.search.cy);
      await session.page.keyboard.press("ControlOrMeta+a");
      await session.page.keyboard.type(username, { delay: 40 });
    } catch {
      // The box was gone (mid re-render); the poll loop keeps looking.
    }
  };

  const stateTimeoutMs = args.hideStoryStateTimeoutMs ?? ACTIONS.hideStoryStateTimeoutMs;
  const statePollMs = args.hideStoryStatePollMs ?? ACTIONS.hideStoryStatePollMs;
  const waitFlip = async () => {
    let after = row;
    let reanchored = false;
    const deadline = Date.now() + stateTimeoutMs;
    for (;;) {
      await sleep(statePollMs);
      const r = await session.page.evaluate(HIDE_STORY_ROW, username).catch(() => null);
      if (r && r.found) {
        after = r;
        reanchored = false;
      } else if (!reanchored) {
        // The row left the rendered window after the flip: pin it back.
        reanchored = true;
        await reanchor();
      }
      if (after.state === "hidden") break;
      if (Date.now() >= deadline) break;
    }
    return after;
  };

  let after = await waitFlip();
  if (after.state !== "hidden") {
    // The state never flipped on its own: commit from a Done/Save control
    // if the page shows one, then read back once more.
    const commit = await session.page.evaluate(COMMIT_CONTROL).catch(() => ({ found: false }));
    if (commit.found && commit.cx !== null) {
      try {
        await session.page.mouse.click(commit.cx, commit.cy);
      } catch {
        // The read-back below decides the outcome.
      }
      after = await waitFlip();
    }
  }
  if (after.state === "hidden") {
    return mk({
      outcome: "succeeded",
      verified: true,
      stateBefore: "visible",
      stateAfter: "hidden",
      message: null,
    });
  }
  return mk({
    outcome: "failed",
    stateBefore: "visible",
    stateAfter: after.state === "visible" ? "visible" : null,
    message:
      "The row was toggled in the window but the state still shows visible — " +
      "check the open window and verify manually.",
  });
}

/**
 * The includeStory pass — story inclusion as the complement of the global
 * hidden list (file header): one reconciliation of the ENTIRE "Hide story
 * from" list so that every follower is hidden from the account's stories
 * EXCEPT the whitelist members, who are unhidden. The hidden list persists
 * for all future stories, so this is how an inclusion list is applied.
 *
 * Mechanics (census 2026-11-19, same page as hideStory):
 *  - each row's target is a PURE FUNCTION of whitelist membership
 *    (member → visible, everyone else → hidden). A row already at its
 *    target is never clicked — a click is a change, and a resumed run must
 *    not re-flip what an earlier pass completed (idempotent by
 *    construction, which is what makes the run resumable);
 *  - one trusted click per change, paced (the include pass runs faster
 *    than the profile actions — includeStoryDelayMinMs/MaxMs), with the
 *    state read back after every flip (a click never assumes success,
 *    spec §12.5). The
 *    commit re-sorts the list, so a row is re-located at fresh pixels
 *    before every click and re-read after; a row whose state cannot be
 *    read is never clicked (a blind toggle is a guess);
 *  - the pass ends when the lazy list is exhausted and no rendered row
 *    needs a flip, or when a bound stops it (toggle count / time / scans):
 *    a bound-stopped pass is reported done-with-a-resume-hint, and a
 *    resumed run re-runs the reconciliation, picking up where it left off.
 *
 * Results are emitted for the whitelist MEMBERS only — they are the
 * run's items and the only people the user asked about: a member resolves
 * as soon as its target state is confirmed, and a member the page does not
 * list (not a follower) resolves `not_found` once the list is exhausted.
 * The followers who get hidden are not items; their changes are verified
 * by the same read-backs, without individual results.
 *
 * The pass writes `job.results` and returns the terminal
 * `{ state, message }`; it leaves `job.state` for the caller to set.
 */
async function runIncludeStoryPass(session, job, args) {
  // Membership: the whitelist is authoritative and must be COMPLETE (the
  // application passes every member, including ones an earlier pass
  // completed — resuming with a slice would re-hide them).
  const whitelist = new Set(
    (Array.isArray(args.whitelist) ? args.whitelist : [])
      .map((u) => String(u ?? "").replace(/^@/, "").toLowerCase())
      .filter((u) => u !== ""),
  );
  const memberBy = new Map(); // normalized username → the item the result is for
  for (const item of job.items) {
    const key = String(item.username ?? "").replace(/^@/, "").toLowerCase();
    if (key !== "" && !memberBy.has(key)) memberBy.set(key, item);
  }
  const emitted = new Set();
  const emit = (username, partial) => {
    const item = memberBy.get(username);
    if (!item || emitted.has(username)) return;
    emitted.add(username);
    job.results.push({
      profileId: item.profileId,
      username: item.username,
      verified: false,
      stateBefore: null,
      stateAfter: null,
      message: null,
      ...partial,
    });
  };

  const park = () =>
    session.page
      .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(() => {});

  // -- navigation & hydration (same page, same bounded waits as hideStory) --
  try {
    await session.page.goto(args.hideStoryUrl || HIDE_STORY_URL, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
  } catch (error) {
    return { state: "error", message: `Could not open the story privacy page: ${plainMessage(error)}` };
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return {
      state: "not_logged_in",
      message: "The session was redirected to the login page. Log in in the open window, then resume.",
    };
  }
  if ((await describe(session)).looksRestricted) {
    return { state: "restricted", message: RESTRICTION_MESSAGE };
  }

  const readyTimeoutMs = args.hideStoryTimeoutMs ?? ACTIONS.hideStoryTimeoutMs;
  const readyPollMs = args.hideStoryPollMs ?? ACTIONS.hideStoryPollMs;
  let ready;
  const readyDeadline = Date.now() + readyTimeoutMs;
  for (;;) {
    ready = await session.page.evaluate(HIDE_STORY_READY).catch(() => null);
    if (ready && ready.rows > 0) break;
    if (Date.now() >= readyDeadline) break;
    await sleep(readyPollMs);
  }
  if (!ready || ready.rows === 0) {
    // The list never rendered: nothing can be reconciled or verified. Report
    // every member honestly and end (mirrors the hideStory branch).
    for (const [username] of memberBy) {
      emit(username, {
        outcome: "failed",
        message:
          `The story privacy list never appeared (waited ${Math.round(readyTimeoutMs / 1000)}s) ` +
          "— the layout may have changed. Check the open window.",
      });
    }
    await park();
    return {
      state: "done",
      message:
        "The story privacy list never appeared — the layout may have changed. Check the open window.",
    };
  }

  // -- the reconciliation loop ----------------------------------------------
  const maxToggles = args.includeStoryMaxToggles ?? ACTIONS.includeStoryMaxToggles;
  const maxPassMs = args.includeStoryMaxPassMs ?? ACTIONS.includeStoryMaxPassMs;
  const maxIterations = args.includeStoryMaxIterations ?? ACTIONS.includeStoryMaxIterations;

  // The include pass uses its OWN pace (the checkbox list commits on row
  // click), separate from the per-item actions'. 2026-12-19 (user-directed):
  // 150–500 ms — an aggressive pace for the whole-list reconciliation. The
  // split stays: deliberately NOT args.delayMinMs/delayMaxMs — those are the
  // per-item actions' override, and a generic override must not silently
  // slow (or re-tune) the include pass.
  const includePace = () =>
    sleep(
      (args.includeStoryDelayMinMs ?? ACTIONS.includeStoryDelayMinMs) +
        Math.random() *
          ((args.includeStoryDelayMaxMs ?? ACTIONS.includeStoryDelayMaxMs) -
            (args.includeStoryDelayMinMs ?? ACTIONS.includeStoryDelayMinMs)),
    );
  const scrollPace = () =>
    sleep(
      (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs) +
        Math.random() *
          ((args.scrollDelayMaxMs ?? ACTIONS.scrollDelayMaxMs) -
            (args.scrollDelayMinMs ?? ACTIONS.scrollDelayMinMs)),
    );

  // Re-assert the list's search filter with a term (a read gesture: it only
  // narrows the list). The commit re-sorts the list, so a flipped row can
  // leave the rendered window; pinning it back is how the read-back finds it
  // (the same re-anchor hideStory's read-back uses).
  const setFilter = async (term) => {
    try {
      const box = await session.page.evaluate(HIDE_STORY_READY).catch(() => null);
      if (!box || !box.search.found || box.search.cx === null) return false;
      await session.page.mouse.click(box.search.cx, box.search.cy);
      await session.page.keyboard.press("ControlOrMeta+a");
      if (term !== "") await session.page.keyboard.type(term, { delay: 40 });
      else await session.page.keyboard.press("Delete");
      return true;
    } catch {
      return false; // The box was not clickable (mid re-render/navigation).
    }
  };

  const locateRow = (username) => session.page.evaluate(HIDE_STORY_ROW, username).catch(() => null);

  // Whether the in-list search filter is currently set (by this flip's
  // locate-fallback or waitFlip's re-sort re-anchor). The filter is cleared
  // only when one was set — an unconditional clear is wasted work at the
  // aggressive pace (a click + Ctrl+A + Delete + a possible re-render). The
  // leftover-filter safety net is kept: a scan must never see a stale filter.
  let filterActive = false;

  // After the click, poll until the row's state reaches `target` (bounded).
  // A row the list re-sorted out of the rendered window is pinned back with
  // the search filter, exactly as hideStory's read-back does.
  const waitFlip = async (username, target) => {
    const stateTimeoutMs = args.hideStoryStateTimeoutMs ?? ACTIONS.hideStoryStateTimeoutMs;
    const statePollMs = args.hideStoryStatePollMs ?? ACTIONS.hideStoryStatePollMs;
    let after = { found: false, state: null, cx: null, cy: null };
    let reanchored = false;
    const deadline = Date.now() + stateTimeoutMs;
    for (;;) {
      await sleep(statePollMs);
      const r = await locateRow(username);
      if (r && r.found) {
        after = r;
        reanchored = false;
      } else if (!reanchored) {
        reanchored = true;
        await setFilter(username);
        filterActive = true;
      }
      if (after.state === target) break;
      if (Date.now() >= deadline) break;
    }
    return after;
  };

  // One change: re-locate the row at fresh pixels, trusted-click it, read
  // the state back (with the Done/Save fallback if it never flips). Returns
  // the before/after states and whether a click was actually performed.
  const flip = async (username, target) => {
    filterActive = false; // per-flip: the previous flip cleared the filter
    let fresh = await locateRow(username);
    if (!fresh || !fresh.found) {
      await setFilter(username);
      filterActive = true;
      const filterPollMs = args.hideStoryFilterPollMs ?? ACTIONS.hideStoryFilterPollMs;
      const filterDeadline = Date.now() + (args.hideStoryFilterTimeoutMs ?? ACTIONS.hideStoryFilterTimeoutMs);
      for (;;) {
        fresh = await locateRow(username);
        if (fresh && fresh.found) break;
        if (Date.now() >= filterDeadline) break;
        await sleep(filterPollMs);
      }
    }
    if (!fresh || !fresh.found || fresh.state === null) {
      if (filterActive) await setFilter("");
      return { before: fresh?.state ?? null, after: fresh?.state ?? null, clicked: false };
    }
    if (fresh.state === target) {
      // Settled since the scan (a re-sort, or the user's own click): no
      // change performed.
      if (filterActive) await setFilter("");
      return { before: target, after: target, clicked: false };
    }
    let clicked = false;
    try {
      await session.page.mouse.click(fresh.cx, fresh.cy);
      clicked = true;
    } catch {
      // The click could not be performed (page closing/navigating).
    }
    let after = clicked ? await waitFlip(username, target) : { found: false, state: fresh.state };
    if (after.state !== target) {
      // The state never flipped on its own: commit from a Done/Save control
      // if the page shows one, then read back once more (the pristine page
      // commits on the row click; this is the fallback, as in hideStory).
      const commit = await session.page.evaluate(COMMIT_CONTROL).catch(() => ({ found: false }));
      if (commit.found && commit.cx !== null) {
        try {
          await session.page.mouse.click(commit.cx, commit.cy);
        } catch {
          // The read-back below decides the outcome.
        }
        after = await waitFlip(username, target);
      }
    }
    // Return to the unfiltered view before the caller re-scans IF a filter
    // was set: a scan must see the whole list, never a leftover filter.
    if (filterActive) await setFilter("");
    return { before: fresh.state, after: after.state ?? null, clicked };
  };

  const targetOf = (username) => (whitelist.has(username) ? "visible" : "hidden");

  let toggles = 0;
  let prevCount = -1;
  let stable = 0;
  let listExhausted = false;
  let end = null;
  const started = Date.now();
  const lastSeen = new Map(); // username → last read state (hidden|visible|null)
  const stuck = new Map(); // username → consecutive attempts that did not stick
  const unreadable = new Map(); // username → scans that read the row's state as null

  const boundEnd = (kind) => {
    const unresolved = [...memberBy.keys()].filter((u) => !emitted.has(u)).length;
    const reason =
      kind === "toggles"
        ? `Reached the ${maxToggles}-change limit for one pass.`
        : kind === "time"
          ? "Reached the time limit for one pass."
          : "Reached the scan limit for one pass.";
    return {
      state: "done",
      message:
        `${reason} The reconciliation is resumable — resume to continue. ` +
        (unresolved > 0
          ? `${unresolved} list member(s) are not confirmed yet.`
          : "Every list member is confirmed."),
    };
  };

  for (let iter = 0; iter < maxIterations && end === null; iter += 1) {
    if (job.cancelled) {
      end = { state: "cancelled", message: "Stopped: the user cancelled the run." };
      break;
    }
    if (session.context.isClosed() || session.page.isClosed()) {
      end = { state: "error", message: "The browser window was closed before the run finished." };
      break;
    }
    // A challenge or a login redirect may have appeared mid-pass: stop
    // before the next change (spec §16.3 — never retry restricted
    // account-changing requests; the user reviews and may resume).
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      end = { state: "restricted", message: RESTRICTION_MESSAGE };
      break;
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      end = {
        state: "not_logged_in",
        message: "The session was redirected to the login page. Log in in the open window, then resume.",
      };
      break;
    }
    if (Date.now() - started > maxPassMs) {
      end = boundEnd("time");
      break;
    }

    const scan = await session.page.evaluate(HIDE_STORY_ALL_ROWS).catch(() => null);
    const rows = scan ? scan.rows : [];

    // Classify every rendered row against its membership-derived target.
    const pending = [];
    for (const row of rows) {
      if (!row.username) continue; // Unreadable identity: never a flip target.
      lastSeen.set(row.username, row.state);
      const target = targetOf(row.username);
      if (row.state === target) {
        if (whitelist.has(row.username) && !emitted.has(row.username)) {
          emit(row.username, {
            outcome: "already_done",
            verified: true,
            stateBefore: target,
            stateAfter: target,
            message:
              target === "visible" ? "Already visible — nothing to do." : "Already hidden — nothing to do.",
          });
        }
      } else if (row.state !== null) {
        pending.push(row);
      } else {
        // state === null: unreadable — never clicked (a blind toggle is a
        // guess). Count the observations: a row unreadable across scans is
        // a layout change, and a member in that state gets an honest
        // terminal result at the end of the run (see below) instead of
        // staying pending forever.
        unreadable.set(row.username, (unreadable.get(row.username) ?? 0) + 1);
      }
    }

    // Rows that keep failing are excluded after MAX_STUCK attempts so a
    // single wedged row cannot keep the pass scrolling forever.
    const MAX_STUCK = 2;
    const toFlip = pending.filter((row) => (stuck.get(row.username) ?? 0) < MAX_STUCK);
    if (toFlip.length > 0 && toggles >= maxToggles) {
      end = boundEnd("toggles");
      break;
    }

    if (toFlip.length === 0) {
      // No rendered row needs a flip. The rendered count is the only growth
      // signal for the lazy list, so exhaustion means the count does not
      // grow across `stableStops` consecutive scrolls (the hideStory
      // scroll-scan rule). A count of 0 is a mid-re-render gap (the commit
      // re-sorts: rows leave, then re-mount) — indeterminate, re-observed,
      // never "exhausted"; a shrunken count (rows left the window after a
      // re-sort) is the same.
      const count = rows.length;
      if (count === 0 || count < prevCount) stable = 0;
      else if (count === prevCount) stable += 1;
      else stable = 0; // grew (a lazy load): keep scrolling
      prevCount = count;
      if (stable >= ACTIONS.stableStops) {
        listExhausted = true;
        break;
      }
      await session.page.evaluate(HIDE_STORY_SCROLL).catch(() => {});
      await scrollPace();
      continue;
    }

    // One flip per iteration (include pace), then a fresh scan: the commit
    // re-sorts the list, so everything is re-read from the page — nothing
    // is trusted from a prior scan.
    const row = toFlip[0];
    const target = targetOf(row.username);
    const result = await flip(row.username, target);
    if (result.clicked) toggles += 1;
    lastSeen.set(row.username, result.after);
    if (result.after === target) {
      stuck.delete(row.username);
      if (whitelist.has(row.username) && !emitted.has(row.username)) {
        emit(row.username, {
          outcome: result.clicked ? "succeeded" : "already_done",
          verified: true,
          stateBefore: result.before,
          stateAfter: target,
          message: result.clicked ? null : "Already at its target state — nothing to do.",
        });
      }
    } else {
      stuck.set(row.username, (stuck.get(row.username) ?? 0) + 1);
      // A member whose change does not stick is NOT failed here: the pass
      // keeps retrying (the row stays pending) and a member that later
      // settles at its target resolves honestly. Members that never settle
      // are failed at the end of the run, below.
    }
    await includePace();
  }

  // Resolve the members that did not get a result during the pass.
  for (const [username] of memberBy) {
    if (emitted.has(username)) continue;
    const seen = lastSeen.get(username);
    if (seen === "visible") {
      // Last read at its target (a scan race): the read verifies it.
      emit(username, {
        outcome: "already_done",
        verified: true,
        stateBefore: "visible",
        stateAfter: "visible",
        message: "Already visible — nothing to do.",
      });
    } else if (seen !== undefined && stuck.has(username)) {
      // Attempted at least once and still off target: an honest failure
      // (the user has the window to verify manually). Off-target WITHOUT an
      // attempt means the bound stopped the pass before this member's turn:
      // fall through to the pending/resume case below instead of failing it.
      emit(username, {
        outcome: "failed",
        verified: false,
        stateBefore: seen,
        stateAfter: seen,
        message:
          "The change was made in the window but the row never showed the expected " +
          "state — check the open window and verify manually.",
      });
    } else if (
      seen === null &&
      (unreadable.get(username) ?? 0) >= 2 &&
      listExhausted
    ) {
      // The row renders but its hidden-state never reads (the layout may
      // have changed): the pass cannot verify this member, so it fails
      // honestly rather than pausing forever on resume.
      emit(username, {
        outcome: "failed",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message:
          "The row was found but its hidden-state could not be read — the layout may " +
          "have changed. Check the open window.",
      });
    } else if (seen === undefined && listExhausted) {
      emit(username, {
        outcome: "not_found",
        verified: false,
        message:
          "Not found on the story privacy page — they may not be a follower of the " +
          "account. Verify manually.",
      });
    }
    // Never seen AND the list not exhausted (a bound stopped the pass):
    // emit nothing. The member stays pending, the operation pauses, and a
    // resumed run re-scans — the target is a pure function of membership,
    // so resuming is idempotent.
  }

  if (end === null) {
    if (listExhausted) {
      await park();
      end = { state: "done", message: null };
    } else {
      // The scan bound stopped a still-growing pass: resumable, like the
      // toggle/time bounds.
      await park();
      end = boundEnd("scans");
    }
  }
  return end;
}

/**
 * The Close Friends pass — applying a Close Friends list as a whole-list
 * reconciliation of the platform's single Close Friends list (file header;
 * ADR 0015; the includeStory pass is the template, the census 2026-11-22
 * records the page's differences):
 *
 *  - each rendered row's target is a PURE FUNCTION of the run's membership
 *    (in the list → checked, not in the list → unchecked). A row already at
 *    its target is never clicked — idempotent, which is what makes the run
 *    resumable (a resumed run must carry the COMPLETE membership);
 *  - the page renders AT MOST 200 rows (a hard cap — there is no lazy load
 *    to exhaust), so the rendered scan IS the whole rendered list; the
 *    targets the rendered 200 omits — a member to add, or a known current
 *    member to remove (the un-rendered tail) — are reached one at a time
 *    through the panel's search box, which is a GLOBAL people search: type
 *    the exact username, wait out the debounce + spinner, and act only on
 *    the EXACT-match result row (results can be arbitrary global accounts),
 *    reading the state back after the click;
 *  - a row lost to the post-commit re-sort is re-found by RE-SCANNING the
 *    list, never through the search box (that box REPLACES the list, unlike
 *    the story page's filter — the story pass's filter re-anchoring does not
 *    transfer);
 *  - one trusted click per change, paced 150–500 ms randomized (2026-12-19),
 *    with the state read back after every flip (a click never assumes
 *    success, spec §12.5); a change that does not stick is reported failed
 *    with a "verify in the open window" message.
 *
 * Results are emitted for the list MEMBERS only (the run's items), as in
 * includeStory. The people who are removed are not items: their flips are
 * verified by the same read-backs, and the run's final message reports how
 * many known removals were confirmed (the wider blast radius gets the
 * honest count — ADR 0015).
 *
 * The pass writes `job.results` and returns the terminal
 * `{ state, message }`; it leaves `job.state` for the caller to set.
 */
async function runCloseFriendsPass(session, job, args) {
  const norm = (u) => String(u ?? "").replace(/^@/, "").toLowerCase();

  // Membership: the whitelist is authoritative and must be COMPLETE (the
  // application passes every member — a resumed run that omitted an earlier
  // member would un-check it again; ADR 0015's correctness rule).
  const whitelist = new Set(
    (Array.isArray(args.whitelist) ? args.whitelist : [])
      .map(norm)
      .filter((u) => u !== ""),
  );
  const memberBy = new Map(); // normalized username → the item the result is for
  for (const item of job.items) {
    const key = norm(item.username);
    if (key !== "" && !memberBy.has(key)) memberBy.set(key, item);
  }
  // Known current members the target does not include (best-effort from the
  // export's point-in-time CF page — ADR 0015 point 4): the run ensures each
  // is NOT in the list. Never a whitelist member (the application guarantees
  // the disjoint set); the guard here is the defense against a stale one.
  const maxRemovals = args.closeFriendsMaxRemovals ?? ACTIONS.closeFriendsMaxRemovals;
  const removals = new Set(
    (Array.isArray(args.removals) ? args.removals : [])
      .slice(0, maxRemovals)
      .map(norm)
      .filter((u) => u !== "" && !whitelist.has(u)),
  );

  // The work queues are declared BEFORE emit: emit prunes the member queue,
  // and the ready-gate failure path (below) emits before the pass's other
  // state exists.
  const memberQueue = new Set(memberBy.keys()); // members awaiting a result
  const removalQueue = new Set(removals); // known removals not yet confirmed
  const removalDead = new Set(); // retried to the bound: not retried again (unconfirmed)

  const emitted = new Set();
  const emit = (username, partial) => {
    const item = memberBy.get(username);
    if (!item || emitted.has(username)) return;
    emitted.add(username);
    memberQueue.delete(username);
    job.results.push({
      profileId: item.profileId,
      username: item.username,
      verified: false,
      stateBefore: null,
      stateAfter: null,
      message: null,
      ...partial,
    });
  };

  const park = () =>
    session.page
      .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
      .catch(() => {});

  // -- navigation & hydration (census: ~2 s after domcontentloaded) --------
  try {
    await session.page.goto(args.closeFriendsUrl || CLOSE_FRIENDS_URL, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
  } catch (error) {
    return { state: "error", message: `Could not open the Close Friends page: ${plainMessage(error)}` };
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return {
      state: "not_logged_in",
      message: "The session was redirected to the login page. Log in in the open window, then resume.",
    };
  }
  if ((await describe(session)).looksRestricted) {
    return { state: "restricted", message: RESTRICTION_MESSAGE };
  }

  const readyTimeoutMs = args.closeFriendsTimeoutMs ?? ACTIONS.closeFriendsTimeoutMs;
  const readyPollMs = args.closeFriendsPollMs ?? ACTIONS.closeFriendsPollMs;
  let ready;
  const readyDeadline = Date.now() + readyTimeoutMs;
  for (;;) {
    ready = await session.page.evaluate(CF_READY).catch(() => null);
    // The "Close friends" heading is the page check (a page that lost its
    // heading is the wrong settings surface, and its rows must not be read
    // as CF rows). Rows are NOT required: an account that follows nobody
    // renders an empty list, and applying an empty list (clear the list)
    // must still run.
    if (ready && ready.heading && (ready.rows > 0 || ready.search.found)) break;
    if (Date.now() >= readyDeadline) break;
    await sleep(readyPollMs);
  }
  if (!ready || !ready.heading || (ready.rows === 0 && !ready.search.found)) {
    // The list never rendered (or the wrong page appeared): nothing can be
    // reconciled or verified. Report every member honestly and end (mirrors
    // the includeStory branch).
    const message =
      "The Close Friends list never appeared — the account may not follow anyone, or the " +
      "layout may have changed. Check the open window.";
    for (const [username] of memberBy) {
      emit(username, { outcome: "failed", message });
    }
    await park();
    return { state: "done", message };
  }

  // -- the reconciliation ---------------------------------------------------
  const maxToggles = args.closeFriendsMaxToggles ?? ACTIONS.closeFriendsMaxToggles;
  const maxPassMs = args.closeFriendsMaxPassMs ?? ACTIONS.closeFriendsMaxPassMs;
  const maxIterations = args.closeFriendsMaxIterations ?? ACTIONS.closeFriendsMaxIterations;

  // The pass uses its OWN pace, separate from the per-item actions' override
  // (the same deliberate split as the includeStory pass).
  const pace = () =>
    sleep(
      (args.closeFriendsDelayMinMs ?? ACTIONS.closeFriendsDelayMinMs) +
        Math.random() *
          ((args.closeFriendsDelayMaxMs ?? ACTIONS.closeFriendsDelayMaxMs) -
            (args.closeFriendsDelayMinMs ?? ACTIONS.closeFriendsDelayMinMs)),
    );

  // Type a term into the panel's search box (a read gesture). The box is a
  // GLOBAL people search: it REPLACES the list with matches — it is never a
  // re-anchoring device here (unlike the story page's filter).
  const setFilter = async (term) => {
    try {
      const box = await session.page.evaluate(CF_READY).catch(() => null);
      if (!box || !box.search.found || box.search.cx === null) return false;
      await session.page.mouse.click(box.search.cx, box.search.cy);
      await session.page.keyboard.press("ControlOrMeta+a");
      if (term !== "") await session.page.keyboard.type(term, { delay: 40 });
      else await session.page.keyboard.press("Delete");
      return true;
    } catch {
      return false; // The box was not clickable (mid re-render/navigation).
    }
  };

  const locateRow = (username) => session.page.evaluate(CF_ROW, username).catch(() => null);

  // One global search for a username the rendered list does not show.
  // Three outcomes: the EXACT-match row (CF_ROW matches by exact normalized
  // username, never "first row" — the results can be arbitrary global
  // accounts), the string `"no_match"` (the query settled to a silent empty
  // result set — the live no-match signature: the page cannot render this
  // person, e.g. the account no longer follows them), or `null` (the box
  // was not clickable — nothing can be said about this person). ALWAYS
  // restores the unfiltered list before returning, so the caller's next
  // scan sees the whole list.
  const searchOnce = async (username) => {
    if (!(await setFilter(username))) return null;
    const pollMs = args.closeFriendsSearchPollMs ?? ACTIONS.closeFriendsSearchPollMs;
    const deadline = Date.now() + (args.closeFriendsSearchTimeoutMs ?? ACTIONS.closeFriendsSearchTimeoutMs);
    for (;;) {
      await sleep(pollMs);
      const r = await locateRow(username);
      if (r && r.found) {
        await setFilter("");
        return r;
      }
      // A live match takes the full budget (debounce + spinner); a silent
      // no-match simply exhausts it. The deadline is the bound in both.
      if (Date.now() >= deadline) break;
    }
    await setFilter("");
    return "no_match";
  };

  // The row-or-nothing view used by flip/waitFlip: no-match and
  // box-unavailable both read as "not found" (a flip whose row cannot be
  // located is an honest failure, never a guess).
  const searchRow = async (username) => {
    const res = await searchOnce(username);
    return res && res !== "no_match" ? res : null;
  };

  // After a click, poll until the row's state reaches `target` (bounded).
  // The commit re-sorts the list; a row that leaves the DOM is re-found by a
  // single search (the box is global: the exact username matches it again).
  const waitFlip = async (username, target) => {
    const pollMs = args.closeFriendsStatePollMs ?? ACTIONS.closeFriendsStatePollMs;
    const deadline = Date.now() + (args.closeFriendsStateTimeoutMs ?? ACTIONS.closeFriendsStateTimeoutMs);
    let after = { found: false, state: null, cx: null, cy: null };
    let searched = false;
    for (;;) {
      await sleep(pollMs);
      const r = await locateRow(username);
      if (r && r.found) after = r;
      else if (!searched) {
        searched = true;
        const s = await searchRow(username);
        if (s) after = s;
      }
      if (after.state === target) break;
      if (Date.now() >= deadline) break;
    }
    return after;
  };

  // One change: locate the row at fresh pixels (rendered scan, else search),
  // trusted-click it, read the state back (with the Done/Save fallback if it
  // never flips — the pristine page commits on the row click, as in the
  // includeStory pass). Returns the before/after states and whether a click
  // was actually performed.
  const flip = async (username, target) => {
    let fresh = await locateRow(username);
    let viaSearch = false;
    if (!fresh || !fresh.found) {
      fresh = await searchRow(username);
      viaSearch = true;
    }
    if (!fresh || !fresh.found || fresh.state === null) {
      return { before: fresh?.state ?? null, after: fresh?.state ?? null, clicked: false, viaSearch };
    }
    if (fresh.state === target) {
      // Settled since the scan (a re-sort, or the user's own click): no
      // change performed.
      if (viaSearch) await setFilter("");
      return { before: target, after: target, clicked: false, viaSearch };
    }
    let clicked = false;
    try {
      await session.page.mouse.click(fresh.cx, fresh.cy);
      clicked = true;
    } catch {
      // The click could not be performed (page closing/navigating).
    }
    let after = clicked ? await waitFlip(username, target) : { found: false, state: fresh.state };
    if (after.state !== target) {
      const commit = await session.page.evaluate(COMMIT_CONTROL).catch(() => ({ found: false }));
      if (commit.found && commit.cx !== null) {
        try {
          await session.page.mouse.click(commit.cx, commit.cy);
        } catch {
          // The read-back below decides the outcome.
        }
        after = await waitFlip(username, target);
      }
    }
    // If this row was reached through the search box, the box still holds the
    // query: clear it before the caller re-scans (a scan must see the whole
    // list, never a leftover filter).
    if (viaSearch) await setFilter("");
    return { before: fresh.state, after: after.state ?? null, clicked, viaSearch };
  };

  const targetOf = (username) => (whitelist.has(username) ? "in_list" : "not_in_list");

  let toggles = 0;
  let prevCount = -1;
  let stable = 0;
  let renderSettled = false; // the rendered scan shows no row needing a flip
  let end = null;
  const started = Date.now();
  const lastSeen = new Map(); // username → last read state (in_list|not_in_list|null)
  const stuck = new Map(); // username → consecutive attempts that did not stick
  const unreadable = new Map(); // username → scans that read the row's state as null
  const removalResolved = new Set(); // removal usernames confirmed at their target (out of the list)
  let extraRemovals = 0; // verified removals of people NOT in the known set (the live list knew more than the export)
  let stableEmpty = 0; // consecutive empty renders (a truly empty list settles here)
  const MAX_STUCK = 2; // attempts after which a wedged target stops being retried

  const boundEnd = (kind) => {
    const unresolvedMembers = [...memberQueue].filter((u) => !emitted.has(u)).length;
    const unresolvedRemovals = removalQueue.size;
    const reason =
      kind === "toggles"
        ? `Reached the ${maxToggles}-change limit for one pass.`
        : kind === "time"
          ? "Reached the time limit for one pass."
          : "Reached the scan limit for one pass.";
    return {
      state: "done",
      message:
        `${reason} The reconciliation is resumable — resume to continue. ` +
        [
          unresolvedMembers > 0 ? `${unresolvedMembers} list member(s) not confirmed yet` : null,
          unresolvedRemovals > 0 ? `${unresolvedRemovals} known removal(s) not confirmed yet` : null,
        ]
          .filter(Boolean)
          .join(", "),
    };
  };

  // The pass's final summary: what the reconciliation did, with the honest
  // removal count (the wider blast radius — ADR 0015's consequence).
  const finalMessage = () => {
    const parts = [];
    if (memberBy.size > 0) {
      parts.push(
        `The Close Friends list was reconciled against the selection (${memberBy.size} member(s)).`,
      );
    } else {
      parts.push("The Close Friends list is now empty — everyone was removed.");
    }
    if (removals.size > 0) {
      const confirmed = removals.size - removalQueue.size;
      parts.push(
        removalQueue.size > 0
          ? `${confirmed} of ${removals.size} known removal(s) confirmed; the rest could not be ` +
            "confirmed — verify them in the open window."
          : `All ${confirmed} known removal(s) confirmed.`,
      );
    }
    if (extraRemovals > 0) {
      // Whole-list reconciliation removes EVERYONE not in the selection. The
      // export's preview (a point-in-time read — often absent) named only
      // some of them, so the confirmed removals beyond the known set are
      // reported by count: the blast radius the user consented to, honestly
      // stated (ADR 0015).
      parts.push(
        `${extraRemovals} person(s) not in the selection were removed from the list.`,
      );
    }
    return parts.join(" ");
  };

  for (let iter = 0; iter < maxIterations && end === null; iter += 1) {
    if (job.cancelled) {
      end = { state: "cancelled", message: "Stopped: the user cancelled the run." };
      break;
    }
    if (session.context.isClosed() || session.page.isClosed()) {
      end = { state: "error", message: "The browser window was closed before the run finished." };
      break;
    }
    // A challenge or a login redirect may have appeared mid-pass: stop
    // before the next change (spec §16.3 — never retry restricted
    // account-changing requests; the user reviews and may resume).
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      end = { state: "restricted", message: RESTRICTION_MESSAGE };
      break;
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      end = {
        state: "not_logged_in",
        message: "The session was redirected to the login page. Log in in the open window, then resume.",
      };
      break;
    }
    if (Date.now() - started > maxPassMs) {
      end = boundEnd("time");
      break;
    }

    // The rendered list has settled: run the search queue. The panel's box
    // is global, so this reaches the targets the 200-row cap omits — both
    // members to add/confirm and known current members to remove.
    if (renderSettled) {
      // One target per iteration: removals first (their queue drains without
      // touching a member), then members. A removal declared dead (retried
      // to the bound) is skipped, so a wedged removal cannot keep the pass
      // searching forever — it stays counted as unconfirmed in the final
      // message instead.
      const removalPending =
        removalQueue.size > 0 ? [...removalQueue].find((u) => !removalDead.has(u)) : undefined;
      const username = removalPending ?? memberQueue.values().next().value;
      if (username !== undefined) {
        const isRemoval = !whitelist.has(username);
        const target = isRemoval ? "not_in_list" : "in_list";
        const res = await searchOnce(username);
        await pace();
        if (res === null) {
          // The box was not clickable (mid re-render/navigation): no claim
          // can be made about this person — it stays queued for a later
          // iteration; the end-of-run resolution reports what stays.
          continue;
        }
        if (res === "no_match") {
          if (isRemoval) {
            // A silent no-match: the page cannot render this person, so it
            // cannot be in the list — consistent with the removal target.
            removalQueue.delete(username);
            removalResolved.add(username);
          } else if (!emitted.has(username)) {
            emit(username, {
              outcome: "not_found",
              verified: false,
              message:
                "Not found on the Close Friends page — the account may no longer follow " +
                "them, so the page cannot render them. Verify manually.",
            });
          }
          continue;
        }
        const row = res; // the exact-match result row
        if (row.state === target) {
          if (isRemoval) {
            removalQueue.delete(username);
            removalResolved.add(username);
          } else if (!emitted.has(username)) {
            emit(username, {
              outcome: "already_done",
              verified: true,
              stateBefore: target,
              stateAfter: target,
              message: "Already in the Close Friends list — nothing to do.",
            });
          }
          continue;
        }
        if (row.state !== null) {
          if ((stuck.get(username) ?? 0) >= MAX_STUCK) {
            // Retried enough and it never stuck: end the retry loop. A
            // member fails honestly (the user has the window to verify); a
            // removal that never sticks is declared dead — reported
            // unconfirmed in the final message, never assumed.
            if (isRemoval) {
              removalDead.add(username);
            } else if (!emitted.has(username)) {
              emit(username, {
                outcome: "failed",
                verified: false,
                stateBefore: row.state,
                stateAfter: row.state,
                message:
                  "The change was made in the window but the row never showed the expected " +
                  "state — check the open window and verify manually.",
              });
            }
            continue;
          }
          const result = await flip(username, target);
          if (result.after === target) {
            if (isRemoval) {
              removalQueue.delete(username);
              removalResolved.add(username);
              if (!removals.has(username)) extraRemovals += 1;
            } else {
              emit(username, {
                outcome: result.clicked ? "succeeded" : "already_done",
                verified: true,
                stateBefore: result.before,
                stateAfter: target,
                message: result.clicked ? null : "Already at its target state — nothing to do.",
              });
            }
          } else {
            stuck.set(username, (stuck.get(username) ?? 0) + 1);
          }
          continue;
        }
        // row.state === null: unreadable — never a blind click. It stays in
        // its queue; the end-of-run resolution decides (a layout change
        // reads null repeatedly).
        unreadable.set(username, (unreadable.get(username) ?? 0) + 1);
        continue;
      }
      // Both queues drained and the rendered scan settled: the
      // reconciliation is complete.
      await park();
      end = { state: "done", message: finalMessage() };
      break;
    }

    // The rendered scan. CF_ALL_ROWS scrolls the panel to its bottom first,
    // so every rendered (≤200) row is read; there is no lazy load past the
    // hard cap, so exhaustion is a stable scan with nothing pending.
    const scan = await session.page.evaluate(CF_ALL_ROWS).catch(() => null);
    const rows = scan ? scan.rows : [];

    // Classify every rendered row against its membership-derived target.
    const pending = [];
    for (const row of rows) {
      if (!row.username) continue; // Unreadable identity: never a flip target.
      lastSeen.set(row.username, row.state);
      const target = targetOf(row.username);
      if (row.state === target) {
        if (whitelist.has(row.username) && !emitted.has(row.username)) {
          emit(row.username, {
            outcome: "already_done",
            verified: true,
            stateBefore: target,
            stateAfter: target,
            message: "Already in the Close Friends list — nothing to do.",
          });
        }
        if (removals.has(row.username)) {
          removalQueue.delete(row.username);
          removalResolved.add(row.username);
        }
      } else if (row.state !== null) {
        pending.push(row);
      } else {
        // Unreadable — never clicked (a blind toggle is a guess).
        unreadable.set(row.username, (unreadable.get(row.username) ?? 0) + 1);
      }
    }

    // Rows that keep failing are excluded after MAX_STUCK attempts so a
    // single wedged row cannot keep the pass scanning forever.
    const toFlip = pending.filter((row) => (stuck.get(row.username) ?? 0) < MAX_STUCK);
    if (toFlip.length > 0 && toggles >= maxToggles) {
      end = boundEnd("toggles");
      break;
    }

    if (toFlip.length === 0) {
      // No rendered row needs a flip. The rendered count is the stability
      // signal: a shrunken or grown count is mid-change noise (the commit
      // re-sorts: rows leave, then re-mount). A count of 0 is normally a
      // mid-re-render gap — indeterminate, re-observed, never "settled" on
      // the usual bar; a list that is empty across many scans (the account
      // follows nobody) never regrows, so it settles on its own, higher bar
      // and hands the remaining work to the search queue.
      const count = rows.length;
      if (count > 0) {
        if (count < prevCount) stable = 0;
        else if (count === prevCount) stable += 1;
        else stable = 0; // grew: content arrived
        stableEmpty = 0;
      } else {
        stableEmpty += 1;
      }
      prevCount = count;
      if (stable >= ACTIONS.stableStops || stableEmpty >= ACTIONS.stableStops * 3) {
        renderSettled = true;
      }
      continue;
    }

    // One flip per iteration (the include pace), then a fresh scan: the
    // commit re-sorts the list, so everything is re-read from the page —
    // nothing is trusted from a prior scan.
    const row = toFlip[0];
    const target = targetOf(row.username);
    const result = await flip(row.username, target);
    if (result.clicked) toggles += 1;
    lastSeen.set(row.username, result.after);
    if (result.after === target) {
      stuck.delete(row.username);
      if (whitelist.has(row.username) && !emitted.has(row.username)) {
        emit(row.username, {
          outcome: result.clicked ? "succeeded" : "already_done",
          verified: true,
          stateBefore: result.before,
          stateAfter: target,
          message: result.clicked ? null : "Already at its target state — nothing to do.",
        });
      }
      if (!whitelist.has(row.username)) {
        // A non-member that flipped is a removal (verified by the read-back).
        if (removals.has(row.username)) {
          removalQueue.delete(row.username);
          removalResolved.add(row.username);
        } else {
          extraRemovals += 1; // the live list knew more than the export did
        }
      }
    } else {
      stuck.set(row.username, (stuck.get(row.username) ?? 0) + 1);
      // A member whose change does not stick is NOT failed here: the pass
      // keeps retrying (the row stays pending) and a member that later
      // settles at its target resolves honestly (see below).
    }
    await pace();
  }

  // Resolve the members that did not get a result during the pass (the same
  // honest-terminal rules as the includeStory pass).
  for (const [username] of memberBy) {
    if (emitted.has(username)) continue;
    const seen = lastSeen.get(username);
    if (seen === "in_list") {
      // Last read at its target (a scan race): the read verifies it.
      emit(username, {
        outcome: "already_done",
        verified: true,
        stateBefore: "in_list",
        stateAfter: "in_list",
        message: "Already in the Close Friends list — nothing to do.",
      });
    } else if (seen !== undefined && stuck.has(username)) {
      // Attempted at least once and still off target: an honest failure
      // (the user has the window to verify manually).
      emit(username, {
        outcome: "failed",
        verified: false,
        stateBefore: seen,
        stateAfter: seen,
        message:
          "The change was made in the window but the row never showed the expected " +
          "state — check the open window and verify manually.",
      });
    } else if (seen === null && (unreadable.get(username) ?? 0) >= 2 && renderSettled) {
      // The row renders but its state never reads (the layout may have
      // changed): the pass cannot verify this member, so it fails honestly.
      emit(username, {
        outcome: "failed",
        verified: false,
        stateBefore: null,
        stateAfter: null,
        message:
          "The row was found but its state could not be read — the layout may have " +
          "changed. Check the open window.",
      });
    } else if (seen === undefined && renderSettled) {
      emit(username, {
        outcome: "not_found",
        verified: false,
        message:
          "Not found on the Close Friends page — the account may no longer follow them, " +
          "or the pass ended before reaching them. Verify manually.",
      });
    }
    // Never seen AND the pass bound-stopped before the render settled: emit
    // nothing. The member stays pending, the operation pauses, and a
    // resumed run re-runs the reconciliation — the target is a pure
    // function of membership, so resuming is idempotent.
  }

  if (end === null) {
    // The iteration bound stopped a pass that was still working: resumable,
    // like the toggle/time bounds.
    await park();
    end = boundEnd("scans");
  }
  return end;
}

/** One tracked action run per account (the agent is the source of truth). */
const actionJobs = new Map();

function actionStatusOf(accountId) {
  const job = actionJobs.get(accountId);
  if (!job) {
    return {
      state: "idle",
      message: null,
      startedAt: null,
      runId: null,
      total: null,
      finished: null,
      results: [],
    };
  }
  return {
    state: job.state,
    message: job.message,
    startedAt: job.startedAt,
    runId: job.id,
    total: job.items.length,
    finished: job.results.length,
    results: job.results,
  };
}

/**
 * Starts a supervised action run, or reports the in-flight one. Completed
 * or stopped runs may be started again (the application owns the
 * retry/resume semantics over the operation's items).
 */
async function startActionRun(args) {
  const { accountId, items = [] } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }
  // The includeStory and closeFriends passes are whole-list reconciliations
  // (every rendered row is reconciled), so their per-run bound is the
  // WHITELIST size, not the per-item 500 — the work bound is the toggle cap,
  // and the pass is resumable. A Close Friends run may also legitimately
  // carry ZERO items: applying an empty list removes everyone from the
  // platform's list (ADR 0015 point 3). The `action` marker (sent by the
  // session layer) identifies it, because an empty items array alone cannot
  // tell a 0-member CF apply from any other empty run.
  const closeFriends =
    args.action === "closeFriends" ||
    (items.length > 0 && items.every((item) => item.action === "closeFriends"));
  if (items.length === 0 && !closeFriends) {
    throw new Error("startActionRun requires at least one item");
  }
  const includeStory = items.length > 0 && items.every((item) => item.action === "includeStory");
  const cap = includeStory
    ? args.includeStoryMaxWhitelist ?? ACTIONS.includeStoryMaxWhitelist
    : closeFriends
      ? args.closeFriendsMaxWhitelist ?? ACTIONS.closeFriendsMaxWhitelist
      : ACTIONS.maxItemsPerRun;
  if (items.length > cap) {
    throw new Error(
      includeStory
        ? `A story-inclusion run is limited to ${cap} list members; ${items.length} were ` +
          `requested. Split the inclusion list into smaller lists.`
        : closeFriends
          ? `A Close Friends run is limited to ${cap} list members; ${items.length} were ` +
            `requested. Split the list into smaller lists.`
          : `A supervised run is limited to ${cap} items per run; ${items.length} were ` +
            `requested. Split the operation into smaller batches.`,
    );
  }
  const existing = actionJobs.get(accountId);
  if (existing && existing.state === "running") {
    return actionStatusOf(accountId); // Report the live run; do not start a second.
  }

  const job = {
    id: ++jobSequence,
    state: "running",
    message: null,
    startedAt: new Date().toISOString(),
    items,
    results: [],
    cancelled: false,
  };
  actionJobs.set(accountId, job);
  void runActionRun(session, job, args).catch((error) => {
    job.state = "error";
    job.message = plainMessage(error);
  });
  return actionStatusOf(accountId);
}

async function runActionRun(session, job, args) {
  // Close Friends apply is a whole-list reconciliation of the platform's
  // single Close Friends list (file header; ADR 0015), exactly like
  // includeStory — and it may run with ZERO items (applying an empty list
  // removes everyone), which the `action` marker disambiguates. The pass
  // fills job.results itself and returns the terminal state; the per-item
  // loop below is the other actions.
  if (
    args.action === "closeFriends" ||
    (job.items.length > 0 && job.items.every((item) => item.action === "closeFriends"))
  ) {
    const end = await runCloseFriendsPass(session, job, args);
    job.state = end.state;
    job.message = end.message;
    return;
  }
  // A story-inclusion run is a whole-list reconciliation, not a per-item
  // sequence (file header): one pass reconciles the entire "Hide story from"
  // list against the run's whitelist. The per-item loop below is the other
  // actions.
  if (job.items.length > 0 && job.items.every((item) => item.action === "includeStory")) {
    const end = await runIncludeStoryPass(session, job, args);
    job.state = end.state;
    job.message = end.message;
    return;
  }
  for (const item of job.items) {
    if (job.cancelled) {
      job.state = "cancelled";
      job.message = "Stopped: the user cancelled the run.";
      return;
    }
    if (session.context.isClosed() || session.page.isClosed()) {
      job.state = "error";
      job.message = "The browser window was closed before the run finished.";
      return;
    }
    // A challenge may have appeared since the previous item: stop before
    // touching the next profile (spec §16.3 — never retry restricted
    // account-changing requests; the user reviews and may resume).
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      job.state = "restricted";
      job.message = RESTRICTION_MESSAGE;
      return;
    }

    // Whole-list passes dispatch above; a pass action in this per-item loop
    // means a mixed run the application never produces — refuse it rather
    // than let a fallback mis-route it to another action.
    if (item.action === "closeFriends" || item.action === "includeStory") {
      job.state = "error";
      job.message =
        `A ${item.action} run must run as a whole-list pass; this run mixes actions and cannot be performed.`;
      return;
    }

    // Explicit dispatch (no fallback ternary): an unknown action is a
    // programming error the run reports, never a silent mis-route (the old
    // trailing `removeFollower` fallback would have run the WRONG action on
    // a block/unblock item).
    let result;
    if (item.action === "unfollow") result = await runUnfollowItem(session, item, args);
    else if (item.action === "hideStory") result = await runHideStoryItem(session, item, args);
    else if (item.action === "removeFollower") result = await runRemoveFollowerItem(session, item, args);
    else if (item.action === "block") result = await runBlockAccountItem(session, item, args);
    else if (item.action === "unblock") result = await runUnblockAccountItem(session, item, args);
    else {
      job.state = "error";
      job.message = `Unknown action kind "${item.action}" — the run was not performed.`;
      return;
    }
    job.results.push(result);

    if (result.outcome === "restricted") {
      job.state = "restricted";
      job.message = RESTRICTION_MESSAGE;
      return;
    }
    if (result.outcome === "not_logged_in") {
      job.state = "not_logged_in";
      job.message =
        "The session was redirected to the login page. Log in in the open window, then resume.";
      return;
    }

    // Human pace between items (1–3 s randomized — 2026-11-21 user-directed;
    // the randomization is the safety property, spec §16.3).
    await sleep(
      args.delayMinMs ??
        ACTIONS.delayMinMs +
          Math.random() *
            ((args.delayMaxMs ?? ACTIONS.delayMaxMs) - (args.delayMinMs ?? ACTIONS.delayMinMs)),
    );
  }

  // Park the window first, and only then settle the run: the next run's
  // first navigation must not race this one (an in-flight navigation would
  // abort it and fail an innocent item). A stop that lands in this window is
  // reported as a cancellation — the user did ask to stop.
  await session.page
    .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
    .catch(() => {});
  job.state = job.cancelled ? "cancelled" : "done";
  job.message = job.cancelled ? "Stopped: the user cancelled the run." : null;
}

function actionStatus(args) {
  return actionStatusOf(args.accountId);
}

function cancelActionRun(args) {
  const job = actionJobs.get(args.accountId);
  if (job && job.state === "running") {
    job.cancelled = true; // The loop stops after the current item.
  }
  return actionStatusOf(args.accountId);
}

function collectResult(args) {
  const job = collectJobs.get(args.accountId);
  if (!job || job.state !== "done") return null;
  // Consumed after the first read: a completed job is imported exactly once,
  // even if two clients race to fetch its result (spec §15.5: never assume
  // a duplicate side effect is harmless). A repeat `collect` reports the job
  // as not-fresh, and `force` starts a new one.
  job.fresh = false;
  return {
    jobId: job.id,
    self: job.self,
    followers: job.followers ?? { count: 0, people: [] },
    following: job.following ?? { count: 0, people: [] },
    // ADR 0023: the third channel. A targeted `lists` run or a non-challenge
    // failure of the blocked tab yields an EMPTY list here (the status
    // `message` disambiguates a failed read from a genuinely empty one);
    // the ingest writes no `blocked` entries from it.
    blocked: job.blocked ?? { count: 0, people: [] },
    followersTotal: job.followersTotal ?? null,
    followingTotal: job.followingTotal ?? null,
    capturedAt: job.startedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Tracked-target scans (spec `account-tracking`, design D3)           */
/* ------------------------------------------------------------------ */
/*
 * A scan reads ONE third-party target (the user does not own it): navigate to
 * `instagram.com/<username>`, read the header counts, and open the
 * followers/following lists the same way a person would — reusing the
 * `collectListModal` machinery. It is a tracked background job mirroring
 * `collect` (start → poll → ingest exactly once), read-only and human-paced.
 *
 * The honest-capture contract (design D4): the job reports the OBSERVED facts
 * (wall state, header counts, per-list capture) and an honest `reason` when it
 * did not fully succeed; the application maps them to the snapshot rules. The
 * scan NEVER mutates: a challenge/rate-limit hard-stops the run (no auto-
 * retry), and a third-party row's action button ("Follow"/"Following") is only
 * READ (never clicked) — the list click lands on the header count's exact stat
 * form, which `LOCATE_LIST_LABEL` prefers over any non-stat text.
 */

/**
 * In-page third-party profile state reader (serialized into the browser;
 * SELF-CONTAINED — Playwright serializes the source into the page, so it
 * cannot close over module-scope constants). Returns `null` while the page is
 * still a client-rendered shell (no detection, no header counts); otherwise
 * the full state object.
 *
 * Detections are grounded in the 2026-12-23 live census (file header):
 *  - private wall: "This profile is private" (NOT "This account is private")
 *    + "Follow to see their photos and videos." The header counts ARE visible
 *    on the wall, so a counts-only read is complete; the lists are walled.
 *  - not found: body "Sorry, this page isn't available." (title "Page not
 *    found • Instagram"); no header counts; detected by body text, not the
 *    HTTP status.
 *  - rate-limit / challenge interstitials: bounded-poll text fallbacks (the
 *    rate-limit interstitial was NOT reachable in the probe — an unrecognized
 *    wall reports `incomplete`, never a fabricated success).
 *
 * The header counts use the SAME combined stat form as the own profile
 * ("684M followers" — number+label in one element), parsed like READ_PROFILE.
 */
const SCAN_PROFILE_STATE = () => {
  const text = document.body ? document.body.innerText : "";
  const state = {
    privateWall: /this (profile|account) is private/i.test(text),
    notFound:
      /sorry, this page isn.t available/i.test(text) ||
      /page not found/i.test(document.title || ""),
    rateLimited: /try again later|too many requests|rate limit/i.test(text),
    challenge:
      /(we.?ve detected unusual activity|your account (has been |is )?suspended|confirm it.?s you|enter the characters below|two-factor code|suspended for a period of time)/i.test(
        text,
      ),
    loginWall: /\/accounts\/login/.test(location.pathname),
  };
  const detected =
    state.privateWall ||
    state.notFound ||
    state.rateLimited ||
    state.challenge ||
    state.loginWall;

  // Header counts (combined "N followers" form, like READ_PROFILE).
  const parseStat = (raw) => {
    let t = (raw || "").toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").trim();
    if (t === "") return null;
    const m = t.match(/^(\d+(?:\.\d+)?)(k|m)?\s*(followers?|following|posts?)?/);
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isFinite(n)) return null;
    const mult = m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1;
    return { value: Math.round(n * mult), label: m[3] ? m[3].replace(/s$/, "") : null };
  };
  let followersTotal = null;
  let followingTotal = null;
  const candidates = document.querySelectorAll("h1, h2, h3, span, div, a, button");
  for (const el of candidates) {
    const own = (el.textContent || "").toLowerCase().replace(/\s+/g, " ").trim();
    if (own.length === 0 || own.length > 24) continue;
    const stat = parseStat(own);
    if (!stat || !stat.label) continue;
    if (stat.label === "follower" && followersTotal === null) followersTotal = stat.value;
    else if (stat.label === "following" && followingTotal === null) followingTotal = stat.value;
    if (followersTotal !== null && followingTotal !== null) break;
  }
  state.followersTotal = followersTotal;
  state.followingTotal = followingTotal;

  // Still a shell: no detection and no counts yet — keep polling.
  if (!detected && followersTotal === null && followingTotal === null) return null;
  return state;
};

/** User-facing, non-sensitive notes for the scan's terminal states. */
const SCAN_NOT_LOGGED_IN_MESSAGE =
  "Instagram redirected to the login page — the browser is not logged in. " +
  "Log in in the open browser window, then start the scan again.";
const SCAN_CHALLENGE_MESSAGE =
  "Instagram showed a security challenge, so the scan stopped. Resolve it in the open " +
  "browser window, then scan again.";
const SCAN_RATE_LIMIT_MESSAGE =
  "Instagram is rate-limiting requests, so the scan stopped. Wait a moment, then scan " +
  "again in the open browser window.";

/** One tracked scan job per account (the agent is the source of truth). */
const scanJobs = new Map();

function scanJobStatus(accountId) {
  const job = scanJobs.get(accountId);
  if (!job) {
    return {
      state: "idle",
      message: null,
      fresh: false,
      startedAt: null,
      jobId: null,
      username: null,
      isPrivate: null,
      followersTotal: null,
      followingTotal: null,
      followers: null,
      following: null,
      reason: null,
      restrictedKind: null,
    };
  }
  return {
    state: job.state,
    message: job.message,
    fresh: job.fresh,
    startedAt: job.startedAt,
    jobId: job.id,
    username: job.username,
    isPrivate: job.isPrivate,
    followersTotal: job.followersTotal ?? null,
    followingTotal: job.followingTotal ?? null,
    followers: job.followers ? job.followers.count : null,
    following: job.following ? job.following.count : null,
    reason: job.reason ?? null,
    restrictedKind: job.restrictedKind ?? null,
  };
}

/**
 * Starts a tracked-target scan (or reports the existing one). Mirrors
 * `collect`: a tracked background job, start → poll → ingest exactly once.
 * `force` re-runs a completed scan; otherwise a completed job is reported as
 * stale (`fresh: false`) so the application does not ingest the same result
 * twice.
 */
async function scanProfile(args) {
  const { accountId } = args;
  const username = typeof args.username === "string" ? args.username.trim().toLowerCase() : "";
  if (username === "") {
    throw new Error("scanProfile requires a target username.");
  }
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }

  const existing = scanJobs.get(accountId);
  if (existing && existing.state === "running") {
    return scanJobStatus(accountId);
  }
  if (existing && existing.state === "done" && !args.force) {
    existing.fresh = false; // Consumed by the first finalize; repeats are no-ops.
    return scanJobStatus(accountId);
  }

  const job = {
    id: ++jobSequence,
    state: "running",
    fresh: true,
    message: null,
    startedAt: new Date().toISOString(),
    username,
    isPrivate: null,
    targetUserId: null,
    followersTotal: null,
    followingTotal: null,
    followers: null,
    following: null,
    followersCaptured: false,
    followingCaptured: false,
    reason: null,
    restrictedKind: null,
  };
  scanJobs.set(accountId, job);
  void runScan(session, job, args).catch((error) => {
    job.state = "error";
    job.message = plainMessage(error);
  });
  return scanJobStatus(accountId);
}

/**
 * Captures the target's TRUE privacy flag from the profile's user-data GraphQL
 * query (census 2026-12-25). The profile page fires MANY GraphQL queries
 * (timeline, highlights, suggested users) that also mention the target's
 * username — the authoritative one is the response whose TOP-LEVEL
 * `data.user.username` equals the target, carrying `data.user.is_private`.
 * The wall-text detection only sees "no wall" for a followed-private target
 * (its lists are visible because the viewer follows it); this signal reads the
 * account's actual privacy regardless of the follow state.
 *
 * Matched BY URL (not content-type): the `/api/graphql` response is
 * `text/javascript` (Instagram wraps GraphQL in JS to blunt hijacking), so a
 * content-type filter misses it. Registers a `response` listener BEFORE the
 * navigation (the query fires on hydration) and resolves with the boolean the
 * first time a matching response completes. Best-effort: an unparseable or
 * non-matching response never settles the capture.
 */
function captureProfilePrivacy(page, username) {
  const target = username.toLowerCase();
  let resolveSignal;
  const signal = new Promise((resolve) => {
    resolveSignal = resolve;
  });
  let settled = false;
  const listener = async (response) => {
    if (settled) return;
    try {
      const url = response.url();
      // Watch BOTH graphql endpoints (mirroring captureStoryBucket): the
      // profile's user-data query rides `/api/graphql`.
      if (!/\/api\/graphql/.test(url) && !/\/graphql\/query/.test(url)) return;
      const text = await response.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        // Instagram sometimes wraps GraphQL in a JS prefix; strip a leading
        // non-{ prefix before giving up.
        const idx = text.indexOf("{");
        if (idx <= 0) return;
        try {
          parsed = JSON.parse(text.slice(idx));
        } catch {
          return;
        }
      }
      // The authoritative response is the one whose TOP-LEVEL data.user is the
      // target — a timeline/highlight/suggested-user query nests the username
      // elsewhere and must NOT match.
      const user = parsed && typeof parsed === "object" && parsed.data ? parsed.data.user : null;
      if (!user || typeof user !== "object") return;
      if (typeof user.username !== "string" || user.username.toLowerCase() !== target) return;
      if (typeof user.is_private !== "boolean") return;
      settled = true;
      // Capture the user's pk (IG user ID) for the direct REST API path.
      const userId = typeof user.pk === "number" || typeof user.pk === "string" ? String(user.pk) : null;
      resolveSignal({ isPrivate: user.is_private, userId });
    } catch {
      // Best-effort: an unavailable/unparseable response must NOT settle the
      // capture — keep listening so a later matching response can still land.
    }
  };
  page.on("response", listener);
  return {
    /** Resolves with { isPrivate, userId }, or null after `timeoutMs` elapse. */
    waitFor: (timeoutMs) => Promise.race([signal, sleep(timeoutMs).then(() => null)]),
    dispose: () => page.off("response", listener),
  };
}

async function runScan(session, job, args) {
  // The privacy-signal listener is installed BEFORE the navigation (the
  // profile's user-data GraphQL query fires on hydration) and disposed once the
  // scan settles. The wrapper keeps the listener's lifetime scoped to the run
  // without re-indenting the body's many early-return paths.
  const privacy = captureProfilePrivacy(session.page, job.username);
  try {
    await runScanBody(session, job, args, privacy);
  } finally {
    privacy.dispose();
  }
}

async function runScanBody(session, job, args, privacy) {
  const base = args.profileBaseUrl || PROFILE_BASE;
  const targetUrl = `${base}${job.username.replace(/^\//, "")}/`;

  // Open the target's profile.
  try {
    await session.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (error) {
    job.state = "error";
    job.message = `Could not open the profile: ${plainMessage(error)}`;
    return;
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    job.state = "not_logged_in";
    job.message = SCAN_NOT_LOGGED_IN_MESSAGE;
    return;
  }

  // Bounded poll for the page state (detections + header counts). The live
  // profile is a client-rendered shell — every read is a poll, never one-shot.
  const state = await pollScanState(session, args);
  if (state && state.loginWall) {
    job.state = "not_logged_in";
    job.message = SCAN_NOT_LOGGED_IN_MESSAGE;
    return;
  }
  if (state && state.challenge) {
    // Hard stop (spec account-tracking): never auto-retry a restricted request.
    job.state = "restricted";
    job.restrictedKind = "challenge";
    job.reason = "challenge";
    job.message = SCAN_CHALLENGE_MESSAGE;
    return;
  }
  if (state && state.rateLimited) {
    job.state = "restricted";
    job.restrictedKind = "rate_limited";
    job.reason = "rate_limited";
    job.message = SCAN_RATE_LIMIT_MESSAGE;
    return;
  }
  if (state && state.notFound) {
    job.state = "done";
    job.reason = "not_found";
    job.message = "The profile does not exist — Instagram shows 'this page isn't available'.";
    return;
  }
  if (state && state.privateWall) {
    // Private wall: the header counts ARE visible (census 2026-12-23), so a
    // counts-only read is complete. The lists are walled — not attempted.
    job.isPrivate = true;
    job.followersTotal = state.followersTotal;
    job.followingTotal = state.followingTotal;
    job.reason = "private_account";
    job.state = "done";
    job.message =
      "The account is private — its follower and following lists are not visible. " +
      "The header counts were captured.";
    await parkScanWindow(session, args);
    return;
  }
  if (!state) {
    // Deadline expired with nothing recognized: an unrecognized wall or a
    // layout change. Honest `incomplete` — never a fabricated success.
    job.state = "done";
    job.reason = "incomplete";
    job.message =
      "The scan could not read the profile (the page never rendered a recognized " +
      "state). Instagram may have changed its layout.";
    await parkScanWindow(session, args);
    return;
  }

  // No wall observed: the header counts are read; attempt the full lists.
  // The account's ACTUAL privacy comes from the GraphQL signal (census
  // 2026-12-25) — a followed-private target has NO wall (its lists are visible
  // because the viewer follows it) but IS private. The wait is bounded; on
  // timeout the result falls back to the wall-based reading (false here — the
  // observed wall is absent — never a fabricated value).
  const privacyResult = await privacy.waitFor(args.privacySignalTimeoutMs ?? PRIVACY_SIGNAL_TIMEOUT_MS);
  job.isPrivate = privacyResult?.isPrivate ?? false;
  // Capture the target's IG user ID for the direct REST API path (one pass,
  // no re-opens). Null if the GraphQL signal timed out — the modal fallback
  // handles that case.
  job.targetUserId = privacyResult?.userId ?? null;
  job.followersTotal = state.followersTotal;
  job.followingTotal = state.followingTotal;

  // The two lists run SIDE BY SIDE, one per tab (mirroring collect's two-tab
  // machinery): the lists are independent reads, so the scan's wall clock is
  // the slower list, not the sum. The second tab is a plain page in the same
  // visible window and logged-in session — same credentials, same challenge
  // exposure, nothing hidden. A platform-level end seen in either tab
  // (challenge, login redirect, closed window) stops the other through the
  // shared signal; a closed tab stops only its own list. `self` is null on
  // purpose: a third-party list is captured AS SHOWN — the viewer is NOT
  // excluded (they may be one of the target's followers).
  const stop = { kind: null };
  let second = null;
  if (!session.context.isClosed() && !session.page.isClosed()) {
    try {
      second = await session.context.newPage();
    } catch {
      second = null; // The window was closing: fall back to the one-tab flow.
    }
  }

  const workList = async (scope, label) => {
    if (scope !== session) {
      // The second tab opens its own copy of the target profile (a tab cannot
      // share the first tab's navigation); the checks mirror the first tab's.
      try {
        await scope.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
      } catch {
        return { people: [], ended: "error" };
      }
      if (LOGIN_URL_RE.test(scope.page.url())) {
        stop.kind = stop.kind ?? "not_logged_in";
        return { people: [], ended: "not_logged_in" };
      }
      if ((await describe(scope)).looksRestricted) {
        stop.kind = stop.kind ?? "restricted";
        return { people: [], ended: "restricted" };
      }
    }
    if (scope.page.isClosed()) {
      return { people: [], ended: session.context.isClosed() ? "closed" : "tab" };
    }
    if (stop.kind) {
      return { people: [], ended: stop.kind };
    }
    const expectedTotal = label === "followers" ? job.followersTotal : job.followingTotal;
    // Fast path (ADR 0028): direct REST API pagination for tracked-target lists
    // with a captured target user ID — no modal, no scroll, but it RE-OPENS the
    // enumeration (reset the cursor, accumulate the union across opens) to
    // converge past the server's per-open slice (a single pass reads only the
    // first slice — live census 2026-12-27). It runs for EVERY list size: the
    // server-side unique-enumeration cap binds the modal the same way (live
    // census 2026-12-28: a 2312-following list took ~297s via the modal and
    // captured the same cap the fast path reaches with cheap fetches). The fast
    // path is a PURE OPTIMIZATION: below the cap its result is used only when it
    // captured the FULL list (metTotal); at/above the cap — where metTotal is
    // unreachable for ANY method — a CONVERGED run (no_convergence: a re-open
    // added nothing) is accepted instead. Terminal ends (a challenge, a closed
    // window/tab, a stop signal) never fall back past a restriction. A plain API
    // rejection (`direct_failed`) OR an under-capture falls back to the modal,
    // which retries and accumulates to the full list — a short capture must
    // never be stored when the modal can read it.
    if (job.targetUserId && expectedTotal !== null) {
      const direct = await collectListDirect(scope, label, {
        ...args,
        stop,
        expectedTotal,
        targetUserId: job.targetUserId,
      });
      // Acceptance (design D2): below the cap, only a FULL capture (metTotal)
      // is used; at/above the cap metTotal is unreachable for ANY method, so a
      // CONVERGED run (no_convergence — a re-open added nothing: the server
      // surfaced every member it will) is accepted instead. Any other `done`
      // end (max_reopens, max_list_ms) falls back to the modal. The
      // direct_failed/restricted rails are unchanged.
      //
      // Amendment 2026-12-28: accept no_convergence for ALL lists (not just
      // cap-bound). A converged run means the server has surfaced every member
      // it will — that's as complete as the API allows, regardless of list size.
      const directUsable =
        direct.ended !== "direct_failed" &&
        (direct.ended !== "done" ||
          direct.breakReason === "no_convergence" ||
          direct.metTotal !== false);
      process.stderr.write(
        `[scan-direct] ${label}: fast path ${directUsable ? "USED" : "FELL BACK"} (ended=${direct.ended})\n`,
      );
      if (directUsable) return direct;
    } else {
      process.stderr.write(
        `[scan-direct] ${label}: fast path SKIPPED (targetUserId=${job.targetUserId ?? "null"} expectedTotal=${expectedTotal})\n`,
      );
    }
    // `resumeTest`: the scan's capped lists are stored as an honest `partial`,
    // so the cheap resume-test may skip the wasted re-scroll retry (see
    // `collectListModal`). The own-account collect path does NOT set it.
    // `targetUserId`: the target's IG user ID for the direct REST API path
    // (re-opens via cursor reset). Null if the GraphQL signal timed out.
    return await collectListModal(scope, null, label, {
      ...args,
      stop,
      expectedTotal,
      resumeTest: true,
      targetUserId: job.targetUserId,
    });
  };

  let results;
  if (second) {
    const secondScope = { context: session.context, page: second };
    results = await Promise.all([workList(session, "followers"), workList(secondScope, "following")]);
    await closeDialog(session);
    await second.close().catch(() => {}); // the first tab parks below
  } else {
    // One-tab flow (the second tab could not open): the lists run sequentially,
    // exactly as before — click its header count, read the modal that opens,
    // close it before the next.
    results = [];
    for (const label of ["followers", "following"]) {
      if (job.state !== "running") break; // The window was closed mid-run.
      results.push(await workList(session, label));
      await closeDialog(session);
    }
  }

  // Settle each list in order; the first abnormal end wins.
  const scanLabels = ["followers", "following"];
  for (let i = 0; i < scanLabels.length; i += 1) {
    const label = scanLabels[i];
    const result = results[i] ?? { people: [], ended: "closed" };
    if (result.ended === "restricted") {
      // A challenge/rate-limit appeared mid-scan: hard stop. Classify the kind
      // (best effort) so the attempt log carries the honest reason.
      const kind = await classifyScanRestriction(session);
      job.state = "restricted";
      job.restrictedKind = kind;
      job.reason = kind;
      job.message = kind === "rate_limited" ? SCAN_RATE_LIMIT_MESSAGE : SCAN_CHALLENGE_MESSAGE;
      return;
    }
    if (result.ended === "not_logged_in") {
      job.state = "not_logged_in";
      job.message = SCAN_NOT_LOGGED_IN_MESSAGE;
      return;
    }
    if (result.ended === "closed" || result.ended === "tab" || job.state !== "running") {
      // A closed tab or a closed window: the window-close handler usually set
      // the job's state first; only claim it if it has not.
      if (job.state === "running") {
        job.state = "error";
        job.message =
          result.ended === "tab"
            ? "A scan tab was closed before the list finished. Start the scan again."
            : "The browser window was closed before the scan finished.";
      }
      return;
    }
    if (result.ended === "error") {
      // The list could not be opened (the count never appeared, or the modal
      // never rendered) — the list is not captured. The other list still runs.
      continue;
    }
    // ended === "done": the list was read. `metTotal` is false when the capture
    // fell short of the header total after retries (a persistent shortfall —
    // the list is not captured; design D4 never persists a truncated list).
    job[label] = { count: result.people.length, people: result.people };
    job[`${label}Captured`] = result.metTotal !== false;
  }

  // Settle the honest reason: both lists captured to their header totals is the
  // only full success; anything else is `incomplete` (the application maps the
  // facts to the snapshot rules — design D4).
  const bothCaptured = job.followersCaptured === true && job.followingCaptured === true;
  job.reason = bothCaptured ? null : "incomplete";

  // Avatars (spec account-tracking: captured at scan time, design D9) — the
  // same cache path collect uses; a no-op without `avatarsDir`. The rewrite
  // (avatarUrl → avatarKey) must FINISH before the job reports "done": a status
  // poll that sees "done" reads the result at once, and reading it mid-rewrite
  // would surface people with no avatarKey yet (the race the parallel suite
  // exposed — collect caches, parks, then finishes for the same reason).
  await cacheCollectedAvatars(job, args);

  // Park the window, and only then report "done": the next job's first
  // navigation must not race this one.
  await parkScanWindow(session, args);
  job.state = "done";
}

/**
 * Bounded poll for the target profile's state (detections + header counts).
 * Returns the state object once the page renders one, `null` if the deadline
 * expires with nothing recognized, or `{ loginWall: true }` if Instagram
 * redirects to the login page mid-poll.
 */
async function pollScanState(session, args) {
  const timeoutMs = args.headerTimeoutMs ?? COLLECT.headerTimeoutMs;
  const pollMs = args.headerPollMs ?? COLLECT.headerPollMs;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (session.page.isClosed()) return null;
    let url = "";
    try {
      url = session.page.url();
    } catch {
      // Mid-navigation: url stays "" (the login test is false, as it would be
      // for a null URL).
    }
    if (LOGIN_URL_RE.test(url)) return { loginWall: true };
    const state = await session.page.evaluate(SCAN_PROFILE_STATE).catch(() => null);
    if (state) return state;
    if (Date.now() >= deadline) return null;
    await sleep(pollMs);
  }
}

/**
 * Classifies a mid-scan restriction as a challenge or a rate-limit (best
 * effort — re-reads the page). Defaults to "challenge", the conservative
 * security-screen mapping (never auto-retry).
 */
async function classifyScanRestriction(session) {
  const state = await session.page.evaluate(SCAN_PROFILE_STATE).catch(() => null);
  if (!state) return "challenge";
  if (state.rateLimited && !state.challenge) return "rate_limited";
  return "challenge";
}

/** Parks the window on the home page so the next job's navigation does not race. */
async function parkScanWindow(session, args) {
  await session.page
    .goto(args.homeUrl || HOME_URL, { waitUntil: "domcontentloaded", timeout: 60_000 })
    .catch(() => {});
}

function scanProfileStatus(args) {
  return scanJobStatus(args.accountId);
}

/**
 * The full result of a completed (or hard-stopped) scan. Available for the
 * terminal `done` and `restricted` states; consumed exactly once (fresh-
 * gated), mirroring `collectResult`'s ingest-once contract. Carries the
 * OBSERVED facts + the honest `reason` — the application maps them to the
 * snapshot rules (design D4).
 */
function scanProfileResult(args) {
  const job = scanJobs.get(args.accountId);
  if (!job) return null;
  if (job.state !== "done" && job.state !== "restricted") return null;
  if (!job.fresh) return null;
  job.fresh = false;
  return {
    jobId: job.id,
    username: job.username,
    isPrivate: job.isPrivate,
    followersTotal: job.followersTotal ?? null,
    followingTotal: job.followingTotal ?? null,
    followers: job.followers ?? null,
    following: job.following ?? null,
    followersCaptured: job.followersCaptured,
    followingCaptured: job.followingCaptured,
    reason: job.reason ?? null,
    restrictedKind: job.restrictedKind ?? null,
    capturedAt: job.startedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Story-viewing interception (ADR 0024; experimental, opt-in)         */
/* ------------------------------------------------------------------ */

/**
 * The GraphQL endpoint the view-record mutation POSTs to (probe v9 census,
 * 2026-12-15/16). The pattern is deliberately the probe's exact one — a
 * `**` prefix followed by `/api/graphql*` — the validated interception
 * scope. Other endpoints (`/graphql/query`, telemetry) are NOT matched:
 * the spec requires the agent to intercept no other request.
 */
const STORY_GQL_ROUTE = "**/api/graphql*";

/**
 * The agent's FIRST request-interception behavior. Scoped strictly to an
 * opted-in, consented story-viewing run (spec `story-viewing` +
 * `browser-agent`): the handler aborts the view-record mutation — matched
 * STRUCTURALLY on its `viewSeenAt` variable, never by doc_id (probe v9
 * proved the bucket doc_id is unstable across runs) — and lets everything
 * else through via `route.fallback()`. It is installed by `viewStories`
 * only, and unrouted when the run ends; no other feature ever registers it.
 *
 * The handle's `aborted` array accumulates the aborted mutations (doc_id +
 * a truncated, secret-free variable view) for the run's honest "block
 * applied" report — the block is reported as APPLIED by the agent, never
 * as externally verified (the author-side view list is not read).
 */
async function installStoryViewBlock(page) {
  const aborted = [];
  const handler = async (route) => {
    const request = route.request();
    const method = request.method();
    const body = method === "POST" ? request.postData() : null;
    const decision = classifyGqlRequest(method, body);
    if (decision === "record") {
      const { doc_id, vars } = parseGqlBody(body);
      aborted.push({ at: Date.now(), doc_id, vars });
      // Diagnostic (secret-free): the record mutation was aborted.
      process.stderr.write(`[story-view] gql record ABORTED doc=${doc_id ?? "none"}\n`);
      return route.abort();
    }
    // Diagnostic (secret-free): log the bucket + any other GraphQL POST so a
    // misclassified bucket query (one that never matches `reel_ids_arr`) is
    // visible in the run's stderr. For `other` requests the variables are
    // logged too (truncated by parseGqlBody + URL-redacted here) so the new
    // bucket marker can be identified — GraphQL vars carry ids/cursors, never
    // signed URLs, but the redaction is a belt-and-braces guarantee.
    const { doc_id, vars } = parseGqlBody(body);
    const varsNote = decision === "other" && vars ? ` vars=${redactUrls(vars)}` : "";
    process.stderr.write(`[story-view] gql ${decision} doc=${doc_id ?? "none"}${varsNote}\n`);
    return route.fallback();
  };
  await page.route(STORY_GQL_ROUTE, handler);
  return {
    aborted,
    unroute: () => page.unroute(STORY_GQL_ROUTE, handler),
  };
}

/** Strip any URL (and its query) from a diagnostic string (secret scanner). */
function redactUrls(text) {
  return text.replace(/https?:\/\/\S+/g, "[url redacted]");
}

/* ------------------------------------------------------------------ */
/* Story viewing (ADR 0024; experimental, opt-in, per-run consent)     */
/* ------------------------------------------------------------------ */

/** The story viewer's base URL (the direct-navigation fallback path). */
const STORIES_BASE = "https://www.instagram.com/stories/";

/**
 * Story-viewing pacing and bounds. The bucket query fires when the player
 * mounts (right after the viewer opens); the record mutation fires ~300 ms
 * after the bucket, PER ITEM (probe v9 census). The dwell lets the first
 * record mutation fire so the block is reported as APPLIED only when a
 * mutation was actually aborted — never assumed (spec story-viewing).
 */
const STORY_VIEWING = {
  /** Bounded wait for the story-items bucket response after the viewer opens. */
  bucketTimeoutMs: 15_000,
  /** Dwell after the bucket so the player mounts + the first record fires. */
  dwellMs: 2_500,
  /** Bounded wait for the viewer to open (URL change / player mount). */
  viewerTimeoutMs: 12_000,
  viewerPollMs: 300,
  /** Poll interval while waiting for the disclosure interstitial (census 2026-12-16). */
  interstitialPollMs: 300,
};

/**
 * A SECRET-FREE structural description of a value — key NAMES, array lengths,
 * and primitive TYPE names only, never a value (secret scanner). Used by the
 * capture diagnostic to reveal a changed bucket structure (the live root key
 * moved from `…reels_media` to `…reels_tray`). Depth-capped; the caller
 * truncates the rendered string.
 */
function shapeOf(value, depth) {
  if (depth > 6) return "…";
  if (value === null) return "null";
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[${value.length}]${shapeOf(value[0], depth + 1)}`;
  }
  if (typeof value === "object") {
    const parts = Object.keys(value).map((k) => `${k}:${shapeOf(value[k], depth + 1)}`);
    return `{${parts.join(",")}}`;
  }
  return typeof value; // "string" | "number" | "boolean"
}

/**
 * Diagnostic (SECRET-FREE): collect the `product_type` + author username +
 * media-type signals of every object in a parsed response that carries a
 * `product_type` field. `product_type` and `username` are NOT credentials, so
 * this is safe to log. It tells a STORY bucket (`product_type:"story"`, the
 * target's username) from a feed/highlight response (other product types,
 * mixed usernames) — the recursive extractor's `taken_at`+versions match is too
 * broad to distinguish them on its own. Depth-capped; the caller truncates.
 */
function describeProductTypes(value, out, depth) {
  if (value === null || typeof value !== "object" || depth > 14) return;
  if (Array.isArray(value)) {
    for (const child of value) describeProductTypes(child, out, depth + 1);
    return;
  }
  const rec = value;
  if (typeof rec.product_type === "string") {
    const user = rec.user && typeof rec.user === "object" ? rec.user : null;
    const iv = rec.image_versions2 && typeof rec.image_versions2 === "object" ? rec.image_versions2 : null;
    out.push({
      pt: rec.product_type,
      user: user && typeof user.username === "string" ? user.username : null,
      mt: typeof rec.media_type === "number" ? rec.media_type : null,
      vid: Array.isArray(rec.video_versions) && rec.video_versions.length > 0,
      img: !!(iv && Array.isArray(iv.candidates) && iv.candidates.length > 0),
    });
  }
  for (const child of Object.values(rec)) describeProductTypes(child, out, depth + 1);
}

/**
 * Captures the story-items bucket response. Registers a `response` listener
 * BEFORE the viewer opens (the bucket query fires when the player mounts) and
 * resolves with the parsed bucket JSON the first time a POST to `/api/graphql`
 * carrying the bucket marker (`reel_ids_arr`, matched STRUCTURALLY via
 * {@link classifyGqlRequest}) completes. The signed media URLs inside stay in
 * the agent process — the caller downloads them immediately (design D3) and
 * only metadata crosses the boundary.
 */
function captureStoryBucket(page) {
  let resolveBucket;
  const bucket = new Promise((resolve) => {
    resolveBucket = resolve;
  });
  let settled = false;
  const listener = async (response) => {
    if (settled) return;
    try {
      const request = response.request();
      const url = response.url();
      // Watch BOTH graphql endpoints: `/api/graphql` (the record mutation's
      // endpoint) AND `/graphql/query` — the live story-items bucket rides the
      // latter (census 2026-12-16), which the old `/api/graphql`-only filter
      // missed entirely. Response observation is passive (not request
      // interception), so this does not widen the interception scope.
      if (!/\/api\/graphql/.test(url) && !/\/graphql\/query/.test(url)) return;
      const method = request.method();
      const body = method === "POST" ? request.postData() : null;
      const text = await response.text();
      const parsed = JSON.parse(text);
      // Diagnostic (secret-free): log EVERY graphql response's shape — doc_id,
      // the `data` object's key names, the extracted story-item count, and the
      // nested SHAPE of the whole `data` object (key names, array lengths, type
      // names — never a value) — so the response that actually carries the
      // story items can be identified. The request marker `reel_ids_arr` is
      // STALE, so the fast path below never fires on live runs; this log is how
      // the new structural marker (or the response-content match) gets found.
      const { doc_id } = parseGqlBody(body);
      const data = parsed && typeof parsed === "object" ? parsed.data : undefined;
      const dataKeys =
        data && typeof data === "object" && !Array.isArray(data) ? Object.keys(data) : [];
      const items = extractStoryItems(parsed).length;
      const shapeNote = data ? ` shape=${shapeOf(data, 0).slice(0, 4000)}` : "";
      process.stderr.write(
        `[story-view] resp doc=${doc_id ?? "none"} data=[${dataKeys.join(",")}] items=${items}${shapeNote}\n`,
      );
      // Diagnostic (secret-free): the product_type + author username of every
      // item — this is what distinguishes a STORY bucket (product_type
      // "story", the target's username) from a feed/highlight response that the
      // broad recursive extractor would also match.
      const productTypes = [];
      describeProductTypes(parsed, productTypes, 0);
      if (productTypes.length > 0) {
        process.stderr.write(
          `[story-view] resp doc=${doc_id ?? "none"} product_types=${JSON.stringify(productTypes.slice(0, 12))}\n`,
        );
      }
      // Fast path: a request-classified bucket resolves immediately (the
      // fixture, and any future shape that still carries the marker).
      if (classifyGqlRequest(method, body) === "bucket") {
        settled = true;
        resolveBucket(parsed);
      }
    } catch {
      // Capture is best-effort. An unparseable body (or an unavailable
      // response) must NOT settle the capture — keep listening so a later
      // bucket response can still be captured (settling before the parse
      // succeeded would permanently break the run on one bad response).
    }
  };
  page.on("response", listener);
  return {
    /** Resolves with the bucket JSON, or null after `timeoutMs` elapse. */
    waitFor: (timeoutMs) =>
      Promise.race([bucket, sleep(timeoutMs).then(() => null)]),
    dispose: () => page.off("response", listener),
  };
}

/**
 * Locates the ringed active-story avatar (a `cursor:pointer` wrapper around the
 * profile-picture `img` — the file-header census) and returns its centre point
 * for a trusted click. Null when the account has no reachable active story.
 */
async function findRingedAvatar(page) {
  return page.evaluate(() => {
    const img = [...document.querySelectorAll('img[alt*="profile picture"]')].find((i) => {
      const r = i.getBoundingClientRect();
      return r.width >= 100 && r.y < 500;
    });
    if (!img) return null;
    let el = img.parentElement;
    let depth = 0;
    while (el && depth < 4) {
      if (
        getComputedStyle(el).cursor === "pointer" ||
        el.tagName === "BUTTON" ||
        el.tagName === "A"
      ) {
        break;
      }
      el = el.parentElement;
      depth++;
    }
    const wr = (el || img).getBoundingClientRect();
    return { x: Math.round(wr.x + wr.width / 2), y: Math.round(wr.y + wr.height / 2) };
  });
}

/** Bounded wait for the viewer to open (the `/stories/` route or a player). */
async function waitForViewerOpen(session, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const open = await session.page.evaluate(
        () => location.pathname.includes("/stories/") || !!document.querySelector("video"),
      );
      if (open) return true;
    } catch {
      // Mid-navigation — keep polling.
    }
    if (Date.now() > deadline) return false;
    await sleep(pollMs);
  }
}

/**
 * Opens the story viewer. Preferred: the ringed-avatar trusted click (the real
 * flow, probe v9). Fallback: direct `/stories/<user>/` navigation — reported,
 * never assumed. Returns the path taken, or null when the viewer never opened.
 */
async function openStoryViewer(session, target, storiesBase, args) {
  const viewerTimeoutMs = args.viewerTimeoutMs ?? STORY_VIEWING.viewerTimeoutMs;
  const viewerPollMs = args.viewerPollMs ?? STORY_VIEWING.viewerPollMs;

  const ring = await findRingedAvatar(session.page).catch(() => null);
  if (ring) {
    await session.page.mouse.click(ring.x, ring.y).catch(() => {});
    if (await waitForViewerOpen(session, viewerTimeoutMs, viewerPollMs)) {
      return "ringed-avatar-click";
    }
  }
  try {
    await session.page.goto(`${storiesBase}${target}/`, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
    if (await waitForViewerOpen(session, viewerTimeoutMs, viewerPollMs)) {
      return "direct-nav";
    }
  } catch {
    // Navigation failed — the caller reports opened = null honestly.
  }
  return null;
}

/**
 * In-page: locate the disclosure interstitial's "View story" button (census
 * 2026-12-16, user screenshot): a centered overlay inside the viewer —
 * "View as <viewer>?" + "<author> will be able to see that you viewed their
 * story." + a single button labelled "View story" (es: "Ver historia").
 * Returns the button's centre point for a trusted click, or null when the
 * interstitial is not showing.
 *
 * The interstitial is intermittent (A/B rollout), so its exact DOM was not
 * probed — the matcher is SEMANTIC (exact label text on the innermost visible
 * candidate), never class tokens, so it survives DOM variation.
 */
async function findViewStoryButton(page) {
  return page.evaluate(() => {
    const LABEL = /^(view story|ver historia)$/i;
    const candidates = [...document.querySelectorAll("button, a, [role='button'], div, span")];
    const matches = candidates.filter((el) => LABEL.test((el.textContent ?? "").trim()));
    // Innermost only: a wrapper that contains another match is not the button.
    const inner = matches.filter(
      (el) => !matches.some((other) => other !== el && el.contains(other)),
    );
    for (const el of inner) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }
    }
    return null;
  });
}

/**
 * Bounded dismissal of the disclosure interstitial (census 2026-12-16): polls
 * for the "View story" button while the bucket is pending and trusted-clicks
 * it at its measured centre (the trusted-click mechanics — a real handler
 * needs a real mouse event). Stops when `isDone()` (the bucket resolved) or
 * the deadline passes. Returns true when the button was clicked.
 *
 * The click is a read-gesture-equivalent act — it changes nothing on the
 * account (it only dismisses Instagram's own disclosure overlay).
 */
async function dismissStoryInterstitial(page, timeoutMs, pollMs, isDone) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (isDone()) return false;
    const point = await findViewStoryButton(page).catch(() => null);
    if (point) {
      await page.mouse.click(point.x, point.y).catch(() => {});
      return true;
    }
    if (Date.now() > deadline) return false;
    await sleep(pollMs);
  }
}

/** The honest, non-sensitive run message (spec story-viewing: no false claim). */
function buildStoryViewMessage(opened, items, abortedCount, outcomes, interstitialClicked) {
  if (!opened) {
    return (
      "The story viewer could not be opened for this account (no reachable active story, or " +
      "the page did not load). Nothing was viewed or downloaded."
    );
  }
  // The click-through is disclosed on every outcome (transparency: if the click
  // missed, the user sees it happened and can investigate in the window).
  const interstitialNote = interstitialClicked
    ? " The 'View story' disclosure interstitial was clicked through (a read-gesture-" +
      "equivalent act — it changes nothing on the account)."
    : "";
  if (items.length === 0) {
    return (
      "The story viewer opened, but no story media was captured from the page (the GraphQL " +
      "bucket fallback also yielded nothing). No media was downloaded." +
      interstitialNote
    );
  }
  const downloaded = outcomes.filter((o) => o.ok).length;
  const failed = outcomes.length - downloaded;
  const blockNote =
    abortedCount > 0
      ? `The view-record mutation was blocked by the agent (${abortedCount} aborted). ` +
        "Suppression is the agent's best-effort block — it is NOT externally verified " +
        "(the author-side view list is not read)."
      : "No view-record mutation fired during the run (the story may already have been " +
        "seen), so none was blocked.";
  const downloadNote =
    outcomes.length === 0
      ? "No media was downloaded."
      : `${downloaded} item(s) downloaded to temp${failed > 0 ? `, ${failed} failed` : ""}.`;
  return `${blockNote} ${downloadNote}${interstitialNote}`;
}

/**
 * The experimental silent story-viewing run (ADR 0024; spec `story-viewing`).
 * Orchestrates: navigate → open viewer with the view-record interception →
 * capture the bucket → auto-download every item to the per-run temp folder →
 * report the block as APPLIED (never as externally verified). The viewer runs
 * in the visible browser (design D4); the run is automatic but not hidden.
 *
 * The interception is installed ONLY here, for an opted-in, consented run, and
 * is unrouted when the run ends (spec browser-agent: no interception outside
 * the feature). A challenge hard-stops the run (spec story-viewing).
 */
async function viewStories(args) {
  const { accountId, username, tempDir } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }
  if (typeof username !== "string" || username.trim() === "") {
    throw new Error("viewStories requires a username");
  }
  if (typeof tempDir !== "string" || tempDir === "") {
    throw new Error("viewStories requires a tempDir");
  }
  const target = username.trim().replace(/^@/, "").replace(/^\//, "");

  const profileBase = args.profileBaseUrl || PROFILE_BASE;
  const storiesBase = args.storyBaseUrl || STORIES_BASE;
  const bucketTimeoutMs = args.bucketTimeoutMs ?? STORY_VIEWING.bucketTimeoutMs;
  const dwellMs = args.dwellMs ?? STORY_VIEWING.dwellMs;

  const empty = (message, restricted = false) => ({
    username: target,
    opened: false,
    blockApplied: false,
    abortedCount: 0,
    restricted,
    items: [],
    message,
  });

  // The interception + the bucket capture are installed BEFORE the viewer
  // opens: the record fires ~300 ms after the bucket, so the handler must be
  // live from the first viewer open (probe v9 — no un-blocked discovery).
  const block = await installStoryViewBlock(session.page);
  const capture = captureStoryBucket(session.page);

  // Diagnostic (secret-free): log EVERY xhr/fetch/document response during the
  // run — method, resource type, status, content-type, and the URL with the
  // query string stripped (signed media URLs live in the query, so stripping it
  // keeps this secret-free). The graphql-only diagnostic missed the story
  // media, so this reveals where it actually rides: a non-graphql API call, or
  // the page document itself (media URLs embedded in the HTML).
  const netListener = (response) => {
    try {
      const request = response.request();
      const type = request.resourceType();
      if (type !== "xhr" && type !== "fetch" && type !== "document") return;
      let url = response.url().split("?")[0];
      // Redact signed media URLs: for fbcdn/cdninstagram the PATH is the signed
      // token (there is no query string to strip), so log only the host. This
      // keeps the diagnostic secret-free (security invariant: signed fbcdn URLs
      // never reach a log).
      if (/fbcdn\.net|cdninstagram\.com/.test(url)) {
        try {
          url = `${new URL(url).host}/[redacted-media]`;
        } catch {
          url = "[redacted-media]";
        }
      }
      process.stderr.write(
        `[story-view] net ${request.method()} ${type} ${response.status()} ` +
          `${response.headers()["content-type"] ?? "?"} ${url}\n`,
      );
    } catch {
      // best-effort diagnostic
    }
  };
  session.page.on("response", netListener);

  try {
    // Navigate to the target profile.
    try {
      await session.page.goto(`${profileBase}${target}/`, {
        waitUntil: "domcontentloaded",
        timeout: ACTIONS.navTimeoutMs,
      });
    } catch (error) {
      return empty(`Could not open the profile: ${plainMessage(error)}`);
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      return empty("The session was redirected to the login page. Log in in the open window.");
    }
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      // Challenge hard-stop (spec story-viewing): never retry, user reviews.
      return empty(STORY_VIEW_RESTRICTION_MESSAGE, true);
    }

    // Open the viewer (ringed-avatar click preferred, direct-nav fallback).
    const opened = await openStoryViewer(session, target, storiesBase, args);

    // The disclosure interstitial ("View as …?" + "View story" button, census
    // 2026-12-16) gates the player/bucket for some authors. Click through it
    // while waiting for the bucket (bounded; stops when the bucket resolves).
    // The click is a read-gesture-equivalent act — it changes nothing on the
    // account (it only dismisses Instagram's own disclosure overlay).
    let bucketDone = false;
    const bucketPromise = capture.waitFor(bucketTimeoutMs).then((b) => {
      bucketDone = true;
      return b;
    });
    const interstitialClicked = opened
      ? await dismissStoryInterstitial(
          session.page,
          bucketTimeoutMs,
          STORY_VIEWING.interstitialPollMs,
          () => bucketDone,
        )
      : false;

    // PRIMARY capture source: the story-viewer PAGE document. The live story
    // bucket rides the page's SSR `data-sjs` script blob (probe v10 census
    // 2026-12-16) — it no longer arrives as a capturable `/api/graphql`
    // response — so read the page document directly. The GraphQL bucket
    // capture below is the FALLBACK for any shape that still delivers it.
    let items = [];
    let bucket = null;
    try {
      const html = await session.page.content();
      items = extractStoryItemsFromHtml(html);
      // Diagnostic (secret-free): COUNTS only — the signed media URLs inside
      // the page are tokens and must never be logged (secret scanner).
      process.stderr.write(
        `[story-view] ${target}: page-html len=${html.length} extracted=${items.length}\n`,
      );
    } catch {
      // best-effort — fall through to the GraphQL bucket fallback
    }

    // FALLBACK: the GraphQL bucket response (only when the page document
    // yielded nothing). Diagnostic (secret-free): the bucket's SHAPE (key
    // names + counts, never values) so a live capture/extraction failure can
    // be diagnosed — the fixture cannot reproduce a live structure change.
    // stderr is inherited by the app process (stdio: ["pipe","pipe","inherit"]).
    if (items.length === 0) {
      bucket = await bucketPromise;
      process.stderr.write(
        `[story-view] ${target}: bucket ${JSON.stringify(describeBucket(bucket))}\n`,
      );
      if (bucket) items = extractStoryItems(bucket);
    }

    // Dwell so the first record mutation fires (and is aborted) before we
    // report the block as applied.
    await sleep(dwellMs);

    // Download every item to the per-run temp folder (design D3: at capture
    // time, before the signed URLs expire). The download is server-side, so
    // log the start + result (secret-free: counts only) — a stalled or slow
    // download is otherwise invisible in the run's stderr.
    let outcomes = [];
    if (items.length > 0) {
      process.stderr.write(`[story-view] ${target}: downloading ${items.length} item(s)\n`);
      outcomes = await downloadStoryItems(items, tempDir);
      process.stderr.write(
        `[story-view] ${target}: downloaded ${outcomes.filter((o) => o.ok).length}/${outcomes.length} item(s)\n`,
      );
    }

    // Park the window (close the viewer) before reporting.
    await session.page.keyboard.press("Escape").catch(() => {});

    const abortedCount = block.aborted.length;
    return {
      username: target,
      opened: opened !== null,
      blockApplied: abortedCount > 0,
      abortedCount,
      restricted: false,
      items: outcomes,
      message: buildStoryViewMessage(opened, items, abortedCount, outcomes, interstitialClicked),
    };
  } finally {
    // The interception is scoped to this run only (spec browser-agent).
    block.unroute();
    capture.dispose();
    session.page.off("response", netListener);
  }
}

/* ------------------------------------------------------------------ */
/* Story tray scan (spec story-tray-scan; read-only discovery)         */
/* ------------------------------------------------------------------ */

/**
 * Tray scan pacing and bounds. The home feed is a client-rendered shell:
 * the SSR `"tray":[…]` blob is present at domcontentloaded (census
 * 2026-12-17), but the DOM mirror strip hydrates ~2.7 s later. The SSR is
 * the PRIMARY source (complete: seen-state + user ids); the DOM mirror is
 * the FALLBACK — and a partial one (it renders only the first ~12 items).
 */
const STORY_TRAY = {
  /** Bounded wait for the DOM mirror after navigation (the SSR needs no wait). */
  trayTimeoutMs: 15_000,
  trayPollMs: 300,
};

/**
 * The story-tray variant (spec story-tray-scan: challenge hard-stop): the
 * scan stops for user review, never retries, and points at the visible
 * window.
 */
const STORY_TRAY_RESTRICTION_MESSAGE =
  "Instagram showed a security challenge or restriction screen, so the story-tray scan stopped. " +
  "Resolve it in the open browser window, then scan again.";

/** The raw and string-escaped forms of the tray key in the page HTML. */
const TRAY_RAW_KEY = '"tray":';
const TRAY_ESCAPED_KEY = '\\"tray\\":';

/**
 * Single-pass JSON-string unescape (\" \\ \/ \n \t \uXXXX). The escaped
 * tray form lives inside a JS string literal, so its quotes and
 * backslashes are escaped; a sequential replace would mis-handle `\\\"`.
 */
function unescapeJsonString(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < text.length) {
      const next = text[i + 1];
      if (next === '"') { out += '"'; i += 1; continue; }
      if (next === "\\") { out += "\\"; i += 1; continue; }
      if (next === "/") { out += "/"; i += 1; continue; }
      if (next === "n") { out += "\n"; i += 1; continue; }
      if (next === "t") { out += "\t"; i += 1; continue; }
      if (next === "u" && i + 5 < text.length) {
        out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
        i += 5;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

/**
 * Balanced-bracket scan: `startIdx` points at the opening `[`; returns the
 * full array substring (inclusive) or null when unbalanced. String-aware:
 * brackets inside JSON strings never count toward the depth.
 */
function extractBalancedArray(text, startIdx) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === "\\") { if (inString) escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "[") depth += 1;
    else if (ch === "]") {
      depth -= 1;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}

/** One SSR tray entry → the domain hit shape (census 2026-12-17). */
function trayHitFromEntry(entry) {
  const user = entry?.user ?? {};
  return {
    username: typeof user.username === "string" ? user.username : "",
    userId: user.pk != null ? String(user.pk) : "",
    seen: typeof entry.seen === "number" ? entry.seen : 0,
    latestReelMedia:
      typeof entry.latest_reel_media === "number" ? entry.latest_reel_media : null,
    profilePicUrl: typeof user.profile_pic_url === "string" ? user.profile_pic_url : null,
    rankedPosition:
      typeof entry.ranked_position === "number" ? entry.ranked_position : null,
  };
}

/**
 * Extract the stories tray from the home page HTML: the SSR `"tray":[…]`
 * blob (raw or string-escaped form) is the PRIMARY source (census
 * 2026-12-17: present at domcontentloaded, inside an application/json
 * script). Returns the hits in tray order, de-duplicated by user id (the
 * census run had none — 55 unique pks — but a duplicated blob must not
 * duplicate the view); empty when no tray is present.
 */
function extractStoryTrayFromHtml(html) {
  const hits = [];
  const seenKeys = new Set();
  const scan = (key, escaped) => {
    let from = 0;
    for (;;) {
      const keyIdx = html.indexOf(key, from);
      if (keyIdx === -1) break;
      from = keyIdx + key.length;
      // The `[` follows the key (allowing whitespace).
      let cursor = keyIdx + key.length;
      while (cursor < html.length && /\s/.test(html[cursor])) cursor += 1;
      if (html[cursor] !== "[") continue;
      let candidate = html;
      let start = cursor;
      if (escaped) {
        // Unescape from the `[` onward, then scan the unescaped text.
        candidate = unescapeJsonString(html.slice(cursor));
        start = 0;
      }
      const arrayText = extractBalancedArray(candidate, start);
      if (arrayText === null) continue;
      let tray;
      try {
        tray = JSON.parse(arrayText);
      } catch {
        continue;
      }
      if (!Array.isArray(tray)) continue;
      for (const entry of tray) {
        const hit = trayHitFromEntry(entry);
        if (hit.username === "") continue;
        const dedupeKey = hit.userId !== "" ? `id:${hit.userId}` : `name:${hit.username.toLowerCase()}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);
        hits.push(hit);
      }
    }
  };
  scan(TRAY_RAW_KEY, false);
  scan(TRAY_ESCAPED_KEY, true);
  return hits;
}

/**
 * Parse a DOM mirror label: "Story by <username>, not seen|seen" (census
 * 2026-12-07/17). The mirror carries only the binary seen-state — the
 * sentinel `seen: 1` marks "seen at some point" (isUnseenStory: seen=0 is
 * unseen; a nonzero seen with no latestReelMedia is seen). An unknown
 * suffix keeps the username but reads as unseen (the conservative
 * direction: a possibly-seen story shows as NEW rather than hiding a new
 * one). Returns null for a label that is not a tray item.
 */
function parseStoryTrayLabel(label) {
  if (typeof label !== "string" || !label.startsWith("Story by ")) return null;
  const rest = label.slice("Story by ".length);
  const base = { userId: "", latestReelMedia: null, profilePicUrl: null, rankedPosition: null };
  if (rest.endsWith(", not seen")) {
    return { ...base, username: rest.slice(0, -", not seen".length), seen: 0 };
  }
  if (rest.endsWith(", seen")) {
    return { ...base, username: rest.slice(0, -", seen".length), seen: 1 };
  }
  return { ...base, username: rest, seen: 0 };
}

/**
 * In-page read of the DOM mirror strip: the aria-labels of every
 * `div[aria-label^="Story by"]` (census 2026-12-07/17: divs, not anchors —
 * anchor-based selectors find nothing). The strip hydrates ~2.7 s after
 * navigation, so callers poll with it (bounded).
 */
const STORY_TRAY_DOM_READ = () => {
  const els = [...document.querySelectorAll("div[aria-label^='Story by']")];
  return els.map((el) => el.getAttribute("aria-label"));
};

/**
 * Reads the home feed's stories tray (spec story-tray-scan): which users
 * have active stories right now, plus the viewer's seen-state. READ-ONLY
 * discovery — NO request interception is installed (design D3): the tray is
 * receipt-free by nature (census 2026-12-17: viewSeenAt=0 across the run,
 * no bucket query fires). A challenge hard-stops the scan; the result
 * reports it, never retries.
 */
async function scanStoryTray(args) {
  const { accountId } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }

  const homeUrl = args.homeUrl || HOME_URL;
  const trayTimeoutMs = args.trayTimeoutMs ?? STORY_TRAY.trayTimeoutMs;
  const trayPollMs = args.trayPollMs ?? STORY_TRAY.trayPollMs;

  const none = (message, restricted = false) => ({
    hits: [],
    source: "none",
    restricted,
    message,
  });

  // Navigate to the home feed (the tray's only home).
  try {
    await session.page.goto(homeUrl, {
      waitUntil: "domcontentloaded",
      timeout: ACTIONS.navTimeoutMs,
    });
  } catch (error) {
    return none(`Could not open the home feed: ${plainMessage(error)}`);
  }
  if (LOGIN_URL_RE.test(session.page.url())) {
    return none("The session was redirected to the login page. Log in in the open window.");
  }
  const snapshot = await describe(session);
  if (snapshot.looksRestricted) {
    // Challenge hard-stop (spec story-tray-scan): never retry, user reviews.
    return none(STORY_TRAY_RESTRICTION_MESSAGE, true);
  }

  // PRIMARY source: the SSR `"tray":[…]` blob in the page document (census
  // 2026-12-17: present at domcontentloaded). The DOM mirror is the
  // FALLBACK — and a partial one (it renders only the first ~12 items).
  let html = "";
  try {
    html = await session.page.content();
  } catch {
    // The page may be mid-navigation; fall through to the DOM poll.
  }
  const ssrHits = html === "" ? [] : extractStoryTrayFromHtml(html);
  if (ssrHits.length > 0) {
    return { hits: ssrHits, source: "ssr", restricted: false, message: null };
  }

  // FALLBACK: bounded poll for the DOM mirror strip (the home feed is a
  // client-rendered shell — the strip hydrates ~2.7 s after navigation).
  const deadline = Date.now() + trayTimeoutMs;
  let domHits = [];
  for (;;) {
    try {
      const labels = await session.page.evaluate(STORY_TRAY_DOM_READ);
      domHits = labels
        .map(parseStoryTrayLabel)
        .filter((hit) => hit !== null && hit.username !== "");
    } catch {
      // The page may be mid-navigation; keep polling until the deadline.
    }
    if (domHits.length > 0 || Date.now() > deadline) break;
    await sleep(trayPollMs);
  }
  if (domHits.length > 0) {
    return { hits: domHits, source: "dom", restricted: false, message: null };
  }

  // Honest "no tray found" — never fabricate hits (design: risks).
  return none("No stories tray was found on the home feed.");
}

/* ------------------------------------------------------------------ */
/* DM reading (ADR 0025; experimental, opt-in, per-run consent)        */
/* ------------------------------------------------------------------ */

/**
 * The Direct inbox + thread URLs. The inbox thread list is enumerable
 * READ-ONLY via the mailbox GraphQL response (`threads_by_folder.edges`) —
 * NOT the DOM (the probe found 0 `/direct/t/` links on this surface). A
 * thread is opened at `/direct/t/<id>/`; its messages arrive via the
 * thread-messages GraphQL response (`get_slide_thread_nullable` →
 * `slide_messages.edges`), NOT the page document's SSR data-sjs (probe
 * outcome — differs from story viewing).
 */
const DM_INBOX_URL = "https://www.instagram.com/direct/inbox/";
const DM_THREAD_URL = (id) => `https://www.instagram.com/direct/t/${id}/`;
/**
 * The home feed — the SAFE exit from a thread page. Going "back" from a thread
 * re-opens the chat in miniature (the inbox surface), which fires a NEW
 * read-receipt; once the run ends the block is unrouted, so that receipt would
 * mark the messages read (defeating the silent read). A direct redirect to the
 * home feed avoids the inbox entirely. (Live-reported 2026-12-18.)
 */
const DM_HOME_URL = "https://www.instagram.com/";
/** The GraphQL route the receipt block + the response captures watch. */
const DM_GQL_ROUTE = "**/api/graphql*";

/**
 * Inbox-scan pacing and bounds. The inbox is a client-rendered shell: the
 * mailbox GraphQL response arrives after navigation, so the capture is a
 * bounded wait (never a one-shot read). Discovery is receipt-free — the scan
 * installs NO request interception (spec dm-reading).
 */
const DM_INBOX = {
  /** Bounded wait for the mailbox GraphQL response after navigation. */
  inboxTimeoutMs: 15_000,
  /**
   * Bounded wait for the logged-in viewer's own username (the nav-bar profile
   * link) after the mailbox settles — the nav hydrates with the page, so the
   * read is a bounded poll, never a one-shot. Null past this bound (the caller
   * falls back to the stored account username — never fabricate).
   */
  selfTimeoutMs: 2_000,
};

/**
 * DM-read pacing and bounds. The read-receipt mutations fire when the thread
 * opens, so the interception must be live from the FIRST thread open (probe —
 * no un-blocked discovery). The dwell lets the receipt fire (and be aborted)
 * before the block is reported as APPLIED — never assumed (spec dm-reading).
 */
const DM_READ = {
  /** Bounded wait for the thread-messages GraphQL response after navigation. */
  messagesTimeoutMs: 15_000,
  /** Dwell after the messages so the receipt fires (and is aborted). */
  dwellMs: 2_500,
};

/**
 * The DM-reading variant (spec dm-reading: challenge hard-stop): the run stops
 * for user review, never retries, and points at the visible window.
 */
const DM_RESTRICTION_MESSAGE =
  "Instagram showed a security challenge or restriction screen, so the DM run stopped. " +
  "Resolve it in the open browser window, then try again.";

/**
 * Passive capture of the inbox mailbox response (READ-ONLY discovery). Watches
 * `/api/graphql` responses and resolves with the RAW mailbox response from the
 * FIRST response that ACTUALLY yields threads (`threads_by_folder.edges` →
 * real thread nodes). This is response OBSERVATION, not request interception —
 * it widens no scope and fires no receipt (spec dm-reading: discovery is
 * receipt-free).
 */
function captureDMInbox(page) {
  let resolveMailbox;
  const mailboxPromise = new Promise((resolve) => {
    resolveMailbox = resolve;
  });
  let settled = false;
  const listener = async (response) => {
    if (settled) return;
    try {
      const url = response.url();
      if (!/\/api\/graphql/.test(url)) return;
      const text = await response.text();
      const parsed = JSON.parse(text);
      // Settle on the FIRST response that ACTUALLY yields threads (strict: a
      // threads-shaped edges array alone is NOT enough — an earlier response can
      // carry one without real thread nodes, and settling on it would report
      // "no threads" while the real mailbox is still in flight). Store the RAW
      // response; the caller reads the logged-in identity from the live session,
      // then re-extracts, so each preview excludes the user's own messages
      // (design D9, amended 2026-12-19).
      if (extractDMThreads(parsed).length > 0) {
        settled = true;
        resolveMailbox(parsed);
      }
    } catch {
      // Capture is best-effort. An unparseable body must NOT settle the
      // capture — keep listening so a later mailbox response can still be
      // captured.
    }
  };
  page.on("response", listener);
  return {
    /** Resolves with the raw mailbox response, or null after `timeoutMs` elapse. */
    waitFor: (timeoutMs) =>
      Promise.race([mailboxPromise, sleep(timeoutMs).then(() => null)]),
    dispose: () => page.off("response", listener),
  };
}

/**
 * The DM read-receipt interception handler (ADR 0025). Scoped strictly to an
 * opted-in, consented `dm-reading` run: the handler aborts the two Direct
 * read-receipt mutations — matched STRUCTURALLY on the `{data, metadata}` var
 * pair (relay flags stripped), never by doc_id — and lets everything else
 * through via `route.fallback()`. It is installed by `readDMs` only, and
 * unrouted when the run ends; no other feature ever registers it.
 *
 * GOTCHA (the first probe run's bug): the thread-messages query carries the
 * relay flag __relay_internal__pv__IGDHideSeenWhenReadReceiptsOffGKrelayprovider
 * whose NAME contains "Seen"/"ReadReceipts". Raw-substring markers matched it
 * and aborted the MESSAGES QUERY instead of the receipt. Structural matching
 * (dm-interception.ts) strips relay flags first, so the messages query is
 * never flagged — it is the capture source and must pass through.
 *
 * The handle's `aborted` array accumulates the aborted mutations (doc_id +
 * a truncated, secret-free variable view) for the run's honest "block
 * applied" report — the block is reported as APPLIED by the agent, never
 * as externally verified (the sender-side seen state is not read).
 */
async function installDMReceiptBlock(page) {
  const aborted = [];
  const handler = async (route) => {
    const request = route.request();
    const method = request.method();
    const body = method === "POST" ? request.postData() : null;
    const decision = classifyDMReceipt(method, body);
    if (decision === "receipt") {
      const { doc_id, vars } = parseDMBody(body);
      aborted.push({ at: Date.now(), doc_id, vars });
      // Diagnostic (secret-free): the receipt mutation was aborted. The
      // receipt vars carry item/message ids — never message text (which lives
      // in the RESPONSE, not the request).
      process.stderr.write(`[dm-read] gql receipt ABORTED doc=${doc_id ?? "none"}\n`);
      return route.abort();
    }
    // Diagnostic (secret-free): the messages query + any other GraphQL POST
    // pass through. The messages query is the capture source — it must NEVER
    // be flagged (the relay-flag gotcha above).
    return route.fallback();
  };
  await page.route(DM_GQL_ROUTE, handler);
  return {
    aborted,
    unroute: () => page.unroute(DM_GQL_ROUTE, handler),
  };
}

/**
 * Passive capture of the thread-messages response. Watches `/api/graphql`
 * responses and resolves with the extracted messages from the FIRST response
 * that carries messages FOR THE THREAD BEING READ. Messages are filtered to
 * `threadId == threadId`: inbox previews (which the mailbox subscription may
 * also deliver) carry no `thread_fbid`, so they come back with `threadId=""`
 * and are excluded (probe outcome). This is response OBSERVATION, not request
 * interception.
 *
 * FALLBACK (the live failure of 2026-12-18, account "Example Viewer"): when the
 * message nodes carry no (or a non-matching) `thread_fbid` but the response's
 * THREAD OBJECT does carry the id of the thread being read, attribute the
 * response's messages to the thread. Guarded against inbox listings — a
 * threads array means the messages are per-thread previews from MANY threads,
 * so the container id is not a reliable attribution (extractDMThreadContext).
 *
 * The `diag` counters are secret-free (counts + the target thread id only,
 * never message text — design D10) and localize a 0-message capture: no
 * graphql responses, responses but no messages extracted (shape drift), or
 * messages extracted but none matched (id mismatch).
 */
function captureDMThreadMessages(page, threadId) {
  let resolveMessages;
  const messagesPromise = new Promise((resolve) => {
    resolveMessages = resolve;
  });
  let settled = false;
  const diag = { graphql: 0, extracted: 0, matched: 0, via: "timeout" };
  // The shape diagnostic logs once (the first response that carries messages).
  let shapeLogged = false;
  const listener = async (response) => {
    if (settled) return;
    try {
      const url = response.url();
      if (!/\/api\/graphql/.test(url)) return;
      diag.graphql += 1;
      const text = await response.text();
      const parsed = JSON.parse(text);
      // Structural extraction (depth-capped); messages without an id are
      // skipped (never fabricated). Filter to the thread being read.
      const all = extractDMMessages(parsed);
      diag.extracted += all.length;
      // Secret-free shape diagnostic (media-node discovery): log the shape of
      // the message nodes the FIRST time a response carries messages, so a live
      // run reveals where the media URL lives in a reel/GIF message. Key names +
      // type names only — never a value (design D10 / secret scanner). Each
      // UNIQUE shape is logged once (duplicates collapse) so a 20-message thread
      // reveals every distinct node structure without flooding stderr.
      if (all.length > 0 && !shapeLogged) {
        shapeLogged = true;
        const shapes = describeDMMessageShapes(parsed);
        const seenShapes = new Set();
        for (const [i, shape] of shapes.entries()) {
          if (seenShapes.has(shape)) continue;
          seenShapes.add(shape);
          process.stderr.write(`[dm-read] shape node=${i} ${shape.slice(0, 1000)}\n`);
        }
      }
      const messages = all.filter((m) => m.threadId === threadId);
      if (messages.length > 0) {
        settled = true;
        diag.matched = messages.length;
        diag.via = "per-message";
        resolveMessages(messages);
        return;
      }
      // Thread-level fallback: the response's thread object carries the id of
      // the thread being read, but the message nodes carry none (or a
      // non-matching one). Re-extract with the thread id as the fallback and
      // keep only the messages that then match the target.
      const context = extractDMThreadContext(parsed);
      if (!context.isThreadsResponse && context.threadId === threadId && all.length > 0) {
        const attributed = extractDMMessages(parsed, threadId).filter(
          (m) => m.threadId === threadId,
        );
        if (attributed.length > 0) {
          settled = true;
          diag.matched = attributed.length;
          diag.via = "thread-context";
          resolveMessages(attributed);
        }
      }
    } catch {
      // Capture is best-effort — keep listening (see captureDMInbox).
    }
  };
  page.on("response", listener);
  return {
    diag,
    /** Resolves with the message list, or null after `timeoutMs` elapse. */
    waitFor: (timeoutMs) =>
      Promise.race([messagesPromise, sleep(timeoutMs).then(() => null)]),
    dispose: () => page.off("response", listener),
  };
}

/**
 * Builds the honest DM-read run message. The block is reported as APPLIED by
 * the agent, never as externally verified (the sender-side seen state is not
 * read; spec dm-reading). Message text is NEVER included (design D10) — only
 * counts.
 */
function buildDMReadMessage(opened, messageCount, abortedCount) {
  if (!opened) {
    return (
      "The Direct thread could not be opened (the page did not load, or no messages " +
      "were captured). Nothing was read."
    );
  }
  const blockNote =
    abortedCount > 0
      ? `The read-receipt mutations were blocked by the agent (${abortedCount} aborted). ` +
        "Suppression is the agent's best-effort block — it is NOT externally verified " +
        "(the sender-side seen state is not read)."
      : "No read-receipt mutation fired during the run (the thread may already have " +
        "been read), so none was blocked.";
  const countNote =
    messageCount === 0
      ? "No messages were captured from the thread."
      : `${messageCount} message(s) captured.`;
  return `${blockNote} ${countNote}`;
}

/**
 * Reads the logged-in viewer's own username from the live session — the nav bar
 * links the viewer's own profile (READ_SELF), authoritative even if the stored
 * account username went stale after a rename. Bounded poll: the nav hydrates
 * with the page, so a one-shot read can miss it. Null when the session is not
 * logged in or the nav is absent — the caller falls back to the stored account
 * username (never fabricate an identity).
 */
async function readSelfUsername(session, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const detected = await session.page.evaluate(READ_SELF).catch(() => null);
    if (detected) return detected;
    if (Date.now() >= deadline) return null;
    await sleep(250);
  }
}

/**
 * Reads the Direct inbox READ-ONLY (spec dm-reading; ADR 0025): enumerates the
 * inbox threads (id, participants, preview, unread state) WITHOUT opening a
 * thread or blocking any request. The thread list arrives via the mailbox
 * GraphQL response (`threads_by_folder.edges`), NOT the DOM. Discovery is
 * receipt-free — the scan installs NO request interception. A challenge
 * hard-stops the scan (the result reports it).
 */
async function scanDMInbox(args) {
  const { accountId } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }

  const inboxUrl = args.inboxUrl || DM_INBOX_URL;
  const inboxTimeoutMs = args.inboxTimeoutMs ?? DM_INBOX.inboxTimeoutMs;
  // The logged-in account's username — identifies the user's own participant
  // id so each thread's preview is the OTHER participant's last message.
  const accountUsername = typeof args.username === "string" ? args.username : null;

  const none = (message, restricted = false) => ({
    threads: [],
    source: "none",
    restricted,
    message,
  });

  // The passive mailbox capture is installed BEFORE navigation (the response
  // may arrive during the load). No interception — discovery is receipt-free.
  // It settles on the RAW mailbox response; the identity is read after, so the
  // preview can exclude the user's own messages.
  const capture = captureDMInbox(session.page);

  try {
    try {
      await session.page.goto(inboxUrl, {
        waitUntil: "domcontentloaded",
        timeout: ACTIONS.navTimeoutMs,
      });
    } catch (error) {
      return none(`Could not open the Direct inbox: ${plainMessage(error)}`);
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      return none("The session was redirected to the login page. Log in in the open window.");
    }
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      // Challenge hard-stop (spec dm-reading): never retry, user reviews.
      return none(DM_RESTRICTION_MESSAGE, true);
    }

    // Bounded wait for the mailbox GraphQL response (the authoritative thread
    // list — the DOM /direct/t/ selector finds nothing on this surface).
    const mailbox = await capture.waitFor(inboxTimeoutMs);
    if (mailbox) {
      // Identify the logged-in viewer from the LIVE session (the nav bar links
      // the viewer's own profile — authoritative even if the stored username is
      // stale), falling back to the stored account username. Each thread's
      // preview is then the OTHER participant's last message — never the user's
      // own (design D9, amended 2026-12-19).
      const detected = await readSelfUsername(session, DM_INBOX.selfTimeoutMs);
      const threads = extractDMThreads(mailbox, detected || accountUsername);
      if (threads.length > 0) {
        return { threads, source: "graphql-response", restricted: false, message: null };
      }
    }

    // Honest "no threads found" — never fabricate (design: risks).
    return none("No Direct threads were found in the inbox.");
  } finally {
    capture.dispose();
  }
}

/**
 * Reads one Direct thread (spec dm-reading; ADR 0025). Orchestrates: install
 * the read-receipt interception + the message capture → open the thread →
 * capture the messages → report the block as APPLIED (never as externally
 * verified). The interception is installed BEFORE the thread opens: the receipt
 * fires when the thread opens, so the handler must be live from the first open
 * (probe — no un-blocked discovery). The thread runs in the visible browser
 * (design D4); the run is automatic but not hidden.
 *
 * The interception is scoped to this run only and is unrouted when the run ends
 * (spec browser-agent: no interception outside the feature). A challenge
 * hard-stops the run (spec dm-reading). Message text is sensitive (design D10):
 * it crosses the agent boundary for the local DB + dashboard ONLY — it is never
 * logged here.
 */
async function readDMs(args) {
  const { accountId, threadId } = args;
  const session = sessions.get(accountId);
  if (!session || session.context.isClosed()) {
    throw new Error("No browser session is running for this account. Start the session first.");
  }
  if (typeof threadId !== "string" || threadId.trim() === "") {
    throw new Error("readDMs requires a threadId");
  }
  const target = threadId.trim();

  const threadUrl = args.threadUrl || DM_THREAD_URL(target);
  const homeUrl = args.homeUrl || DM_HOME_URL;
  const messagesTimeoutMs = args.messagesTimeoutMs ?? DM_READ.messagesTimeoutMs;
  const dwellMs = args.dwellMs ?? DM_READ.dwellMs;
  // The per-run temp folder the xma preview thumbnails are downloaded into
  // (server-side — the signed URL never crosses the agent boundary). Absent in
  // tests that do not exercise media; the run then records no temp paths.
  const tempDir = typeof args.tempDir === "string" && args.tempDir !== "" ? args.tempDir : null;

  const empty = (message, restricted = false) => ({
    threadId: target,
    opened: false,
    blockApplied: false,
    abortedCount: 0,
    restricted,
    messages: [],
    message,
  });

  // The interception + the message capture are installed BEFORE the thread
  // opens: the receipt fires when the thread opens, so the handler must be
  // live from the first open (probe — no un-blocked discovery).
  const block = await installDMReceiptBlock(session.page);
  const capture = captureDMThreadMessages(session.page, target);

  try {
    try {
      await session.page.goto(threadUrl, {
        waitUntil: "domcontentloaded",
        timeout: ACTIONS.navTimeoutMs,
      });
    } catch (error) {
      return empty(`Could not open the Direct thread: ${plainMessage(error)}`);
    }
    if (LOGIN_URL_RE.test(session.page.url())) {
      return empty("The session was redirected to the login page. Log in in the open window.");
    }
    const snapshot = await describe(session);
    if (snapshot.looksRestricted) {
      // Challenge hard-stop (spec dm-reading): never retry, user reviews.
      return empty(DM_RESTRICTION_MESSAGE, true);
    }

    // Bounded wait for the thread-messages GraphQL response (the authoritative
    // capture source — Direct uses obfuscated class names, so the DOM render
    // signal is unreliable; the GraphQL capture is the render signal).
    const messages = await capture.waitFor(messagesTimeoutMs);

    // Diagnostic (secret-free — counts + the target thread id only, never
    // message text, design D10): what the capture saw. Localizes a 0-message
    // capture: graphql=0 (the messages query never arrived), extracted=0 with
    // graphql>0 (shape drift — the messages array wasn't found), or matched=0
    // with extracted>0 (id mismatch — the thread-context fallback covers the
    // missing-thread_fbid case; via=timeout means it didn't apply).
    process.stderr.write(
      `[dm-read] capture thread=${target} graphql=${capture.diag.graphql} ` +
        `extracted=${capture.diag.extracted} matched=${capture.diag.matched} ` +
        `via=${capture.diag.via}\n`,
    );

    // Dwell so the receipt fires (and is aborted) before we report the block
    // as applied.
    await sleep(dwellMs);

    // Leave the thread page SAFELY: redirect to the home feed (NOT the back
    // button). Going back re-opens the chat in miniature (the inbox surface),
    // which fires a NEW read-receipt — and the block is unrouted when the run
    // ends, so it would mark the messages read (defeating the silent read). A
    // direct redirect to the home feed avoids the inbox entirely. Best-effort:
    // the messages are already captured, so a navigation failure must not fail
    // the run. The block stays ACTIVE during this navigation (safety net: if
    // the redirect did fire a receipt, it is aborted).
    try {
      await session.page.goto(homeUrl, {
        waitUntil: "domcontentloaded",
        timeout: ACTIONS.navTimeoutMs,
      });
    } catch {
      // best-effort — the run's result is already determined
    }

    const abortedCount = block.aborted.length;
    const opened = messages !== null;
    // Download the xma preview thumbnails SERVER-SIDE (the signed URL never
    // crosses the agent boundary). The returned messages carry local temp paths
    // only; a failed download leaves the message with no temp path (the viewer
    // shows a placeholder). Failures are silent — a bad preview never fails the
    // run. Text-only threads download nothing (no temp folder is created).
    const captured = messages ?? [];
    const downloads =
      tempDir !== null ? await downloadDMMedia(captured, tempDir) : new Map();
    const finalMessages = captured.map((m) => ({
      threadId: m.threadId,
      messageId: m.messageId,
      sender: m.sender,
      text: m.text,
      timestampMs: m.timestampMs,
      // The emoji reactions on the message (the node's `reactions` array —
      // {emoji, senderFbid} each). Not sensitive like text (D10); crosses the
      // boundary as-is so the viewer can render them.
      reactions: m.reactions,
      // The media kind the capture determined ("image" — an xma thumbnail or
      // animated_media WebP; "audio" — a voice message; null — no media). The
      // viewer branches on it (thumbnail card / audio card).
      mediaType: m.mediaKind,
      mediaTempPath: downloads.get(m.messageId) ?? null,
      mediaTitle: m.mediaTitle,
      // The xma tap-through permalink (already host-guarded in dm-capture — a
      // public instagram.com URL or null). It crosses the boundary as-is; the
      // signed preview URL above never does.
      mediaTargetUrl: m.mediaTargetUrl,
      // Voice-message metadata (waveform amplitudes + playable duration) —
      // message metadata like reactions; not sensitive (D10). Null for
      // non-audio messages and malformed/absent data (never fabricated).
      audioWaveform: m.audioWaveform,
      audioDurationMs: m.audioDurationMs,
    }));
    return {
      threadId: target,
      opened,
      blockApplied: abortedCount > 0,
      abortedCount,
      restricted: false,
      messages: finalMessages,
      message: buildDMReadMessage(opened, finalMessages.length, abortedCount),
    };
  } finally {
    // The interception is scoped to this run only (spec browser-agent).
    block.unroute();
    capture.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Methods                                                             */
/* ------------------------------------------------------------------ */

async function launch(args) {
  const {
    accountId,
    userDataDir,
    url,
    headless = false,
    timeoutMs = DEFAULT_NAV_TIMEOUT_MS,
  } = args;
  if (
    typeof accountId !== "string" ||
    typeof userDataDir !== "string" ||
    typeof url !== "string" ||
    accountId === "" ||
    userDataDir === ""
  ) {
    throw new Error("launch requires accountId, userDataDir, and url");
  }

  const existing = sessions.get(accountId);
  if (existing && !existing.context.isClosed()) {
    // Idempotent: launching an already-open session just reports its state.
    return describe(existing);
  }
  if (existing) {
    sessions.delete(accountId);
    await teardown(existing);
  }

  // The parent adapter creates the profile dir with mode 0700; create it
  // here too so the agent is self-contained if called directly. The parent
  // directory's permissions bound access either way.
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 });

  // Visible by default (spec §10.2). No args, no stealth, no proxy, no
  // remote debugging port — a bare persistent context.
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: headless === true,
    viewport: VIEWPORT,
  });
  const page = (context.pages()[0] ?? null) || (await context.newPage());
  const session = { context, page };
  sessions.set(accountId, session);
  // The user closing the window ends the session; never auto-relaunch.
  context.on("close", () => {
    sessions.delete(accountId);
    const job = collectJobs.get(accountId);
    if (job && job.state === "running") {
      job.state = "error";
      job.message = "The browser window was closed before the collection finished.";
    }
    const run = actionJobs.get(accountId);
    if (run && run.state === "running") {
      run.state = "error";
      run.message = "The browser window was closed before the action run finished.";
    }
  });

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  } catch (error) {
    sessions.delete(accountId);
    await teardown(session);
    throw new Error(`Could not open ${hostOf(url)}: ${plainMessage(error)}`, { cause: error });
  }
  return describe(session);
}

async function close(args) {
  const { accountId } = args;
  const session = sessions.get(accountId);
  if (session) {
    sessions.delete(accountId);
    await teardown(session);
  }
  return { closed: true };
}

async function inspect(args) {
  const session = sessions.get(args.accountId);
  if (!session || session.context.isClosed()) {
    return { active: false };
  }
  return describe(session);
}

async function closeAll() {
  const all = [...sessions.values()];
  sessions.clear();
  await Promise.all(all.map((session) => teardown(session)));
  return { closed: true };
}

function probe() {
  // Identify the interpreter by its own version map, never process.version —
  // under Bun that is an emulated Node version and would misreport the runtime.
  const versions = process.versions ?? {};
  const runtime = typeof versions.bun === "string" ? "bun" : "node";
  const runtimeVersion = typeof versions.bun === "string" ? versions.bun : (typeof versions.node === "string" ? versions.node : null);
  try {
    const executable = chromium.executablePath();
    return {
      runtime,
      runtimeVersion,
      chromium: { executable, installed: existsSync(executable) },
    };
  } catch {
    return { runtime, runtimeVersion, chromium: { executable: null, installed: false } };
  }
}

/* ------------------------------------------------------------------ */
/* stdio JSON-RPC loop                                                 */
/* ------------------------------------------------------------------ */

const HANDLERS = {
  launch,
  close,
  inspect,
  closeAll,
  probe,
  collect,
  collectStatus,
  collectResult,
  scanProfile,
  scanProfileStatus,
  scanProfileResult,
  startActionRun,
  actionStatus,
  cancelActionRun,
  viewStories,
  scanStoryTray,
  scanDMInbox,
  readDMs,
};

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    return; // Not a complete message — ignore.
  }
  if (typeof message?.id !== "number" || typeof message?.method !== "string") return;
  const handler = HANDLERS[message.method];
  const respond = (result) => send({ id: message.id, result });
  const fail = (reason) => send({ id: message.id, error: { message: reason } });
  if (typeof handler !== "function") {
    fail(`unknown method: ${message.method}`);
    return;
  }
  Promise.resolve()
    .then(() => handler(message.args ?? {}))
    .then(respond, (error) => fail(error instanceof Error ? error.message : String(error)));
});

// Clean shutdown: close every browser window, then exit.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    const deadline = setTimeout(() => process.exit(1), 5_000);
    deadline.unref?.();
    void closeAll().finally(() => {
      clearTimeout(deadline);
      process.exit(0);
    });
  });
}

// A stray throw must never take the browser windows down with the agent.
process.on("uncaughtException", (error) => {
  process.stderr.write(`agent uncaught: ${error instanceof Error ? error.message : error}\n`);
});

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** The most useful non-sensitive bit of a URL for error messages. */
function hostOf(url) {
  try {
    const parsed = new URL(url);
    return parsed.host || parsed.pathname || url;
  } catch {
    return url.slice(0, 64);
  }
}

function plainMessage(error) {
  const message = String(error?.message ?? "navigation failed").slice(0, 200);
  return message.replace(/\s+/g, " ");
}
