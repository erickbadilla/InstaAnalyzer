# Spec Delta

## Purpose

Scheduled scans keep tracked targets and the user's own account current automatically — scanning
configured targets and re-fetching the own account on an in-process cron schedule, with a
per-account job guard so scheduled browser work never collides with a running job.

## ADDED Requirements

### Requirement: Scheduled scans of tracked targets
The system SHALL scan configured tracked targets on a schedule (in-process cron, read-only against
Instagram). The user SHALL configure which tracked targets are scanned and how often. Scheduled
scans SHALL reuse the existing tracking-scan behavior and SHALL NOT change any Instagram account.

#### Scenario: Scheduled scan of a due tracked target
- **WHEN** the schedule fires and a configured tracked target is due
- **THEN** the target is scanned (read-only) and its captured lists are ingested exactly once

#### Scenario: User configures targets and frequency
- **WHEN** the user configures which tracked targets are scanned and how often
- **THEN** the schedule reflects that configuration

#### Scenario: Scheduled scan is read-only
- **WHEN** a scheduled scan runs
- **THEN** no Instagram account is changed — the scan only reads

### Requirement: Scheduled re-fetch of the own account
The system SHALL re-fetch the account's relationship data (followers/following) on a schedule
(in-process cron, read-only against Instagram). The user SHALL configure whether and how often the
own account is re-fetched. Scheduled re-fetches SHALL reuse the existing relationship-collection
behavior and SHALL NOT change any Instagram account.

#### Scenario: Scheduled re-fetch of the own account
- **WHEN** the schedule fires and the own-account re-fetch is due
- **THEN** the account's relationship data is re-fetched (read-only) and a new snapshot is created

#### Scenario: User configures the own-account re-fetch
- **WHEN** the user configures whether and how often the own account is re-fetched
- **THEN** the schedule reflects that configuration

### Requirement: Per-account job guard
Before scheduling a browser job for an account, the system SHALL check whether a browser job is
already running for that account. If so, it SHALL skip or defer the scheduled job — it SHALL NOT
queue browser work, and it SHALL NOT run two jobs concurrently on the same account.

#### Scenario: Guard skips or defers when a job is running
- **WHEN** the schedule fires and a browser job is already running for that account
- **THEN** the scheduled job is skipped or deferred — no second job runs concurrently

#### Scenario: Guard never queues browser work
- **WHEN** the schedule fires repeatedly while a job is running
- **THEN** scheduled jobs are not stacked into a queue — each is skipped or deferred, never queued