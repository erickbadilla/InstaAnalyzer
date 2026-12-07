# analytics

## Purpose

Relationship analytics derive five views from the latest collected snapshots using efficient
set operations, presented in searchable, selectable, virtualized lists that prepare bulk
actions.

## Requirements

### Requirement: Relationship views

The application SHALL provide five views: **Followers** (accounts following the user),
**Following** (accounts the user follows), **Not Following Back** (the user follows, they do
not follow back), **Fans** (they follow the user, the user does not follow back), and
**Mutual Followers** (both follow each other).

#### Scenario: View definitions

- **WHEN** a relationship view is opened
- **THEN** it shows exactly the accounts matching its definition from the latest snapshot

### Requirement: Set-based calculations

Relationship sets SHALL be computed with efficient set operations:
`notFollowingBack = following − followers`, `fans = followers − following`,
`mutualFollowers = following ∩ followers`. `close_friend` entries are a third, orthogonal
list and are excluded from relationship analysis.

#### Scenario: Derivation

- **WHEN** views are derived from a snapshot
- **THEN** the sets are computed by set difference/intersection, not per-user scanning

### Requirement: Stable identity

Account identity SHALL prefer stable platform identifiers when available and SHALL NOT assume
usernames are immutable (a rename is not a new account).

#### Scenario: Rename

- **WHEN** a known account changes username
- **THEN** identity is preserved by platform id, not duplicated by username

### Requirement: List interaction

Each relationship view SHALL support search, sorting, filtering, checkbox selection, select
all visible, select all matching filters, individual profile navigation, relationship badges,
and bulk-action preparation, with virtualized lists for large datasets. The app SHALL NOT
automatically select users outside the active filter unless the user explicitly requests it.

#### Scenario: Select all matching

- **WHEN** the user selects "all matching filter"
- **THEN** only accounts matching the active filter are selected, and the exact count is shown

### Requirement: Deep-linkable overview tiles

The Dashboard home's five Overview stat tiles (Followers / Following / Mutual / Not following
back / Fans) SHALL be clickable and deep-link to the corresponding relationship view
(`#/relationships/<view>`); the Relationships screen SHALL adopt the view named by the URL on
navigation (2026-12-07 amendment).

#### Scenario: Tile navigation

- **WHEN** the user clicks an Overview tile
- **THEN** the matching relationship view opens, and back/forward switches the active tab