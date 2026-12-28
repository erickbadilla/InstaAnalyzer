# Proposal

## Why

Tracked-target scans using the modal path take 45-60 seconds for small lists (83 followers, 97 following) and would take **minutes** for users with 1500+ followers due to the multi-open accumulation mechanism (the server re-orders the list per open, requiring multiple passes to converge). A direct REST API pagination approach would reduce this to ~5-10 seconds for small lists and ~40 seconds for large lists (one sequential pass, no re-opens).

An initial attempt to implement direct API pagination was made but failed with 400 errors. The modal successfully calls the endpoint with XHR while the direct fetch call is rejected. This change documents the investigation and provides a starting point for future work to make the direct API approach viable.

## What Changes

- **Document the investigation findings**: What was attempted, what worked, what didn't work, and what needs to be investigated
- **Capture the target's IG user ID** (already implemented in commit 5f1cd3a): The GraphQL response that provides the privacy flag also carries `user.pk` (the IG user ID), which is needed for direct API calls
- **Investigate the 400 error**: Determine what headers, parameters, or request type Instagram requires for the direct API call to succeed
- **Potential future implementation**: If the investigation succeeds, implement direct API pagination as a fast path with modal fallback

**Note**: This is an investigation task, not a behavior change. No spec-level requirements are modified. The modal path remains the reliable method until the direct API approach is proven viable.

## Capabilities

### New Capabilities

None. This is an investigation task that documents findings and provides a starting point for future work.

### Modified Capabilities

None. No spec-level behavior changes. The modal path remains the primary method for scanning tracked targets.

**Note**: This change sets `skip_specs: true` because it documents an investigation, not a behavior change. Specs describe behavior, so if behavior does not change, no spec should change either.

## Impact

- **Code**: The target's IG user ID is now captured and available in the scan job object (commit 5f1cd3a). The direct API function was removed (it didn't work), but the infrastructure is in place for future investigation.
- **Performance**: No immediate impact. The modal path remains the primary method. If the direct API approach succeeds in the future, scans would be dramatically faster for large lists.
- **Security**: No impact. The direct API approach would use the browser's session/cookies via `page.evaluate(fetch(...))`, which is still browser collect (the user's own session), not an external API call.
- **Dependencies**: No new dependencies. The investigation would use existing Playwright and browser APIs.

## Outcome (amended 2026-12-27)

The investigation **succeeded**: the 400 `useragent mismatch` was a missing header, not the request
type — a direct `fetch()` carrying `x-ig-app-id: 936619743392459` (Instagram's static web app ID)
returns 200. The direct API fast path was implemented (tasks 3.1–3.4, `collectListDirect`), so this
change went beyond its original investigation-only scope: the `account-tracking` spec **was**
updated (task 3.5) with the "Direct API fast path" requirement, and ADR 0028
(`docs/adr/0028-direct-api-pagination-fast-path.md`) records the decision. `skip_specs: true`
remains because the spec was updated directly (no delta file); the canonical spec reflects the fast
path. Extending the fast path to cap-bound large lists is tracked in
`extend-direct-api-fast-path-large-lists`.
