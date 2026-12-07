# auth-sessions

## Purpose

Users authenticate to Instagram without ever giving credentials to the application. The
application drives a *visible* browser in the user's own session; authentication is the
user's manual act. Browser profiles hold sensitive session data and are protected
accordingly.

## Requirements

### Requirement: No credential handling

The application SHALL NOT collect passwords, automate password entry, intercept
authentication submissions, harvest session cookies, upload authentication artifacts, read
passwords stored in other browsers, or bypass authentication challenges. Where an officially
supported OAuth flow provides the required permissions, it SHALL be preferred.

#### Scenario: Login

- **WHEN** the user needs to authenticate
- **THEN** they log in manually in the visible browser window, and the application never
  touches the credentials

### Requirement: Dedicated browser profile

The application SHALL use a dedicated, per-account browser profile, visible by default,
stored outside SQLite with restrictive filesystem permissions. It SHALL support explicit
logout and profile deletion, SHALL NOT log sensitive authentication data, and SHALL NOT
expose remote browser-debugging interfaces.

#### Scenario: Profile isolation

- **WHEN** a browser session runs for an account
- **THEN** its profile lives outside the database with 0700/0600 permissions and no
  remote-debug endpoint is reachable

#### Scenario: Honest limitation

- **WHEN** describing profile protection
- **THEN** the app states that a dedicated profile is not OS-Keychain protection and does
  not promise sessions are inaccessible to every process on the machine

### Requirement: Multiple independent accounts

The application SHALL support multiple local accounts, each with independent relationship
snapshots, privacy lists, operation history, browser-profile association, and authentication
state. It SHALL prevent accidental cross-account operations.

#### Scenario: Account switch

- **WHEN** the user switches the active account
- **THEN** snapshots, lists, and history remain isolated per account

### Requirement: Identity verification before external action

Before any account-changing action, the application SHALL verify that the active account
matches the account associated with the operation, and verify the landed page identity
before touching a control.

#### Scenario: Wrong-account guard

- **WHEN** an operation targets account A but the active session is account B
- **THEN** the run stops rather than acting on the wrong account