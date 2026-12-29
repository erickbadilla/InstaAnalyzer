# ADR 0028: Direct REST API pagination for tracked-target list scans — a fast path gated by `x-ig-app-id`

- **Status:** accepted (2026-12-27) — the investigation succeeded (the direct API is viable);
  the live-DOM/network facts were probe-verified the same day (feasibility §5.10, the agent
  file-header census).
- **Date:** 2026-12-27

## Context

Tracked-target scans ([ADR 0027](0027-account-tracking.md)) capture the follower/following lists
through the list modal: a trusted click on the header count → dialog read-back → human-paced
scroll → row accumulation. The modal paginates over the REST endpoint
`GET /api/v1/friendships/{userId}/{label}/`, and the scan already intercepts those responses (the
network truth). But the modal path is slow for SMALL lists: the server re-orders the list per open,
so a small list lazy-loads a ~75-row prefix and then stalls — the scan converges via **multi-open
accumulation** (re-open + union until an open adds nothing). An 83-follower list takes 45–60s
(4 opens); a 1500+ list would take minutes.

An initial attempt to paginate the endpoint **directly** (a `page.evaluate(fetch(...))` call,
bypassing the modal) failed with **400 `{"message":"useragent mismatch"}`**, while the modal's own
request to the same URL succeeded. The working hypothesis was that Instagram checks the request
type (XHR vs fetch) or additional headers. The `investigate-direct-api-pagination` change
investigated.

## Investigation (census 2026-12-27)

Three live probes (`job-tmp/probe-friendships-request.mjs`, `probe-friendships-headers.mjs`,
`probe-friendships-xhr.mjs`, gitignored; the viewer's OWN profile, visible session, read-only — the
only click is opening the followers modal via its count):

1. **The modal's request shape.** `GET /api/v1/friendships/{userId}/{label}/?count=12&search_surface=follow_list_page`
   (first page), then `?count=12&max_id=<cursor>&search_surface=follow_list_page`. Each response is
   `{users[~12], has_more, next_max_id}` (resource type `xhr`). The modal also fires
   `POST /api/v1/friendships/show_many/` per page (follow-state metadata — not needed for
   enumeration).
