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

### Requirement: Collect controls do not understate the lists they fetch

The dashboard SHALL NOT present a collect control as fetching fewer lists than it actually
fetches. The primary label of a full-collect control SHALL name followers, following, and
blocked.

#### Scenario: Browser collect button

- **WHEN** the Browser screen renders its collect control's primary label
- **THEN** the label names followers, following, and blocked

#### Scenario: Relationships fetch control

- **WHEN** the Relationships screen renders its fetch control
- **THEN** its label names followers, following, and blocked
