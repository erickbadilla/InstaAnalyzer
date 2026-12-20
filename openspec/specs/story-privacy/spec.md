# story-privacy

## Purpose

Story privacy manages who sees the user's stories in both directions — exclusion (hide story
from) and inclusion (show story to). Instagram's only per-person story control is a single
global hidden list, so both directions are applied through the supervised visible browser
session.

## Requirements

### Requirement: Exclusion and inclusion selections

The user SHALL be able to prepare story privacy selections in both directions from one
profile, multiple selected profiles, a saved privacy group, or accounts matching relationship
filters. Exclusion additionally supports "all followers in a snapshot". Inclusion means
"everyone else is hidden" (the platform's hidden list is global), so the preview and consent
SHALL state that consequence plainly and note that non-followers cannot be included this way.

#### Scenario: Inclusion consequence

- **WHEN** the user prepares an inclusion selection
- **THEN** the preview states that every other follower is hidden and that non-followers
  cannot be included

### Requirement: Privacy selection preview

The preview SHALL display total selected accounts, data source, snapshot timestamp, duplicate
identities, missing/invalid identities, previously selected exclusions, accounts newly added,
and accounts removed from the desired selection.

#### Scenario: Preview contents

- **WHEN** a selection is previewed
- **THEN** all eight preview fields are shown before any run is prepared

### Requirement: Supervised application of both directions

Both story directions SHALL be applied through the supervised visible browser session (the
"Hide story from" page is live-verified: stable, followers-only, global hidden list, rows
commit on click — ADR 0014): explicit per-run consent, stoppable at any time, hard-stopped on
any challenge, with every change read back before success is claimed. This is consented
automation of the user's own account, not an official integration.

#### Scenario: Read-back before success

- **WHEN** a hide/show change is clicked
- **THEN** the row state is read back before the item is claimed successful

### Requirement: Story inclusion is the complement of the hidden list

Inclusion (`includeStory`, `SHOW_STORY_TO_*`) SHALL be implemented as the hidden list's
complement (ADR 0014): hide *every* follower, then un-hide the whitelist members. It is
global (all future stories), followers-only, and an idempotent/resumable whole-list pass — a
resumed run MUST carry the COMPLETE whitelist (a slice would re-remove members).

#### Scenario: Resumed inclusion

- **WHEN** an inclusion run is resumed
- **THEN** it carries the complete whitelist and re-reconciles, never a partial slice

### Requirement: Inclusion reconciliation pacing

The includeStory whole-list reconciliation pass SHALL pace its row changes at 150–500 ms
randomized — a variable rhythm, never a fixed interval — reading back every flip's state
before the next change (ADR 0014 amendment; ADR 0013's supervised-execution + read-back
invariants are unchanged). The per-item hideStory action keeps the supervised per-item pace
(browser-agent spec).

#### Scenario: Inclusion pass paces each change

- **WHEN** the includeStory pass flips a row
- **THEN** the next change waits a randomized 150–500 ms delay, and the flip's row state is
  read back (confirmed) before the next change is made

### Requirement: Honest tracking

The application SHALL store the desired selection per direction, the previously recorded
selection, user-confirmed completion, verification status, and operation history. It SHALL
NEVER claim an account is excluded or included without a trustworthy basis (a read-back of its
row); the accounts hidden to make inclusion possible are verified the same way.

#### Scenario: No false claim

- **WHEN** a change's read-back is absent
- **THEN** the item is not claimed as excluded/included

### Requirement: No post-audience control

The supervised session SHALL NOT change post audiences. The post-audience feature was removed
entirely (ADR 0022, 2026-12-06) — Instagram has no per-person audience control for existing
posts/Reels — so there is no post-audience operation type left.

#### Scenario: Post audience absent

- **WHEN** operation types are enumerated
- **THEN** no `PREPARE_POST_AUDIENCE` type exists