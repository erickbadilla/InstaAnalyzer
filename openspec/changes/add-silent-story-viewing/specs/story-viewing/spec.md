# Spec Delta

## Purpose

Experimental silent story viewing: view selected accounts' stories without triggering
Instagram's view-receipt, and download the story media (image or video) to local storage. The
feature is opt-in, consented per run, and disclosed as at-the-user's-own-risk.

## ADDED Requirements

### Requirement: Experimental opt-in gating

The story-viewing feature SHALL be disabled by default. The user SHALL explicitly enable a
global opt-in setting before any story-viewing run can be prepared or executed.

#### Scenario: Feature off by default

- **WHEN** the application is installed or the setting has never been enabled
- **THEN** no story-viewing run can be prepared or executed

#### Scenario: Opt-in enables preparation

- **WHEN** the user enables the global opt-in setting
- **THEN** story-viewing runs become preparable, still requiring per-run consent to execute

### Requirement: Per-run consent with risk disclosure

Each story-viewing run SHALL require explicit user consent that restates the experimental
nature of the feature and the account risk (suspension / restriction), in the disclosure style
of ADR 0013. Preparation and confirmation SHALL NOT open the browser or block any request.

#### Scenario: Consent before execution

- **WHEN** the user confirms a prepared story-viewing run
- **THEN** the consent states the feature is experimental and at the user's own risk, and the
  run starts only on explicit confirmation

### Requirement: Target selection

The user SHALL be able to select story-viewing targets from their followers, their followings,
or free-text usernames of public accounts they do not follow.

#### Scenario: Free-text target

- **WHEN** the user adds a username they do not follow
- **THEN** the target is accepted and the run attempts to view that account's story

### Requirement: Silent viewing flow

For each target, the agent SHALL open the account's story viewer with the view-record mutation
blocked and capture the story-items bucket response. The viewer SHALL run in a visible browser
in the user's own session — the run is automatic, but the window is not hidden.

#### Scenario: View-record blocked

- **WHEN** the viewer opens for a target
- **THEN** the agent blocks the view-record mutation and captures the story items

### Requirement: Auto-download to temp

Immediately after capturing the bucket, the agent SHALL download every story item (image or
video) to a temporary folder, before the signed media URLs expire.

#### Scenario: Media downloaded before expiry

- **WHEN** the bucket is captured
- **THEN** all items are downloaded to temp without waiting for user action

### Requirement: Dashboard story-viewer

The dashboard SHALL provide a story-viewer screen that renders the captured temp media with
swipe navigation through the account's items, and Save / Save all controls positioned at the
top-right of the viewer.

#### Scenario: Swipe and save controls

- **WHEN** the user opens the story-viewer for an account
- **THEN** they can swipe through the items and see Save / Save all at the top-right

### Requirement: Save to user-chosen folder

The Save control SHALL copy the currently-viewed item from temp to a user-chosen folder; Save
all SHALL copy every item of the viewed account.

#### Scenario: Save current item

- **WHEN** the user clicks Save on an item
- **THEN** that item is copied from temp to the user-chosen folder

### Requirement: Challenge hard-stop

A challenge or restriction during a story-viewing run SHALL hard-stop the run; the user
resolves it and resumes. The run SHALL NOT auto-retry a restricted request.

#### Scenario: Challenge mid-run

- **WHEN** Instagram presents a challenge during a run
- **THEN** the run stops for user review rather than retrying

### Requirement: Honest suppression reporting

The feature SHALL report the view-record block as applied by the agent (the mutation was
aborted). It SHALL NOT claim the view is externally verified as suppressed — the author-side
view list is not read, so suppression is the agent's best-effort block, not a confirmed fact.

#### Scenario: No false suppression claim

- **WHEN** a run completes
- **THEN** the result states the view-record was blocked by the agent, not that Instagram
  confirmed the view was not recorded