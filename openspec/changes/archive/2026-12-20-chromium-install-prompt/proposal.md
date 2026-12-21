# Proposal

## Why

`start` currently discovers a missing Chromium only as a warning: the server comes up with
browser automation unavailable, and the user must separately run `browser install` and restart
to get a working app. First-run users hit a dead end — the dashboard opens but every collect
run reports "unavailable" — with no guided path to fix it. Checking for Chromium at startup and
offering to install it inline removes that dead end.

## What Changes

- `start` checks whether the pinned Playwright Chromium is installed during its environment
  phase (before the server starts).
- When Chromium is missing and stdin is an interactive terminal, the CLI prompts the user to
  install it now (Enter = yes). On acceptance it runs the same install flow as
  `browser install`, then re-probes and continues the normal startup with a real browser
  session.
- Decline, install failure, non-interactive stdin (tests/CI/pipes), or a broken agent runtime
  keep today's behavior: warn and continue with the unavailable stub — the server still starts.
- `--no-browser` does not suppress the prompt (it only skips opening the dashboard URL;
  Chromium is still needed for collect runs).
- Infrastructure: `UnavailableBrowserSession` gains a structured `reason`
  (`"chromium-missing" | "agent-unavailable"`) so the CLI can distinguish "offer the install"
  from "installing won't help" without parsing message strings.
- CLI: `installChromium()` is exported for reuse by `start`; a small `confirm()` prompt helper
  is added to the UI module.

This change does NOT touch account-changing behavior — it is local environment setup (a browser
download), not an Instagram mutation; the supervised-execution and read-back invariants are not
engaged.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `cli`: the Application lifecycle requirement gains Chromium-check-at-start behavior — a new
  requirement/scenario covering the missing-Chromium prompt, the install-and-continue flow, and
  the non-interactive fallback.

## Impact

- `packages/infrastructure/src/browser/unavailable-session.ts` — `reason` field on the stub.
- `packages/infrastructure/src/browser/playwright-session.ts` — set `reason` at the two
  `createBrowserSession` construction sites (additive; existing return contract unchanged).
- `apps/cli/src/commands/browser.ts` — export `installChromium()`.
- `apps/cli/src/ui.ts` — new `confirm()` helper (readline, no dependencies).
- `apps/cli/src/commands/start.ts` — prompt-and-install step in the environment phase.
- Tests: `packages/infrastructure/tests/browser-session.test.ts` (reason assertions).
- No API, database, dashboard, or security-surface changes; no new dependencies.