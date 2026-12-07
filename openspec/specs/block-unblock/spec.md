# block-unblock

## Purpose

Batch block (of collected followers/following plus free-text usernames) and batch unblock (of
the stored blocked list) are supervised per-item operations on the ADR 0013 pattern. Block is
the most destructive action in the product — it severs the follow both ways.

## Requirements

### Requirement: Block preparation

The user SHALL be able to select accounts to block from collected followers/following lists,
or by entering usernames as free text, preparing a `BLOCK_ACCOUNT` operation. Free-text
usernames SHALL be resolved to local profiles at prepare time (created when missing); invalid
usernames SHALL be rejected at prepare, never at execution. Because blocking severs the follow
both ways and hides all content both ways, the confirmation SHALL disclose that blast radius
before the run starts.

#### Scenario: Free-text block

- **WHEN** the user enters a username not in any list
- **THEN** it is resolved to a local profile at prepare time, and an invalid username is
  rejected at prepare (not at execution)

### Requirement: Supervised block execution

Block SHALL execute only in a supervised visible run, per item (ADR 0023): the profile's ⋯
menu is read for the block-state oracle before any click ("Block" → proceed, "Unblock" →
already done), and the menu is read back after the click. A confirm dialog is accepted by
fingerprint match only (none was observed live — the menu click commits directly). The matched
button's text is recorded in the item result. Never block outside a supervised visible run.

#### Scenario: Block read-back

- **WHEN** the ⋯ menu is clicked for a block target
- **THEN** the menu is read back after the click and the item is verified, not assumed

### Requirement: Unblock against the live page

Unblock SHALL prepare an `UNBLOCK_ACCOUNT` operation and execute against the **live**
blocked-accounts page — the stored blocked list is only the picker's sync cache, never the
execution source. The row is located by exact username, its Unblock control gets a trusted
click, a confirm dialog is accepted by fingerprint match only (none observed live — the row
click commits directly), and row absence is polled as the read-back.

#### Scenario: Unblock read-back

- **WHEN** the Unblock control is clicked for a target row
- **THEN** row absence is polled as read-back; a matched dialog button's text is recorded

### Requirement: Blocked-list channel semantics

The blocked list SHALL be collected as the third channel of the full collect and stored as
snapshot entries of kind `blocked`; it SHALL NEVER be folded into a follower/following view or
into follower movement. A row absent from the live page SHALL be resolved by the ⋯ menu oracle
honestly ("Block" present → already done; "Unblock" present → not found). A failed blocked-tab
read SHALL be reported through the run's note, never silently empty. Never unblock outside a
supervised visible run.

#### Scenario: Missing row resolved honestly

- **WHEN** a block target's row is absent from the live blocked page
- **THEN** the ⋯ menu oracle decides already-done vs not-found, rather than a false success