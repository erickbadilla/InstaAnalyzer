# Design

## Context

See proposal.md - Why. The modal path for tracked-target scans uses multi-open accumulation (the server re-orders the list per open, requiring multiple passes to converge). This works reliably but is slow for large lists (1500+ followers would take minutes).

An initial attempt to implement direct REST API pagination was made in commit 5f1cd3a but failed with 400 errors. The infrastructure is in place (the target's IG user ID is captured from the GraphQL response), but the direct API call is rejected by Instagram.

**Current state:**
- The target's IG user ID (`user.pk`) is captured from the GraphQL response that provides the privacy flag
- The modal path remains the reliable method for scanning tracked targets
- The direct API function was removed (it didn't work), but the user ID capture remains

## Goals / Non-Goals

**Goals:**
- Document the investigation findings (what was attempted, what worked, what didn't work)
- Provide a starting point for future investigation into the 400 error
- Identify what needs to be investigated (headers, parameters, request type)

**Non-Goals:**
- Implement the direct API approach (this is an investigation task, not an implementation task)
- Modify any spec-level behavior (the modal path remains the primary method)
- Change the scan performance (no immediate impact)

## Decisions

### Decision 1: Document the investigation rather than implement a workaround

**Rationale:** The direct API call returns 400 errors, and the root cause is unknown. Implementing a workaround (e.g., using XHR instead of fetch, or adding more headers) would be speculative without understanding why Instagram is rejecting the request. Documenting the investigation provides a clear starting point for future work.

**Alternatives considered:**
- **Try XHR instead of fetch**: The modal uses XHR while the direct call uses fetch. Instagram might be checking the request type. However, this is speculative without evidence.
- **Add more headers**: The modal might be sending additional headers (CSRF token, etc.). However, adding headers without understanding what's required is a guessing game.
- **Use the modal's approach**: The modal successfully calls the endpoint. However, the modal's approach involves scrolling and DOM interaction, which is what we're trying to avoid.

### Decision 2: Keep the user ID capture in place

**Rationale:** The target's IG user ID is needed for direct API calls. Capturing it from the GraphQL response is cheap (it's already being fetched for the privacy flag) and provides a foundation for future investigation.

**Alternatives considered:**
- **Remove the user ID capture**: This would simplify the code, but it would also remove the foundation for future investigation. The capture is cheap and doesn't hurt.

### Decision 3: Set `skip_specs: true`

**Rationale:** This is an investigation task, not a behavior change. Specs describe behavior, so if behavior does not change, no spec should change either. The modal path remains the primary method, and no spec-level requirements are modified.

**Alternatives considered:**
- **Create a spec for the investigation**: This would be inappropriate. Specs describe behavior, not investigation findings. The investigation findings belong in the proposal and design documents.

## Risks / Trade-offs

**Risk:** The investigation might not succeed, and the direct API approach might not be viable.
→ **Mitigation:** The modal path remains the reliable method. The investigation is documented, so future work can build on it. The user ID capture is in place, so if the investigation succeeds, the implementation can proceed quickly.

**Risk:** The investigation might reveal that Instagram has changed its API or added new security measures.
→ **Mitigation:** The investigation is documented, so future work can adapt to the changes. The modal path remains the reliable method, so the app continues to work.

**Trade-off:** The investigation is speculative without understanding why Instagram is rejecting the request.
→ **Mitigation:** The investigation is documented, so future work can build on it. The modal path remains the reliable method, so the app continues to work.

## Open Questions

1. **What headers or parameters does the modal send that the direct API call doesn't?**
   - The modal uses XHR while the direct call uses fetch. Instagram might be checking the request type.
   - The modal might be sending a CSRF token or other authentication header.
   - The modal might be sending additional parameters (e.g., `__a=1`, `__req=1`).

2. **Does Instagram require a specific request type (XHR vs fetch)?**
   - The modal uses XHR while the direct call uses fetch. Instagram might be checking the request type.
   - If so, we would need to use XHR instead of fetch for the direct API call.

3. **Does Instagram require a CSRF token or other authentication header?**
   - The modal might be sending a CSRF token or other authentication header.
   - If so, we would need to capture and send the token for the direct API call.

4. **Does Instagram require additional parameters (e.g., `__a=1`, `__req=1`)?**
   - The modal might be sending additional parameters that the direct API call doesn't.
   - If so, we would need to add the parameters for the direct API call.

5. **Is the direct API approach viable at all, or is Instagram blocking it intentionally?**
   - Instagram might be blocking direct API calls to prevent automation.
   - If so, the direct API approach is not viable, and we would need to optimize the modal path instead.

## Outcome (amended 2026-12-27)

All five open questions were resolved by the live probes (census 2026-12-27, ADR 0028): the 400 was
a missing `x-ig-app-id: 936619743392459` header — not the request type (fetch and XHR both return
200 with it), not CSRF, not extra params. The direct API is viable, and the fast path was
implemented, which expanded this change beyond its investigation-only scope (the `account-tracking`
spec was updated, task 3.5). See the proposal's Outcome section.
