# Spec Delta

## MODIFIED Requirements

### Requirement: Movement derivation for a target

The movement view for a target SHALL be computed on demand from its two most recent snapshots, per kind — followers and following separately — reporting gained and lost members by name (profile-id keyed, so a rename is not movement). Fewer than two snapshots yields an empty view. Counts-only snapshots SHALL report the count deltas and mark member lists not scannable. A `partial` list yields NO member diff — the count deltas, a partial-capture note, and the captured-vs-total counts are shown.

#### Scenario: Named movement

- **WHEN** a target has two full-list snapshots
- **THEN** the movement view lists the gained and lost follower and following usernames

#### Scenario: Rename is not movement

- **WHEN** a known member changes username between snapshots
- **THEN** they are not reported as lost-then-gained (identity is keyed by profile id)

#### Scenario: Counts-only movement

- **WHEN** the two most recent snapshots are counts-only
- **THEN** the view reports the follower/following count deltas and marks member lists as not scannable

#### Scenario: Partial list yields coverage only, no member diff

- **WHEN** the two most recent snapshots both have rows for a kind but at least one list is `partial`
- **THEN** the view reports the count deltas and an honest partial-capture note with the captured-vs-total counts — and NO gained/lost member lists (two partial captures are arbitrary subsets of the same list, so a member diff would be false movement)
- **AND** the view points the user to the captured members browsable above, never presenting a member diff as a definitive record of follows/unfollows

### Requirement: Partial-list snapshot when a list can't be read completely

A target's followers/following list can fall short of its header total for two reasons: Instagram doesn't always render every account it counts (at any list size), and very large lists hit the platform's read cap. When a list is short beyond the agent's extraction slack but has rows, the scan SHALL store those rows as a `partial` list. A `partial` list SHALL participate in count trends and deltas and SHALL NOT be presented as a complete member list.

#### Scenario: A short list keeps its rows

- **WHEN** a list scan ends short of the header total beyond the extraction slack with rows read — Instagram didn't render every counted account, or the list hit the platform's read cap
- **THEN** a snapshot is stored with that list marked `partial`, its rows kept, and the attempt logged with reason `incomplete`

#### Scenario: A capped list is confirmed without a wasted re-scroll

- **WHEN** a list stalls short of the header total and a bounded scroll-nudge probe shows no growth (the hard cap)
- **THEN** the scan skips the expensive re-scroll retry (it cannot grow the union) and reports the capped capture — a transient pause that shows growth still retries

#### Scenario: Partial list is not movement-scannable

- **WHEN** the two most recent snapshots include a `partial` list with rows
- **THEN** the movement view does not present a gained/lost member diff for that list — the stored rows stay browsable in the member-list card, and the movement view reports the count deltas + a partial-capture note + the captured-vs-total counts instead