# Spec Delta

## ADDED Requirements

### Requirement: Browser gate prompt

The dashboard SHALL gate every browser-dependent action (account-changing
operation, story-viewing run, data collection) on the account's browser session
being active and the user logged in. When the session is not ready, the
dashboard SHALL prompt the user to open the browser and log in at the open
window, wait until ready, then continue the action automatically. When the
session is active and the user is logged in, it SHALL NOT prompt or re-launch.

#### Scenario: Session already active and logged in

- **GIVEN** the account's browser session is active and the user is logged in
- **WHEN** the user triggers a browser-dependent action
- **THEN** the action proceeds immediately with no prompt and no re-launch

#### Scenario: Session closed prompts to open

- **GIVEN** the account's browser session is closed
- **WHEN** the user triggers a browser-dependent action
- **THEN** the dashboard shows a prompt to open the browser
- **AND** confirming it opens the session and, once active and logged in, continues the original action automatically

#### Scenario: Session open but not logged in prompts to log in

- **GIVEN** the account's browser session is active but sitting on the login page
- **WHEN** the user triggers a browser-dependent action
- **THEN** the dashboard directs the user to log in at the open window
- **AND** the action continues automatically once the user is logged in

#### Scenario: Cancelling the prompt aborts the action

- **GIVEN** the browser gate prompt is showing
- **WHEN** the user cancels or dismisses it
- **THEN** the action is aborted and no operation is created

#### Scenario: Restricted session prompts to resolve the challenge

- **GIVEN** the account's browser session is restricted (a challenge is showing)
- **WHEN** the user triggers a browser-dependent action
- **THEN** the dashboard directs the user to resolve the challenge in the open window
- **AND** the action continues automatically once the session is active again

#### Scenario: Gate is skipped when automation is unavailable

- **GIVEN** the action's capability is user-guided (browser automation unavailable)
- **WHEN** the user triggers the action
- **THEN** the gate is skipped and the existing user-guided flow proceeds unchanged