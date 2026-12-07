# follower-movement

## Purpose

Follower movement surfaces how the account's relationships changed between the two most
recent snapshots — derived on demand, never stored (ADR 0016) — and bridges the insight to
supervised cleanup operations.

## Requirements

### Requirement: Derived per-kind diff

The movement view SHALL be computed on demand from the account's two most recent snapshots
(ordered by `captured_at`), per kind — followers and following separately, not over a merged
set. It SHALL report `followersGained`, `followersLost`, `followingGained`, `followingLost`.
`close_friend` entries are excluded; fewer than two snapshots yields an empty view.

#### Scenario: Lost follower still followed

- **WHEN** someone unfollows the account but the account still follows them
- **THEN** they appear as a lost follower (the merged compare would hide this)

#### Scenario: Identity by profile id

- **WHEN** a known account changes username
- **THEN** identity is keyed by profile id, so a rename is not movement

#### Scenario: One snapshot

- **WHEN** the account has only one snapshot
- **THEN** the movement view is empty ("no previous snapshot yet")

### Requirement: Dashboard movement card

The Dashboard SHALL show a movement card with a headline (net follower/following change), a
staleness label (stale past the dashboard threshold, telling the user to re-collect), the two
snapshots it diffs (source + captured date), breakdowns (new/lost followers; new
follows/unfollows), and links to the full movement list and the worklist bridge. All card
text SHALL be localized (English and Spanish).

#### Scenario: Stale card

- **WHEN** the newer snapshot is past the staleness threshold
- **THEN** the card is marked stale and prompts a re-collect

### Requirement: Follower count trend

The Dashboard SHALL show a time-series chart of follower count (and secondarily following)
across snapshots, plotted by `captured_at`, as a lightweight inline SVG (no charting
dependency — ADR 0001), rendering in light and dark mode. Each point carries its source and
captured date; one snapshot yields one point, none yields an empty chart. No new table.

#### Scenario: Trend render

- **WHEN** the dashboard renders the trend
- **THEN** points come from `relationship_snapshots` as an inline SVG with hover/tap detail

### Requirement: Worklist bridge (preparation only)

The movement card SHALL offer one-click **preparation** (never execution) of cleanup
operations, filtered to the actionable subset: **lost followers → `UNFOLLOW_ACCOUNT`**
(restricted to those the account still follows) and **gained followers → `REMOVE_FOLLOWER`**
(restricted to those not followed back). It creates a draft the user reviews and confirms;
execution is the existing supervised visible run (ADR 0013). A bridge whose set is empty SHALL
be hidden or disabled with a reason.

#### Scenario: Bridge prepares unfollow

- **WHEN** the user clicks "Unfollow the N who stopped following you"
- **THEN** an `UNFOLLOW_ACCOUNT` draft is prepared (not executed) for the still-followed lost
  followers

### Requirement: Movement naming

The feature SHALL be named **movement** (renamed from "churn" — ADR 0016 amendment
2026-12-01), the plain bidirectional name reporting gains and losses in both directions.

#### Scenario: Terminology

- **WHEN** the feature is referenced
- **THEN** it is called "movement", never "churn"