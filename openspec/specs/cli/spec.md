# cli

## Purpose

The Bun CLI is InstaAnalyzer's entry point, composition root, and lifecycle manager. It
validates the environment, wires infrastructure adapters and application use cases, runs the
local Elysia server, serves the compiled dashboard, and manages the Playwright browser
co-process on demand. It contains no business logic, SQL, or Instagram selectors.

## Requirements

### Requirement: Application lifecycle

The CLI SHALL start the application by validating the environment, locating the
platform-specific data directory, initializing and migrating SQLite, constructing adapters
and use cases, starting the local Elysia HTTP server, serving the compiled React dashboard,
and opening the system browser.

#### Scenario: Start

- **WHEN** the user runs `InstaAnalyzer start`
- **THEN** the environment is validated, SQLite is migrated, the Elysia server starts on
  loopback, the dashboard is served, and the system browser opens

### Requirement: Command surface

The CLI SHALL expose predictable, documented, testable commands: `start`, `status`, `doctor`,
`data` (export/delete), `browser` (install/reset), `version`, and `help`. The
official-export `import` command was removed (ADR 0017).

#### Scenario: Doctor

- **WHEN** the user runs `InstaAnalyzer doctor`
- **THEN** environment and data-directory state are reported without starting the server

#### Scenario: Browser install

- **WHEN** the user runs `InstaAnalyzer browser install`
- **THEN** the pinned Playwright Chromium is downloaded through the agent runtime, with no
  external Node.js or Bun required (the compiled binary re-invokes itself with `BUN_BE_BUN=1`)

### Requirement: No business logic in the CLI

The CLI SHALL NOT contain business logic, SQL queries, or Instagram-specific selectors; those
live in the domain, application, and infrastructure layers.

#### Scenario: Layer boundary

- **WHEN** CLI source is inspected
- **THEN** it only composes adapters and use cases — no SQL or selectors appear

### Requirement: Operation lifecycle and graceful shutdown

The CLI SHALL manage operation lifecycle and recovery, and shut down gracefully.

#### Scenario: Graceful shutdown

- **WHEN** the user stops the application
- **THEN** in-flight operations are settled and resources are released cleanly

### Requirement: Self-contained executable

The shipped executable SHALL embed the compiled dashboard (served via `resolveStaticDir`) and
the Playwright agent payload (extracted to a platform cache on first use), so no Bun install
is needed at runtime (ADR 0019/0020).

#### Scenario: First browser use from the executable

- **WHEN** the compiled binary needs the agent for the first time
- **THEN** it extracts the embedded agent payload to its cache directory and runs the
  co-process from that absolute filesystem path