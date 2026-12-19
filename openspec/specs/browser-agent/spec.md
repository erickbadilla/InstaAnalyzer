# browser-agent

## Purpose

A Bun Playwright co-process (stdio JSON-RPC, never a port) drives a *visible* Chromium in the
user's own authenticated session. It is an infrastructure adapter — never a domain
dependency — and is the sole data path and execution surface for account-changing workflows.

## Requirements

### Requirement: Co-process model

The browser agent SHALL run as a spawned Bun co-process communicating over stdio JSON-RPC
(never a network port), driving a visible Chromium in the user's own session. Editing the
agent source does not affect a running app — the co-process respawns with new code on next
use.

#### Scenario: Agent respawn

- **WHEN** the agent source is edited and the app is restarted
- **THEN** a new co-process spawns from the updated source (the old one is killed/closed)

### Requirement: Visible, user-controlled session

The agent SHALL launch a visible browser, navigate only to supported pages, manage browser
lifetime, inspect authorized user-visible information, detect unavailable/unexpected pages,
and assist user navigation. Authentication is the user's manual act.

#### Scenario: Read scope

- **WHEN** the agent reads pages
- **THEN** it reads only the user's own visible data (including the blocked-accounts page and
  profile ⋯ menu items as block-state read-back, ADR 0023), never other accounts' pages

### Requirement: Session login-state reporting

The browser session state SHALL report whether the user is logged in. The report
SHALL be derived without navigating, interacting with the page, or reading
credentials. An account with no open browser SHALL report no login state,
distinct from "not logged in".

#### Scenario: Session on the login page reports not logged in

- **GIVEN** the account's browser session is open and its current page is the Instagram login page
- **WHEN** the session state is inspected
- **THEN** it reports the user is not logged in

#### Scenario: Session on a non-login page reports logged in

- **GIVEN** the account's browser session is open and its current page is not the login page
- **WHEN** the session state is inspected
- **THEN** it reports the user is logged in

#### Scenario: No open session reports no login state

- **GIVEN** the account has no open browser session
- **WHEN** the session state is inspected
- **THEN** it reports no login state, distinct from "not logged in"

### Requirement: Bounded polling, never one-shot reads

Every post-navigation read SHALL be a bounded poll (deadline + poll interval), never a
one-shot read, because live Instagram pages are client-rendered shells that hydrate late
(profile widgets ~300 ms, story-page rows ~3.5 s after `domcontentloaded`).

#### Scenario: Hydration race

- **WHEN** the agent reads a freshly navigated page
- **THEN** it polls within a deadline until the target appears or the deadline expires

### Requirement: Isolated, role-based selectors

Browser-specific behavior SHALL be isolated in the infrastructure/browser layer (page
adapters), not scattered across use cases or React components. Selectors SHALL prefer
accessible roles and SHALL NOT rely on arbitrary timeouts as the primary synchronization
mechanism.

#### Scenario: Selector location

- **WHEN** a selector is needed
- **THEN** it lives in a page adapter and is role-based where possible

### Requirement: Account safety

The agent SHALL NEVER disguise automation, spoof fingerprints, use stealth plugins, rotate
proxies, bypass CAPTCHAs/challenges/rate limits, use unauthorized private APIs, auto-retry a
restricted account-changing request, run unattended account-changing automation, or guarantee
suspension immunity. It SHALL NOT invent "safe" operation thresholds, and SHALL stop and
require user review on any restriction, challenge, or suspicious-login warning.

#### Scenario: Challenge encountered

- **WHEN** Instagram shows a challenge or restriction mid-run
- **THEN** the run hard-stops, the user resolves it, and the user resumes — no auto-retry

### Requirement: Human-paced supervised actions

Supervised per-item account-changing actions (unfollow, remove-follower, hide-story,
block/unblock) SHALL pace at 1–3 s randomized per item — a variable human rhythm, never a
fixed interval (ADR 0013; 2026-11-21 amendment).

#### Scenario: Pacing

- **WHEN** a supervised run toggles items
- **THEN** each item is paced at a randomized 1–3 s delay

### Requirement: No assumed success

Every account-changing click SHALL be read back; a change that does not stick SHALL be
reported `failed` with a "verify in the open window" message.

#### Scenario: Toggle does not stick

- **WHEN** a click's effect is not observed on read-back
- **THEN** the item is reported failed rather than assumed successful

### Requirement: Experimental request interception

The agent SHALL intercept and abort the receipt-recording request when executing an
experimental read-suppression run (`story-viewing` aborts the story view-record; `dm-reading`
aborts the Direct read-receipt). This interception SHALL occur only when the feature is opted in
and the run is consented, and SHALL NOT be used for any other feature or purpose. It does not
authorize stealth, fingerprint spoofing, proxy rotation, or challenge bypass; the Account-safety
requirement is unchanged.

#### Scenario: Interception scoped to story-viewing

- **WHEN** a story-viewing run executes with the feature opted in and the run consented
- **THEN** the agent aborts the story view-record mutation and intercepts no other request

#### Scenario: Interception scoped to dm-reading

- **WHEN** a dm-reading run executes with the feature opted in and the run consented
- **THEN** the agent aborts the Direct read-receipt and intercepts no other request

#### Scenario: No interception outside the feature

- **WHEN** any feature other than story-viewing or dm-reading runs
- **THEN** the agent does not intercept or abort any request