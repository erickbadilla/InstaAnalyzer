# Tasks

## 1. Investigate the 400 Error

- [x] 1.1 Use browser dev tools to capture the exact request the modal sends to `/api/v1/friendships/{userId}/{label}/` (headers, parameters, request type) — verify by comparing the modal's request with the direct API call's request
- [x] 1.2 Check if Instagram requires a CSRF token or other authentication header — verify by inspecting the modal's request headers
- [x] 1.3 Check if Instagram requires additional parameters (e.g., `__a=1`, `__req=1`) — verify by inspecting the modal's request URL
- [x] 1.4 Test if using XHR instead of fetch makes a difference — verify by implementing a test XHR call and comparing the response with the fetch call

## 2. Document the Findings

- [x] 2.1 Update `docs/feasibility/instagram-capabilities.md` with the investigation findings (what headers, parameters, request type the modal uses) — verify by reading the updated document
- [x] 2.2 Update the `playwright-agent.mjs` file header with the investigation findings (what was learned about the direct API call) — verify by reading the updated file header
- [x] 2.3 Create an ADR documenting the investigation findings and the decision (whether to proceed with the direct API approach or optimize the modal path instead) — verify by reading the ADR

## 3. If the Investigation Succeeds: Implement Direct API Pagination

- [x] 3.1 Implement the direct API call with the correct headers, parameters, and request type — verify by testing the call and confirming it returns 200 OK
- [x] 3.2 Implement pagination logic (use `max_id` cursor to paginate through the list) — verify by testing the pagination and confirming it captures all users
- [x] 3.3 Add error handling and fallback to the modal path — verify by testing the fallback and confirming it works when the direct API call fails
- [x] 3.4 Add tests for the direct API pagination — verify by running the tests and confirming they pass
- [x] 3.5 Update the `account-tracking` spec to document the direct API pagination as a fast path — verify by reading the updated spec

## Resume notes

**What was just attempted:** An initial attempt to implement direct REST API pagination was made in commit 5f1cd3a but failed with 400 errors. The infrastructure is in place (the target's IG user ID is captured from the GraphQL response), but the direct API call is rejected by Instagram.

**What the next session should do FIRST:** Start with task 1.1 — use browser dev tools to capture the exact request the modal sends to `/api/v1/friendships/{userId}/{label}/`. This will reveal what headers, parameters, and request type Instagram requires for the direct API call to succeed.

**Cold-session recovery:** Read `proposal.md` and `design.md` for context. The investigation findings are documented in the design document's "Open Questions" section. The target's IG user ID is captured in `playwright-agent.mjs` (see `captureProfilePrivacy` function).
