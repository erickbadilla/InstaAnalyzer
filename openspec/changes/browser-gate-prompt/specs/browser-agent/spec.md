# Spec Delta

## ADDED Requirements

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