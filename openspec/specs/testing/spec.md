# testing

## Purpose

`bun:test` covers backend, domain, application, SQLite, Elysia, React, and Playwright layers.
Browser tests are hermetic (local fixtures, headless, self-skip without Chromium); no live
Instagram account or mutation is ever required in CI.

## Requirements

### Requirement: Layer test coverage

Tests SHALL verify, per layer: **domain** (relationship calculations, normalization, identity,
privacy selection, invariants); **application** (operation preparation, state transitions,
cancellation, recovery, unsupported capabilities); **SQLite** (migrations, transactions,
constraints, isolation); **Elysia** (via `app.handle()`: validation, contracts, error mapping,
API protection, auth, CSRF); **React** (rendering, search, filters, selection, preview, error
feedback).

#### Scenario: Elysia without a server

- **WHEN** Elysia routes are tested
- **THEN** `app.handle()` is used and no listening server is opened

### Requirement: Hermetic Playwright tests

Playwright tests SHALL use local fixture pages (`file://`/loopback) to test browser startup,
navigation, selector handling, unexpected page states, session errors, and cleanup. They
SHALL be headless, SHALL self-skip when Chromium is absent, and SHALL NOT require a live
Instagram account or perform live account mutations in CI.

#### Scenario: Self-skip without Chromium

- **WHEN** Chromium is absent
- **THEN** the browser tests skip rather than fail

### Requirement: Static fixtures, per-run assertions

Fixtures SHALL be static — page state re-initializes on every navigation — so tests SHALL
assert on per-run results, never on environment state across runs.

#### Scenario: State resets on navigation

- **WHEN** a fixture page navigates
- **THEN** its state re-initializes, and assertions do not depend on prior-run state

### Requirement: Test session options

Session options (`*WaitMs`, `*DelaysMs`, `collectionParallelLists`, `actionIncludeStory`)
SHALL exist to shrink production defaults in tests.

#### Scenario: Shrunk timings

- **WHEN** a test runs a supervised flow
- **THEN** waits/delays are reduced via session options rather than production timings

### Requirement: The gate

The verification gate SHALL be `bun install && bun run typecheck && bun run lint && bun test
--parallel && bun run build` (~4 min), run from the repo root after any code change. Markdown-only
changes skip the gate.

#### Scenario: Full gate

- **WHEN** a code change is complete
- **THEN** typecheck, lint, test, and build all pass before it is declared done