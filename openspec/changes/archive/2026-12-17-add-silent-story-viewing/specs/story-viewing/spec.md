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
blocked and capture the story items. The viewer SHALL run in a visible browser in the user's own
session — the run is automatic, but the window is not hidden.

#### Scenario: View-record blocked

- **WHEN** the viewer opens for a target
- **THEN** the agent blocks the view-record mutation and captures the story items

### Requirement: Page-document capture source

The agent SHALL capture the story items from the story-viewer PAGE DOCUMENT as the primary
source: the live story-items bucket rides the page's SSR `data-sjs` script blob (census
2026-12-16). A GraphQL bucket-response capture SHALL be kept as a fallback for any shape that
still delivers it.

#### Scenario: Page-document capture

- **WHEN** the story-viewer page document carries the story-items bucket in its SSR payload
- **THEN** the agent extracts the items from the page document without waiting for a GraphQL
  bucket response

#### Scenario: GraphQL fallback

- **WHEN** the page document yields no story items
- **THEN** the agent falls back to the captured GraphQL bucket response

### Requirement: Disclosure interstitial click-through

When Instagram presents the story-view disclosure interstitial ("View as …?" with a
"View story" button) — which gates the story-items bucket for some authors — the agent
SHALL click through it while waiting for the bucket, and SHALL report the click-through
in the item result. The click is a read-gesture-equivalent act: it changes nothing on
the account and SHALL NOT be presented as an account-changing action.

#### Scenario: Interstitial gates the bucket

- **WHEN** the viewer opens with the disclosure interstitial showing
- **THEN** the agent clicks the "View story" button and the bucket is captured

#### Scenario: No interstitial

- **WHEN** the viewer opens without the interstitial
- **THEN** the run proceeds unchanged (the click-through is a no-op)

### Requirement: Auto-download to temp

Immediately after capturing the story items (from the page document or the GraphQL bucket
fallback), the agent SHALL download every story item (image or video) to a temporary folder,
before the signed media URLs expire.

#### Scenario: Media downloaded before expiry

- **WHEN** the story items are captured
- **THEN** all items are downloaded to temp without waiting for user action

### Requirement: Dashboard story-viewer

The dashboard SHALL provide a story-viewer screen that renders the captured temp media grouped
by story author — one tab per author (most recent first, with an item count) — with swipe
navigation through the selected author's items and Save / Save all at the top-right. A story
captured in more than one run SHALL be de-duplicated (the latest capture shown once).

#### Scenario: Swipe and save controls

- **WHEN** the user opens the story-viewer for an account
- **THEN** they can swipe through the items and see Save / Save all at the top-right

#### Scenario: Author tabs focus one user's stories

- **WHEN** the account has captured stories from more than one author
- **THEN** the viewer shows one tab per author and selecting a tab shows only that author's
  stories (the most recent author is selected by default)

#### Scenario: Re-captured story appears once

- **WHEN** the same story (same media id) was captured in two runs
- **THEN** the viewer shows it once — the latest capture — not twice

#### Scenario: Captured media does not outlive the session

- **WHEN** the app restarts after stories were captured in a previous session
- **THEN** those stories are no longer shown — their rows and temp files are purged together at
  startup, so no author tab or item points at media that is gone; saved copies (the user's own
  files) remain

### Requirement: Save to user-chosen folder

The Save control SHALL copy the currently-viewed item from temp to a user-chosen folder; Save
all SHALL copy every item currently shown (the selected author's stories). The destination
folder SHALL be chosen through a native "choose folder" dialog opened by the SERVER — so any
browser gets a real picker and the saved path is recorded — not a typed path.

#### Scenario: Save current item

- **WHEN** the user clicks Save on an item
- **THEN** that item is copied from temp to the user-chosen folder

#### Scenario: Native folder picker

- **WHEN** the user opens the save dialog and clicks "Choose folder…"
- **THEN** the server opens the platform's native folder dialog and the chosen path is shown;
  cancelling leaves the dialog open and saves nothing

#### Scenario: Picker unavailable falls back to a typed path

- **WHEN** the native folder dialog is unavailable (no dialog tool on the platform)
- **THEN** the save dialog reveals a typed-path input so the user is never dead-ended

### Requirement: Delete captured stories

The user SHALL be able to delete captured stories — ALL of an account's captures, or just one
author's — from the story-viewer. Deletion SHALL remove the captured rows and their temp files;
SAVED copies (the user's own files, outside the temp root) SHALL be kept. Deletion is a
local-data management action: it SHALL NOT open the browser and SHALL NOT be gated by the
viewing opt-in. Because it is destructive and irreversible, it SHALL confirm before deleting.

#### Scenario: Delete one author's stories

- **WHEN** the user confirms deleting the currently-selected author's stories
- **THEN** only that author's captured rows and temp files are removed; other authors' captures
  and any saved copies remain

#### Scenario: Delete all of an account's stories

- **WHEN** the user confirms deleting all captured stories
- **THEN** every captured row and temp file for the account is removed; saved copies remain

#### Scenario: Delete is not gated by the opt-in

- **WHEN** the viewing opt-in is off
- **THEN** the user can still delete captured stories (deletion never opens the browser)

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