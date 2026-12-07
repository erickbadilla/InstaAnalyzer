# unfollow

## Purpose

Individual and batch unfollow, and remove-follower, are core product features: the user
selects targets from relationship views, the app prepares an operation, and a supervised
visible run applies it (ADR 0013).

## Requirements

### Requirement: Individual unfollow

The user SHALL be able to select one account from their Following list; the application
prepares an `UNFOLLOW_ACCOUNT` operation providing target account information, relationship
state from the latest snapshot, confirmation, operation tracking, and clear completion /
verification status.

#### Scenario: Single unfollow

- **WHEN** the user selects one account and confirms
- **THEN** an `UNFOLLOW_ACCOUNT` operation is prepared and tracked to a verified status

### Requirement: Batch unfollow workflow

The user SHALL be able to select multiple accounts with checkboxes and prepare a batch: open
"Not Following Back", review, select individually or all matching the filter, prepare, review
the full list, confirm, save the operation and targets to SQLite, then be guided through
applying the actions with completion/error tracking. The app SHALL NOT implement unauthorized
automated bulk unfollowing through hidden Playwright interactions or private endpoints.

#### Scenario: Batch prepare

- **WHEN** the user confirms a batch selection
- **THEN** the operation and its individual targets are saved and the supervised run is
  prepared — not silently executed

### Requirement: Batch selection rules

Selection SHALL support select one, select multiple, select all visible, select all matching
filter, deselect all, exclude specific accounts, preview, and save as a reusable list.
Selections SHALL persist when navigating between lists, the exact selection count SHALL be
displayed, and the app SHALL avoid selecting accounts from another logged-in Instagram
account.

#### Scenario: Persisted selection

- **WHEN** the user navigates between lists with an active selection
- **THEN** the selection persists and the exact count is shown

### Requirement: Remove follower is distinct

`REMOVE_FOLLOWER` SHALL be a separate action from `UNFOLLOW_ACCOUNT`; the application SHALL
NOT confuse the two. Both support individual preparation and batch selection on the same
operation-management infrastructure.

#### Scenario: Distinct operations

- **WHEN** a user removes a follower
- **THEN** a `REMOVE_FOLLOWER` operation is prepared, never an `UNFOLLOW_ACCOUNT`

### Requirement: Supervised execution

Unfollow and remove-follower SHALL execute only as supervised visible-browser runs (ADR 0013):
consented, stoppable, human-paced (1–3 s randomized per item), read back, challenge-stopped,
and never auto-retried.

#### Scenario: Supervised run

- **WHEN** a prepared unfollow operation is executed
- **THEN** it runs in the visible window per item with read-back and stops on any challenge