# Spec Delta

## ADDED Requirements

### Requirement: Change digest read tool
The tool registry SHALL provide a read-only tool that returns the account's change digest — the
followers/following gained/lost between the two most recent snapshots and tracked-target movement —
derived on demand and never stored (ADR 0016). It SHALL be gated by the `read.snapshots` scope and
SHALL NOT change any Instagram account.

#### Scenario: Digest tool returns the change digest
- **WHEN** the assistant invokes the change digest tool with the `read.snapshots` scope granted and
  the account has at least two snapshots
- **THEN** the tool returns the followers/following gained/lost and tracked-target movement between
  the two most recent snapshots, with the snapshots' captured dates

#### Scenario: Digest tool is empty with a single snapshot
- **WHEN** the assistant invokes the change digest tool and the account has only one snapshot
- **THEN** the tool reports that no previous snapshot exists and returns no diff, never presenting
  that as "no changes"

#### Scenario: Denied scope refuses
- **WHEN** the `read.snapshots` scope is denied for the interaction
- **THEN** the tool is unavailable and any call returns an explicit refusal naming the denied scope