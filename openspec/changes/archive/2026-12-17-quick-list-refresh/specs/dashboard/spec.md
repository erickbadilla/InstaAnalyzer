## ADDED Requirements

### Requirement: In-place list refresh

The dashboard SHALL offer a browser-gated collect refresh on the Relationships screen, so the
user can update the relationship data where they use it without navigating to the Browser
screen. The refresh runs the same full collect as the Browser menu (followers, following, and
blocked) and refreshes the relationship views when it completes.

#### Scenario: Refresh from Relationships

- **GIVEN** the user is on the Relationships screen with an active account
- **WHEN** they trigger the fetch control
- **THEN** the dashboard gates on the account's browser session being active and logged in
- **AND** runs the full collect (followers, following, and blocked)
- **AND** reloads the relationship views from the new snapshot when the collect completes

#### Scenario: Stale warning clears after a refresh

- **GIVEN** the Relationships screen is showing the stale-data warning
- **WHEN** the user completes a refresh
- **THEN** the relationship views reflect the new snapshot and the stale warning no longer shows

#### Scenario: Refresh is gated when the session is not ready

- **GIVEN** the account's browser session is closed
- **WHEN** the user triggers the Relationships fetch control
- **THEN** the dashboard shows the browser gate prompt instead of starting the collect
- **AND** the collect starts automatically once the session is active and logged in

### Requirement: Collect controls are labeled for their context

The Browser screen's primary collect control — the app's main data path — SHALL name all the
lists the full collect fetches: followers, following, and blocked. In-place refresh controls on
data screens are labeled for the data their screen presents; the Relationships refresh names the
relationship data its screen shows (followers and following), while the blocked list it also
captures is managed on the Blocked screen.

#### Scenario: Browser collect button

- **WHEN** the Browser screen renders its collect control's primary label
- **THEN** the label names followers, following, and blocked

#### Scenario: Relationships fetch control

- **WHEN** the Relationships screen renders its fetch control
- **THEN** its label names followers and following — the relationship data the screen presents