2. **The 400 is a missing header, not the request type.** A direct `fetch()` to the modal's exact
   URL returned 400 `useragent mismatch` until it carried **`x-ig-app-id: 936619743392459`**
   (Instagram's static web app ID). With that ONE header it returns **200**.
3. **What is NOT required.** The CSRF token (`x-csrftoken`), `x-requested-with`, `__a=1`, and the
   per-session claims (`x-ig-www-claim`, `x-asbd-id`, `x-web-session-id`) are all optional — a bare
   call with only `x-ig-app-id` + the automatic same-origin cookies succeeds.
4. **Request type is irrelevant.** fetch AND XHR both return 200 with the header. (An earlier
   "XHR fails" reading was a probe bug — the header was never attached.)
5. **Pagination works.** Page 1 → `next_max_id` → page 2 → 200 (12 users).

## Decision

**Adopt direct REST API pagination as a fast path for ALL tracked-target lists, with the modal path
as the fallback.**

- The direct call is `page.evaluate(fetch(...))` from the target's profile page — **still browser
  collect** (the user's own session, same-origin cookies). It does NOT cross the "browser collect
  is the sole data path" boundary ([ADR 0017](0017-browser-collection-sole-data-path.md)).
- The fast path paginates via `max_id` and **re-opens the enumeration** (reset the cursor,
  accumulate the union across opens) — no modal open, no scroll, but the same multi-open
  accumulation the modal relies on. A single cursor pass reads only the first slice
  (`has_more=false` ends the slice, not the list — live census 2026-12-27: 74/82 followers on one
  pass), so the re-open is what converges the list. API pagination is cheaper per open than the
  modal's scroll (no dialog open, no DOM), so the fast path stays the faster route.
- **The fast path EXCEEDS the modal's cap.** Live probe 2026-12-28: a 2312-following list captured
  **2305/2312 (99.7% complete)** via the fast path with `count=200`, while the modal's single pass
  captured only 1575 (68%). The ~1,569 "cap" is a **modal/DOM/single-pass limit**, not a server-side
  hard ceiling — the fast path's multi-open API accumulation goes past it. The fast path runs for
  ALL list sizes (the gate was removed in `extend-direct-api-fast-path-large-lists`).
- **`count=200` is the sweet spot.** The API supports `count` up to ~200–300 (live probe
  2026-12-28: count=200 works, count=300/500 fail with `direct_failed`). With `count=200`, the fast
  path is **4.3× faster** than the original `count=12` (210s vs 900s for a 2312-following list) and
  achieves 99.7% completeness. Larger counts (300, 500) are rejected by the API.
- **Fallback:** the fast path is a **pure optimization** — its result is used only when it captured
  the FULL list (below the cap: 98%+ of the header total) or CONVERGED (any list size:
  `no_convergence` — a re-open added nothing). Two ends fall back to the modal path, the reliable
  method: a **plain API rejection** (a non-200 that is not a restriction — the `direct_failed` end),
  and an **under-capture** below the cap (the API returned 200 but a SHORT set after its re-opens —
  `done` with `metTotal=false`, i.e., < 98% of the header total AND not converged). At/above the cap,
  a converged capture is accepted (the header total is unreachable for any method). A **challenge or
  restriction hard-stops** the run (`restricted`) — it never falls back past a restriction (the
  security invariant). A **missing `targetUserId`** never attempts the fast path at all (the gate
  requires it), so the modal path runs directly. No assumed success: the direct path's capture is
  validated against the header total, exactly as the modal path's is.

*Why a fast path and not a replacement:* the modal path is the proven, reliable method (it handles
the cap, the wall, the challenge hard-stop). The direct path is an optimization for the common case
(small/medium lists), not a replacement for the machinery that handles the edge cases.

## Alternatives considered

1. **Optimize the modal path instead** (reduce the multi-open accumulation). Rejected: the
   multi-open accumulation is inherent to the server's per-open re-ordering — the modal cannot
   paginate faster than the server re-feeds slices. The direct path keeps the same accumulation but
   makes each open cheaper (a `fetch` instead of a dialog open + scroll).
2. **Use XHR instead of fetch.** Rejected: the request type is irrelevant (both return 200 with the
   header); fetch is simpler in `page.evaluate`.
3. **Capture the per-session headers (`x-ig-www-claim`, etc.) and replay them.** Rejected: they are
   not required — `x-ig-app-id` alone suffices. Capturing/replaying session secrets would add
   surface for no gain.

## Consequences

- **Faster scans for ALL list sizes.** With `count=200`, the fast path is **4.3× faster** than the
  original `count=12` (210s vs 900s for a 2312-following list). Small/medium lists are captured via
  direct API pagination with re-open accumulation — each open is a cheap `fetch` (no dialog open, no
  DOM scroll), so the fast path converges faster than the modal's multi-open accumulation.
- **Higher completeness for cap-bound lists.** The fast path captures **99.7%** of a 2312-following
  list (2305/2312), while the modal's single pass captures only 68% (1575/2312). The ~1,569 "cap"
  is a modal/DOM/single-pass limit, not a server-side hard ceiling — the fast path's multi-open API
  accumulation goes past it.
- **No new security surface.** The direct call is browser collect (the user's own session); the
  challenge hard-stop and the read-back validation are unchanged. The `x-ig-app-id` value is a
  static, public app ID — not a secret. The `count=200` parameter is within the API's supported
  range (live probe 2026-12-28: count=300/500 fail, count=200 works).
- **The cap is a modal limit, not a server ceiling.** Large lists are no longer gated to the modal
  path — the fast path runs for ALL list sizes and exceeds the modal's cap via multi-open
  accumulation.
- **Supersession:** none. This ADR adds a fast path over the existing scan machinery
  ([ADR 0027](0027-account-tracking.md)); it supersedes no existing decision. The browser-boundary
  chain (0008 → 0013 → … → 0023) and the data-path chain (0017) are untouched.

## Amendment 2026-12-28: Accept converged runs for all list sizes + lower threshold to 98%

**Change:** `accept-converged-fast-path-all-list-sizes`

**What changed:**

1. **Accept `no_convergence` for ALL list sizes** (not just cap-bound). A converged run (re-opens
   add nothing) means the server has surfaced every member it will — that's as complete as the API
   allows, regardless of list size. Previously, only cap-bound lists (≥ 1500) accepted converged
   runs; below the cap, the fast path required `metTotal=true` (99%+).

2. **Lower the "scanned" threshold from 99% to 98%** for non-converged runs. A 96-member list now
   accepts 95/96 (98.96%) as complete, instead of requiring 96/96 (100%). The 99% threshold was too
   strict for small lists (96 × 0.99 = 95.04, which rounds up to 96).

**Why:** Live probe 2026-12-28: a 96-following list captured 95/96 (98.96%) via the fast path with
`break=no_convergence`, but fell back to the modal because `metTotal=false` (95 < 95.04). The modal
then captured 95/96 as well — the fast path had already reached the same result, but the strict
threshold forced a slower modal scan. A converged run is not an under-capture — it's the server's
limit.

**Impact:** Faster scans for small/medium lists — the fast path is used more often, avoiding
unnecessary modal scans when the API has converged or captured 98%+. No change to security
invariants (challenge hard-stop, read-back validation).

## Amendment 2026-12-29: Extend the fast path to own-account collect

**Change:** `collect-direct-rest-fast-path`

**What changed:**

1. **The fast path is extended to OWN-ACCOUNT collect.** The direct REST fast path previously ran
   only for tracked-target scans ([ADR 0027](0027-account-tracking.md)); own-account collect read the
   viewer's followers/following through the list modal. The collect job now captures the viewer's IG
   user ID from the profile's user-data GraphQL privacy signal (the same `captureProfilePrivacy`
   listener tracking installs, before the own-profile navigation) and paginates
   `/api/v1/friendships/{userId}/{label}/` directly. The direct path is now the PRIMARY read for the
   viewer's own lists; the modal path is the fallback.

2. **Avatar carry (`carryAvatars`).** `collectListDirect` gains a `carryAvatars` option. When set
   (collect), `FETCH_FRIENDSHIPS_PAGE` also returns each user's `profile_pic_url` and the fast path
   passes it through as `avatarUrl` for the avatar-cache download at capture time — the signed URL is
   replaced by the local cache key before it crosses the JSON-RPC boundary (never persisted, never
   logged). When unset (tracking), the URL is dropped exactly as before — a signed `profile_pic_url`
   must never ride a tracking row (security review §13). Tracking's behavior is unchanged.

3. **Self-exclusion.** The API list carries the viewer too. Collect drops `job.self` from the
   fast-path result and updates `capturedCount`, so the stored rows match the modal path's (which
   excludes the viewer internally) and the finish-line check stays honest — the capture is validated
   against the header total, exactly as the modal path's is. Tracking passes `self: null` (a
   third-party list is captured as shown) — unchanged.

4. **Acceptance mirrors tracking (amendment 2026-12-28).** A fast-path capture is accepted when it
   reaches the 98% `metTotal` threshold OR the run converges (`no_convergence`); any other `done` end
   falls back to the modal. `direct_failed` → modal fallback; `restricted` → hard stop (never fall
   back past a restriction). A missing viewer user ID (privacy-signal timeout) skips the fast path and
   runs the modal — the same rails as tracking.

**Why:** Own-account collect is the most common collection path, and the modal's multi-open
accumulation is slow for the same reason it is for tracked targets (the server re-orders the list per
open). The direct path is cheaper per open (a `fetch`, no dialog open, no DOM scroll) and exceeds the
modal's ~1575-row cap, so large own lists become collectible for the first time. Reusing the proven
tracking machinery (rather than a separate collect-only function) avoids divergence.

**Impact:** Faster own-account collect for all list sizes; large lists become collectible. No change
to security invariants (challenge hard-stop, read-back validation, browser-collect-sole-data-path).
The viewer user ID rides the same GraphQL signal tracking uses — no new secret, no new request type.
The blocked-accounts channel is out of scope (no REST endpoint exists; the DOM read stays).
