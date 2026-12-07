# operations

## Purpose

A shared operation-management system backs every account-changing feature: durable batches,
individual items, verification separate from execution, and real-time progress — with SQLite
as the source of truth.

## Requirements

### Requirement: Operation types

The system SHALL support these supervised operation types: `UNFOLLOW_ACCOUNT`,
`REMOVE_FOLLOWER`, `HIDE_STORY_FROM_ACCOUNT`, `HIDE_STORY_FROM_SELECTION`,
`SHOW_STORY_TO_ACCOUNT`, `SHOW_STORY_TO_SELECTION`, `APPLY_CLOSE_FRIENDS_SELECTION`,
`BLOCK_ACCOUNT`, `UNBLOCK_ACCOUNT` (`PREPARE_POST_AUDIENCE` was removed — ADR 0022). The
execute path SHALL NOT produce 501 for any remaining type.

#### Scenario: No 501

- **WHEN** any supported type is executed
- **THEN** it runs (supervised) rather than returning 501 unsupported

### Requirement: Free-text block targets

Free-text block targets SHALL enter through `PrepareOperationCommand.usernames` and be
honored **only** for `BLOCK_ACCOUNT`; preparing another type with usernames SHALL be a
conflict, not a silent ignore.

#### Scenario: Username conflict

- **WHEN** usernames are supplied for a non-`BLOCK_ACCOUNT` type
- **THEN** preparation reports a conflict rather than ignoring them

### Requirement: Operation states and separate verification

Operations SHALL move through states (draft, ready, awaiting_confirmation,
awaiting_user_action, running, paused, completed, partially_completed, failed, cancelled,
unsupported). Verification status SHALL be kept separate from execution status, with distinct
tiers (`unverified` / `user_confirmed` / `externally_verified`) that are never conflated —
read-back is of UI state, not an Instagram API acknowledgment.

#### Scenario: Tier separation

- **WHEN** an item is read back
- **THEN** it is recorded at the tier the read-back supports, never upgraded to "externally
  verified" on UI state alone

### Requirement: Identity-verified navigation

For supervised actions that navigate to a profile by an indirect route (the global search box
— ADR 0013), the landed page SHALL be identity-verified before any account-changing gesture:
the landed URL's handle must read back as the item's intended username, and a mismatch fails
the item rather than clicking the toggle (2026-11-20 amendment).

#### Scenario: Wrong profile landed

- **WHEN** the search lands on a different username than intended
- **THEN** the item fails without touching the follow toggle

### Requirement: Operation management features

The system SHALL support operation previews, user confirmation, dry runs, persistent batches,
individual items, cancellation, failure reporting, progress tracking, recovery after restarts,
duplicate prevention, and history. It SHALL NOT assume external Instagram operations are
idempotent.

#### Scenario: Restart recovery

- **WHEN** the application restarts mid-operation
- **THEN** durable state is recovered from SQLite and the run resumes without duplicating
  executed items

### Requirement: SQLite is the source of truth

SQLite SHALL be the source of truth for durable operation state; UI state SHALL NOT be the
sole record of completion; transactions SHALL be used for atomic local state changes.

#### Scenario: Durable completion

- **WHEN** an operation completes
- **THEN** completion is recorded in SQLite, not only in UI state

### Requirement: Capability-based execution

External execution SHALL be modeled with capability-based interfaces. The interface defines
the application contract and does not imply Instagram permits an implementation; unsupported
operations SHALL return explicit typed results rather than silently succeeding.

#### Scenario: Unsupported capability

- **WHEN** a capability has no permitted implementation
- **THEN** it returns an explicit typed result, never a silent success

### Requirement: Real-time progress

Progress SHALL use Elysia's native WebSocket (bidirectional) or SSE (one-way), with no
external messaging service (no Redis/Kafka/RabbitMQ/cloud queue). It SHALL provide progress
updates, operation status, error notifications, reconnection, recovery after page refresh, and
no accidental duplicate operation execution. SQLite remains the source of truth.

#### Scenario: Refresh recovery

- **WHEN** the dashboard is refreshed mid-run
- **THEN** progress reconnects from durable state without re-executing operations