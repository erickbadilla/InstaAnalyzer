# growth-analytics Specification

## Purpose

Growth analytics turns the account's longitudinal snapshot history into insight — growth rate,
churn, net growth, and a forecast — derived on demand so the assistant can reason over the
account's trajectory instead of only two-point diffs.

## Requirements

### Requirement: Growth metrics computation
The system SHALL compute growth metrics from the account's snapshot series — follower growth rate,
churn (unfollow rate), and net growth — derived on demand and never stored. Metrics SHALL be
computed across all available snapshots, not only the two most recent.

#### Scenario: Growth metrics across the series
- **WHEN** the account has multiple snapshots and growth metrics are requested
- **THEN** the system reports the follower growth rate, churn, and net growth across the snapshot
  series, each labeled with the snapshots it spans

#### Scenario: Metrics are derived on demand
- **WHEN** growth metrics are computed
- **THEN** they are derived from the stored snapshots and not persisted as a separate record

### Requirement: Growth forecast
The system SHALL provide a growth forecast — a projected follower count at a future date, or the
date a target count is reached — derived from the growth rate. The forecast SHALL be labeled as a
projection (not a guarantee) and SHALL state the snapshots it is based on.

#### Scenario: Forecast projects a target
- **WHEN** a target follower count is given and there is enough history for a rate
- **THEN** the system projects the date the target is reached, labeled as a projection

#### Scenario: Forecast states its basis
- **WHEN** a forecast is computed
- **THEN** it states the snapshots it is based on and is labeled as a projection, not a guarantee

### Requirement: Honest handling of insufficient history
When there are fewer than the minimum snapshots required for a meaningful growth rate, the system
SHALL report that there is not enough history and SHALL NOT fabricate a growth rate or forecast.

#### Scenario: Insufficient history
- **WHEN** the account has fewer than the minimum snapshots for a meaningful rate
- **THEN** the system reports "not enough history" and returns no fabricated rate or forecast