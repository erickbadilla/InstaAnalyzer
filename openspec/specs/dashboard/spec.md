# dashboard

## Purpose

A local React 19 dashboard (Vite + React Compiler) communicates with the Elysia API through
Eden Treaty. It provides account lists, relationship analytics, privacy tools, operation
management, and status reporting. (Post Privacy and the official-export Import screen were
removed — ADR 0022 / ADR 0017; the Churn screen became Movement — ADR 0016.)

## Requirements

### Requirement: React 19 with React Compiler

The dashboard SHALL use React 19 with Vite and enable React Compiler through its documented
Vite integration, verifying the optimization actually runs.

#### Scenario: Compiler active

- **WHEN** the dashboard builds
- **THEN** React Compiler is enabled and its optimization is verified to run

### Requirement: Straightforward React code

The dashboard SHALL prefer straightforward React code and SHALL NOT add unnecessary
`useMemo`, `useCallback`, or `React.memo`; manual memoization is used only where required for
semantics or supported by profiling. React Compiler does not replace efficient algorithms,
proper state design, virtualized lists, query optimization, or correct async behavior.

#### Scenario: Memoization

- **WHEN** a component re-renders unnecessarily
- **THEN** the fix is state/algorithm design or profiling-backed memoization, not blanket
  `useMemo`/`useCallback`

### Requirement: Required screens

The dashboard SHALL provide screens for: Welcome/onboarding, Accounts, Dashboard, Followers,
Following, Not Following Back, Fans, Mutual Followers, Unfollow Selection, Batch Unfollow
Review, Remove Followers, Story Privacy, Privacy Groups, Close Friends Lists, Movement,
Operation History, Browser Session, Remote Access, Settings, Security and Privacy, and
Help/Troubleshooting.

#### Scenario: Navigation

- **WHEN** the user navigates the sidebar
- **THEN** each required screen is reachable, and dashboard widgets redirect to the
  corresponding module

### Requirement: Professional desktop interface

The dashboard SHALL provide a responsive layout with sidebar navigation, light and dark mode,
accessible controls, keyboard shortcuts where valuable, searchable tables, checkboxes,
multi-selection, confirmation dialogs, operation progress, clear error feedback, and English
and Spanish localization, using a consistent design system.

#### Scenario: Theme and a11y

- **WHEN** the user switches theme or uses keyboard navigation
- **THEN** the layout responds and controls remain accessible

### Requirement: No implied Instagram affiliation

The dashboard SHALL NOT copy Instagram branding in ways that imply official affiliation.

#### Scenario: Branding

- **WHEN** the UI is rendered
- **THEN** it presents its own design system without implying Instagram endorsement

### Requirement: Embedded serving

In the compiled executable, the dashboard SHALL be served from the embedded static directory
(`resolveStaticDir`), joined with POSIX semantics.

#### Scenario: Executable serving

- **WHEN** the compiled binary serves the dashboard
- **THEN** it reads from the embedded virtual directory, never a `/$bunfs/...` path passed
  through win32 path helpers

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

### Requirement: Favicon

The dashboard SHALL present the app's brand mark as the favicon in the browser tab, on
every browser the dashboard supports (including Safari versions that do not render SVG
favicons).

#### Scenario: Favicon in the browser tab

- **WHEN** the dashboard is open in a browser tab
- **THEN** the tab shows the app's brand mark, not a default or blank icon
