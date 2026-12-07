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
Operation History, Browser Session, Settings, Security and Privacy, and Help/Troubleshooting.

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