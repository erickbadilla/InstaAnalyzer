# ADR 0012: Cross-platform CLI distribution

- **Status:** accepted (superseded in part by 0019 and 0020)
- **Date:** 2026-11-14

## Context

The application must be runnable on macOS, Windows, and Linux as a CLI that starts the local server
and opens the dashboard. The spec's Phase 10 asks us to investigate `bun build --compile`
executables and Playwright browser distribution, and to document platform-specific requirements.

## Decision

- **Source-level distribution is the default:** the repository _is_ the install. `bun install` +
  `bun start` runs everything (Bun executes TypeScript directly — ADR 0001). Every CLI command is
  exposed as a root npm script (`bun start`, `bun import`, `bun data …`); the `bin` entry
  (`instagram-privacy`, with a `#!/usr/bin/env bun` shebang) marks the canonical entry for
  standalone use, since this Bun version does not link workspace bins into the root
  `node_modules/.bin`. No per-platform binaries are published.
- **Platform-specific behavior is concentrated in two places:**
  - data-directory resolution (macOS Application Support / Windows `%APPDATA%` / Linux XDG;
    `IGPM_DATA_DIR` override) — ADR 0007,
  - the one OS shell call that opens the user's browser (`open` / `cmd /c start` / `xdg-open`),
    which is best-effort and degrades to a printed URL.
- **`bun build --compile`** (single-file executables) is **investigated and deliberately not the
  default** yet: it works for the Bun side, but the Playwright agent is a Bun co-process the
  broker spawns by path — a compiled binary must ship it _beside_ itself (a bundler copies it, it
  cannot be inlined), and the Chromium browser is a large user-level download that no executable
  embedding solves. Until a packaging story handles both, source distribution is the honest one.
- **Playwright/Chromium distribution** stays user-level: `browser install`
  downloads a version-matched browser to the platform cache (`~/Library/Caches/ms-playwright` on
  macOS, etc.). `bun doctor` and `bun start` probe for it and degrade to import-only workflows with
  an actionable message when absent — the app never hard-fails on the browser runtime (ADR 0008).

## Alternatives considered

1. **Publish compiled per-platform executables now.** Rejected: the agent- beside-the-binary
   constraint plus the un-embeddable Chromium download make a polished package non-trivial, while
   the target audience (a user running the tool on their own machine) already has — or can get — Bun. Revisit when the feature set stabilizes.
2. **An npm package with a Node entry.** Rejected: it would drag the whole app onto Node (fighting
   ADR 0001) to gain a distribution channel we do not currently need.
3. **A desktop wrapper (Tauri/Electron).** Rejected: the product is a local web app plus a CLI; a
   wrapper adds a second runtime for zero capability.

## Consequences

- Requirements are documented and checked: **Bun** (required for source checkouts), **Chromium**
  (required only for browser sessions; `bun doctor` reports it). The README's platform table lists
  the data-directory paths and permissions per OS.
- A fresh machine gets a working app after `bun install && bun run build && bun start`; browser
  sessions light up once `browser install` has run.
- Because nothing is compiled by default, "upgrade" is `bun install` on the repository — no binary
  replacement, no code-signing story to maintain.
- The one portability landmine (the agent file's path) is encoded in the broker
  (`defaultAgentPath()` resolves relative to the installed package), so a future compiled build only
  needs a copy step, not a redesign.

## Amendment (2026-12-01): superseded in part by ADR 0019

The "compiled executables deliberately not the default yet" decision is **superseded in part** by
[ADR 0019](0019-executable-distribution.md): single-file executables are now built and published to
repo releases on `v*` tag push. Source-level distribution (`bun install && bun start`) remains the
development path and is fully supported. The Chromium user-level download and the agent-beside-binary
constraint are unchanged — both are still true of the shipped executables.

## Amendment (2026-12-01): agent payload embedded — superseded in part by ADR 0020

The "agent-beside-binary constraint" above is **superseded in part** by
[ADR 0020](0020-executable-agent-payload-tarball.md): the agent + `node_modules/{playwright,playwright-core}`
are now embedded in the binary as a tarball and extracted to a platform cache directory on first use
(`resolveAgentPath()`, replacing the broker's `defaultAgentPath()`). The Chromium user-level download is unchanged;
the agent now runs under Bun (no Node runtime requirement).
