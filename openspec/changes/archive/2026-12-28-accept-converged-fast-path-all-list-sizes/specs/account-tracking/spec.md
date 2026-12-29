# Spec Delta

## MODIFIED Requirements

### Requirement: Direct API fast path for tracked-target list scans

When a scan has the target's user id, the scan SHALL read that list through a direct REST API
fast path — paginating the friendships endpoint from the visible browser session, read-only and
human-paced, re-opening to accumulate the union — instead of the list modal. A converged run
(re-opens add no new members) SHALL be accepted for ALL list sizes, regardless of whether it met
the header total. Below the cap, a non-converged run SHALL be validated against the header total.
A restriction hard-stops the run — never falling back past it.

#### Scenario: Small list captured via the fast path

- **WHEN** a scan has the target's user id and a list's header total is below the cap
- **THEN** the list is read through the direct API fast path (re-open accumulation, no modal
  open) and validated against the header total

#### Scenario: A converged run is accepted for any list size

- **WHEN** the fast path's re-opens add no new members (the server has surfaced every member it
  will), regardless of the list's header total
- **THEN** the capture is accepted without opening the modal — the server's limit has been reached

#### Scenario: A cap-bound large list is captured via the fast path

- **WHEN** a scan has the target's user id and a list's header total is at or above the cap, and
  the fast path's re-opens add no new members (the cap)
- **THEN** the capture is accepted and stored as a partial list without opening the modal — the
  modal would hit the same cap

#### Scenario: Direct API rejection falls back to the modal

- **WHEN** the direct API rejects the call with a plain non-200 (not a challenge)
- **THEN** the scan falls back to the modal path and captures the list the usual way

#### Scenario: An under-capturing non-converged fast path falls back to the modal

- **WHEN** the direct API returns 200 but a set short of the header total BELOW the cap, AND the
  run did NOT converge (it ended via max_reopens or max_list_ms, not no_convergence)
- **THEN** the scan falls back to the modal path and captures the full list — the short capture
  is never stored

#### Scenario: A challenge never falls back

- **WHEN** the direct API path encounters a challenge or restriction
- **THEN** the run hard-stops (the modal path is NOT attempted) — the user resolves it in the
  visible window and re-scans explicitly