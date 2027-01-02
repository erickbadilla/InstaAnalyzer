# Spec Delta

## ADDED Requirements

### Requirement: Growth trends read tool
The tool registry SHALL provide a read-only tool that returns the account's growth metrics —
follower growth rate, churn, net growth — and growth forecast from the snapshot series, derived on
demand and never stored. It SHALL be gated by the `read.snapshots` scope and SHALL NOT change any
Instagram account.

#### Scenario: Growth tool returns metrics and forecast
- **WHEN** the assistant invokes the growth trends tool with the `read.snapshots` scope granted and
  the account has enough history for a rate
- **THEN** the tool returns the follower growth rate, churn, net growth, and a forecast labeled as
  a projection with its basis

#### Scenario: Growth tool is honest about insufficient history
- **WHEN** the assistant invokes the growth trends tool and the account has fewer than the minimum
  snapshots for a meaningful rate
- **THEN** the tool reports "not enough history" and returns no fabricated rate or forecast

#### Scenario: Denied scope refuses
- **WHEN** the `read.snapshots` scope is denied for the interaction
- **THEN** the tool is unavailable and any call returns an explicit refusal naming the denied scope