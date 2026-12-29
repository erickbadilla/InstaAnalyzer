# Proposal

## Why

Own-account collect reads followers/followings by opening the list modal and scrolling it —
slow (~900s for a 2312-following list) and bound by a server-side unique-enumeration cap of
~1575 rows, so large lists cannot be collected at all (the run errors "list appears
incomplete" and stores nothing). The tracking module already solved this with a direct REST
fast path (ADR 0028): the same `/api/v1/friendships/{userId}/{label}/` endpoint the modal
paginates over, called directly via `page.evaluate(fetch)` with the `x-ig-app-id` header —
4.3× faster (210s) and past the modal's cap (2305/2312 = 99.7% on a live 2312-following
list). This change extends that proven fast path to own-account collect.

## What Changes

- The own-account collect job captures the viewer's own IG user ID, reusing the existing
  `captureProfilePrivacy` GraphQL signal on the profile navigation (timeout → modal fallback).
- Collect's `workList` runs the direct REST fast path (`collectListDirect`) for every list
  size when the user ID and header total are available — no modal open, no scroll.
- Acceptance (mirrors tracking): a capture is accepted as a snapshot when it reaches the 98%
  `metTotal` threshold OR the run converges (`no_convergence` — the server surfaced every
  member it will). Any other end falls back to the modal. `direct_failed` → modal fallback;
  `restricted` → hard stop (never fall back past a restriction).
- The fast path carries `profile_pic_url` from the API response (in-page only) so the existing
  avatar-cache flow downloads avatars at capture time — the signed URL is never persisted
  (same posture as the modal path).
- Self-exclusion: the fast path returns the viewer too; collect drops `job.self` and compares
  against `expectedTotal - 1`.
- The blocked-accounts channel is unchanged — a 2026-12-29 live probe confirmed no REST
  endpoint exists for it (the list renders client-side from the page document; the DOM read is
  already a single pass with no scroll loop).

This change is **read-only** (collecting followers/followings). It touches no account-changing
behavior, so the supervised-execution + read-back invariants (ADR 0013) do not apply. The
security invariants still hold: browser collect remains the sole data path (the fast path is
`page.evaluate(fetch)` in the user's own visible session), a challenge hard-stops the run, and
signed avatar URLs are never persisted.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `data-collection`: the **Complete-capture validation** requirement gains the fast-path
  acceptance rule — a converged or 98%-complete capture is accepted as a snapshot (large lists
  become collectible for the first time instead of erroring). The **Profile pictures captured
  at collect time** requirement broadens the avatar source to include the list API response
  (`profile_pic_url`), not only DOM rows.

## Impact

- `packages/infrastructure/src/browser/playwright-agent.mjs`: the collect job captures the
  viewer's user ID; `workList` wires in `collectListDirect`; `FETCH_FRIENDSHIPS_PAGE` carries
  `profile_pic_url` for the collect path.
- `openspec/specs/data-collection/spec.md`: delta (complete-capture validation + avatar source).
- ADR 0028 amendment (fast path extended from tracked targets to own-account collect) or a new
  ADR — decided at design time.
- `docs/feasibility/instagram-capabilities.md` §5.10: note the extension to own-account collect.
- Tests: the collect fixture gains a `/api/v1/friendships/...` route; fast-path-used,
  fallback-on-failure, self-exclusion, avatar-carry, and restricted-hard-stop cases.