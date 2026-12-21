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

### Requirement: Chromium availability at start

When `start` runs, the CLI SHALL check whether the pinned Playwright Chromium is installed
before the server starts. When Chromium is missing and stdin is an interactive terminal, the
CLI SHALL prompt the user to install it now, defaulting to yes. When the user accepts, the CLI
SHALL run the same install flow as `browser install` and then continue startup with a real
browser session. The server SHALL start regardless of the outcome.

#### Scenario: Chromium installed

- **WHEN** the user runs `start` and Chromium is installed
- **THEN** startup continues without a prompt and browser automation is ready

#### Scenario: Chromium missing, user accepts

- **WHEN** the user runs `start`, Chromium is missing, stdin is a terminal, and the user accepts the prompt (including pressing Enter, the default)
- **THEN** the CLI installs Chromium through the agent runtime, re-probes, and continues startup with browser automation ready

#### Scenario: Chromium missing, user declines

- **WHEN** the user declines the prompt
- **THEN** the CLI warns with the install command and continues startup with browser automation unavailable; the server still starts

#### Scenario: Non-interactive stdin

- **WHEN** Chromium is missing and stdin is not a terminal (tests, CI, pipes)
- **THEN** the CLI does not prompt; it warns with the install command and continues startup

#### Scenario: Agent runtime unavailable

- **WHEN** the browser agent runtime itself cannot start, so the Chromium state is unknown
- **THEN** the CLI does not offer the install (installing Chromium would not help) and warns as it does today

#### Scenario: Install fails

- **WHEN** the user accepts the prompt but the install fails (e.g. network error)
- **THEN** the CLI reports the failure and continues startup with browser automation unavailable; the server still starts

#### Scenario: --no-browser does not suppress the prompt

- **WHEN** the user runs `start --no-browser` with Chromium missing on an interactive terminal
- **THEN** the prompt still appears — the flag only skips opening the dashboard URL, and Chromium is still needed for collect runs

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