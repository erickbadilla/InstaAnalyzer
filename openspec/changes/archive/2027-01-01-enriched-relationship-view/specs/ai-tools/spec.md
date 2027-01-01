# Spec Delta

## ADDED Requirements

### Requirement: Enriched relationship view tool
The tool registry SHALL provide a read-only tool that returns a bounded page of one relationship
view with enriched rows: `profileId`, `username`, `hasProfilePic` (boolean — never the local avatar
URL), `isPrivate`, `lastSeenAt`, the relationship classification, and movement flags derived on
demand from the two most recent snapshots (ADR 0016).

#### Scenario: Enriched rows carry profile and relationship fields
- **WHEN** the assistant invokes the enriched relationship view tool with the `read.relationships`
  scope granted
- **THEN** the tool returns a bounded page of rows, each carrying `profileId`, `username`,
  `hasProfilePic`, `isPrivate`, `lastSeenAt`, and the relationship classification, plus the total
  count and a has-more flag

#### Scenario: Profile picture is a boolean, never a URL
- **WHEN** a row's profile has a cached avatar
- **THEN** `hasProfilePic` is `true` and no avatar URL is returned in the row

#### Scenario: Movement flags derive from the two most recent snapshots
- **WHEN** the account has at least two snapshots and the assistant requests the enriched view
- **THEN** each row's movement flags report whether the person was present in the previous snapshot
  and gained/lost in the follower direction, derived on demand (never stored)

#### Scenario: Movement is empty with a single snapshot
- **WHEN** the account has only one snapshot
- **THEN** the movement flags are empty/none and the tool does not present that as "no movement"

#### Scenario: The tool returns raw fields, not a score
- **WHEN** the assistant invokes the enriched relationship view tool
- **THEN** the rows carry the raw enriched fields and no computed segment score, so the assistant
  reasons over the data and the human review remains the safety net

### Requirement: Enriched view is scope-gated and read-only
The enriched relationship view tool SHALL be gated by the `read.relationships` scope and SHALL NOT
change any Instagram account — it only reads local data.

#### Scenario: The tool is read-only
- **WHEN** the assistant invokes the enriched relationship view tool
- **THEN** no Instagram account is changed — the tool only reads local data

#### Scenario: Denied scope refuses
- **WHEN** the `read.relationships` scope is denied for the interaction
- **THEN** the tool is unavailable and any call returns an explicit refusal naming the denied scope