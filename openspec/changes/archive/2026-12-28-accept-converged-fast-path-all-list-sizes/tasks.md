# Tasks

## 1. Code Implementation

- [x] 1.1 Update the fast path acceptance logic to accept `no_convergence` for all list sizes (already implemented in `playwright-agent.mjs` line 7318-7322)
- [x] 1.2 Lower the "scanned" threshold from 99% to 98% (already implemented in `playwright-agent.mjs` line 2596)
- [ ] 1.3 Verify the code changes handle all edge cases (converged runs, non-converged runs, cap-bound vs below-cap, 98% threshold)

## 2. Documentation

- [ ] 2.1 Update ADR 0028 to reflect the new acceptance criteria (converged runs accepted for all list sizes)
- [ ] 2.2 Update the agent file-header census if needed (document the live probe finding: 95/96 converged run)

## 3. Testing

- [ ] 3.1 Run the browser-tracking tests to verify the change doesn't break existing behavior
- [ ] 3.2 Run a live scan to verify the fast path is now USED for converged runs (not falling back to the modal)

## 4. Spec Sync and Archive

- [ ] 4.1 Sync the delta spec to the main spec (account-tracking)
- [ ] 4.2 Validate the updated spec
- [ ] 4.3 Archive the change
- [ ] 4.4 Commit all changes to main