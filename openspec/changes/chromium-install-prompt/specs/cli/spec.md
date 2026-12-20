# Spec Delta

## ADDED Requirements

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