# ai-tools Specification

## Purpose

The catalog of capabilities the assistant can invoke — reading data, opening the browser session,
triggering scans, deleting local records, and proposing Instagram changes — with each tool gated
by permissions and bounded so results fit the model's context.

## Requirements

### Requirement: Read tools
The tool registry SHALL provide read-only tools for analytics, relationship lists, profile
lookup, snapshot deltas, operation history, privacy lists, tracked targets, a tracked
target's captured member lists, and a tracked target's movement between its two most recent
scan snapshots.

#### Scenario: Read tool returns data
- **WHEN** the assistant invokes a read tool whose scope is granted
- **THEN** the tool returns the corresponding data from the local database

#### Scenario: Tracked member list returns captured usernames
- **WHEN** the assistant lists the captured followers or following of a tracked target that has
  been scanned
- **THEN** the tool returns a bounded page of the captured usernames with the total count and a
  has-more flag

#### Scenario: Tracked movement diffs the two most recent snapshots
- **WHEN** the assistant requests the movement of a tracked target that has been scanned at least
  twice
- **THEN** the tool returns the per-kind gained/lost member diff (when both lists were fully
  scanned) and the follower/following count deltas, each kind carrying the basis of its diff

#### Scenario: Tracked movement is honest about partial or counts-only captures
- **WHEN** a tracked target's movement is requested and a kind's lists were not both fully scanned
- **THEN** the tool returns an empty member diff for that kind with its basis (`captured` or
  `none`) and the count deltas, never presenting the empty diff as "no movement"

#### Scenario: Tracked movement refuses without a pair
- **WHEN** the assistant requests the movement of a tracked target with fewer than two scan
  snapshots
- **THEN** the tool reports that the target must be scanned again and returns no diff

### Requirement: Sensitive read tools
The tool registry SHALL provide tools for direct messages and story media that are available
only when the corresponding sensitive-read scope is granted for the interaction.

#### Scenario: Sensitive tool available when granted
- **WHEN** the direct-message scope is granted and the assistant invokes a DM tool
- **THEN** the tool returns the requested message data

#### Scenario: Sensitive tool unavailable when denied
- **WHEN** the direct-message scope is denied
- **THEN** no DM tool is available to the interaction

### Requirement: Browser session opens on demand
The tool registry SHALL provide a browser-session tool that opens the account's visible browser
session when the browser-session scope is granted, and SHALL NOT enter credentials — the user
logs in manually in the visible window. The tool SHALL report the resulting session state so the
assistant can ask the user to log in or proceed with a scan.

#### Scenario: Session opens and reports state
- **WHEN** the assistant invokes the browser-session tool and the browser-session scope is granted
- **THEN** the visible browser session opens and the result reports the session state

#### Scenario: Credentials are never entered
- **WHEN** the browser session opens
- **THEN** the assistant enters no credential; the user logs in manually in the visible window

### Requirement: Scan actions run directly
The tool registry SHALL provide scan tools — relationship collection, story-tray scan, and
tracking scan — that run directly when the scan scope is granted and are read-only against
Instagram.

#### Scenario: Scan runs directly
- **WHEN** the assistant invokes a scan tool and the scan scope is granted
- **THEN** the scan starts and reports its run status without changing any Instagram account

#### Scenario: Scan requires an active browser session
- **WHEN** the assistant invokes a scan tool and the account's browser session is not active
- **THEN** the tool reports that a browser session is required before scanning and starts nothing

#### Scenario: Tracking scan requires a tracked target
- **WHEN** the assistant invokes the tracking scan for a username that is not a tracked target
- **THEN** the tool reports that the username must be added as a tracked target first and starts nothing

#### Scenario: Tracking scan ingests the captured lists exactly once
- **WHEN** a tracking scan of a tracked target completes
- **THEN** the captured follower/following lists are stored exactly once and the result reports the honest outcome

### Requirement: Tracking targets are added on demand
The tool registry SHALL provide a tool that adds a username to the account's tracked targets when
the scan scope is granted. It SHALL validate the username and SHALL NOT create a second target for
a username that is already tracked — it reports the existing target instead.

#### Scenario: Add creates a target
- **WHEN** the assistant invokes the add-target tool with a new username and the scan scope is granted
- **THEN** the username is added as a tracked target and the result reports it created

#### Scenario: Duplicate add reports the existing target
- **WHEN** the assistant invokes the add-target tool with a username that is already tracked
- **THEN** no second target is created and the result reports the existing target

### Requirement: Local deletes run directly with exact identifiers
The tool registry SHALL provide local-delete tools — snapshot, account, tracked target, and
chat history — that run directly when the delete scope is granted and require an exact
identifier, never a fuzzy match.

#### Scenario: Delete with exact identifier
- **WHEN** the assistant invokes a delete tool with an exact identifier and the delete scope is granted
- **THEN** the targeted local record is removed and the result names what was removed

#### Scenario: Delete without exact identifier is rejected
- **WHEN** the assistant invokes a delete tool without an exact identifier
- **THEN** the system rejects the call and removes nothing

### Requirement: Instagram-changing actions are propose-only
The tool registry SHALL provide Instagram-changing action tools — unfollow, remove follower,
block/unblock, story privacy, and close friends — that create a draft operation awaiting
dashboard confirmation and SHALL NOT execute an Instagram change directly (ADR 0013).

#### Scenario: Propose creates a draft operation
- **WHEN** the assistant invokes an Instagram-changing tool and its scope is granted
- **THEN** a draft operation is created in awaiting_confirmation and no Instagram change occurs

#### Scenario: Confirmed operation runs supervised
- **WHEN** the user confirms the draft operation in the dashboard
- **THEN** the existing supervised visible-browser run executes with read-back verification

### Requirement: Bounded list results
List tools SHALL return a bounded page of results together with a total count and a has-more
indicator, so a tool result never exceeds the model's context window.

#### Scenario: Large list is paginated
- **WHEN** a list tool is invoked against a dataset larger than one page
- **THEN** the result contains at most one page plus the total count and a has-more flag

### Requirement: Only permitted tools are exposed
The tool registry SHALL expose only the tools whose scopes are granted for the interaction;
tools whose scopes are denied SHALL NOT appear in the model's tool list.

#### Scenario: Granted tool is listed
- **WHEN** a tool's scope is granted for the interaction
- **THEN** the tool appears in the model's available tool list

#### Scenario: Denied tool is hidden
- **WHEN** a tool's scope is denied for the interaction
- **THEN** the tool does not appear in the model's available tool list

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
