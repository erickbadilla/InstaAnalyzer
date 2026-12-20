# Spec Delta

## MODIFIED Requirements

### Requirement: Apply bounds, pacing, and stop rules

The apply run SHALL pace at 150–500 ms randomized per change, be bounded per run at 500 state
changes and 5,000 members (a bound-stopped run reports `done` with a resume hint), and follow
the supervised stop rules: a challenge hard-stops, a login redirect stops, a closed window
errors, and "Stop run" cancels after the current change. One visible run per account with
explicit per-run consent; consent wording is generated from the capability descriptor.

#### Scenario: No browser session

- **WHEN** no browser session is available
- **THEN** the capability degrades to `user_guided` (shows the list, target page, and a manual
  guide; no action is taken)

#### Scenario: Changes are paced at a randomized delay

- **WHEN** the apply run flips a Close Friends row
- **THEN** the next change waits a randomized 150–500 ms delay (never a fixed interval), and
  the flip's state is read back before the next change is made