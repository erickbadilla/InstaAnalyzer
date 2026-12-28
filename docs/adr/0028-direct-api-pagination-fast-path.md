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

**Adopt direct REST API pagination as a fast path for SMALL/MEDIUM tracked-target lists
(< ~1500 followers/following), with the modal path as the fallback.**

- The direct call is `page.evaluate(fetch(...))` from the target's profile page — **still browser
  collect** (the user's own session, same-origin cookies). It does NOT cross the "browser collect
  is the sole data path" boundary ([ADR 0017](0017-browser-collection-sole-data-path.md)).
- The fast path paginates via `max_id` and **re-opens the enumeration** (reset the cursor,
  accumulate the union across opens) — no modal open, no scroll, but the same multi-open
  accumulation the modal relies on below the cap. A single cursor pass reads only the first
  ~75-row slice (`has_more=false` ends the slice, not the list — live census 2026-12-27: 74/82
  followers on one pass), so the re-open is what converges the list. API pagination is cheaper
  per open than the modal's scroll (no dialog open, no DOM), so the fast path stays the faster
  route.
- **The server-side unique-enumeration cap (~1,569) still applies** — the direct call is the same
  endpoint, so a very large list hits the same wall (census 2026-12-24). The fast path is gated to
  lists below the cap; large lists keep the modal path (whose REST capture already yields the same
  unique users).
- **Fallback:** the fast path is a **pure optimization** — its result is used only when it captured
  the FULL list. Two ends fall back to the modal path, the reliable method: a **plain API rejection**
  (a non-200 that is not a restriction — the `direct_failed` end), and an **under-capture** (the API
  returned 200 but a SHORT set after its re-opens — `done` with `metTotal=false`). The fast path
  re-opens to accumulate the union, but a short capture must never be stored when the modal (which
  also retries/accumulates) can read the full list. (Live census 2026-12-27: a single cursor pass
  reads only the first slice — the re-open accumulation is what converges small lists; the
  under-capture fallback is what keeps those scans complete.) A **challenge or restriction
  hard-stops** the run (`restricted`) — it never falls back past a restriction (the security
  invariant). A **missing `targetUserId`** never attempts the fast path at all (the gate requires
  it), so the modal path runs directly. No assumed success: the direct path's capture is validated
  against the header total, exactly as the modal path's is.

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

- **Faster small-list scans.** A small/medium list is captured via direct API pagination with
  re-open accumulation — each open is a cheap `fetch` (no dialog open, no DOM scroll), so the
  fast path converges faster than the modal's multi-open accumulation (45–60s+).
- **No new security surface.** The direct call is browser collect (the user's own session); the
  challenge hard-stop and the read-back validation are unchanged. The `x-ig-app-id` value is a
  static, public app ID — not a secret.
- **The cap is unchanged.** Large lists still hit the ~1,569 unique-enumeration cap; the fast path
  is gated below it.
- **Supersession:** none. This ADR adds a fast path over the existing scan machinery
  ([ADR 0027](0027-account-tracking.md)); it supersedes no existing decision. The browser-boundary
  chain (0008 → 0013 → … → 0023) and the data-path chain (0017) are untouched.
