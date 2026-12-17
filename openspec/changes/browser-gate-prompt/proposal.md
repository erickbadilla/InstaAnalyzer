# Proposal

## Why

Every account-changing action (unfollow, remove-follower, hide/include story,
close-friends apply, block/unblock), the story-viewing run, and the data
collection all execute inside the account's visible browser session — but no
screen checks that the session is open (or that the user is logged in) before
starting one. When the session is closed, the action half-creates an operation
that settles to `paused` with an error message, or fails with a confusing toast,
and the user must discover the Browser screen and re-trigger the action by hand.
A consistent, in-place prompt — open the browser, log in, then continue
automatically — removes that dead end on every screen that needs the browser.

## What Changes

- Add a global **browser gate**: before any browser-dependent action the
  dashboard checks the account's session state. When the session is `active`
  **and** the user is logged in, the action proceeds silently — no prompt, no
  re-launch. Otherwise a modal prompts the user to open the browser (and log in
  at the open window), waits for the session to become ready, then
  **auto-continues** the original action. Cancelling aborts cleanly — no
  operation is created.
- Carry a **login-state signal** through the session state: the agent already
  detects the Instagram login page (the same `LOGIN_URL_RE` it uses to report
  `not_logged_in` during runs); the session report now surfaces it as
  `loggedIn`, so the gate can distinguish "window open" from "user logged in".
- Wire the gate into every browser-dependent entry point: Privacy apply,
  Blocked apply, Operations execute/resume, Story Viewer execute, and the
  Browser-screen collect. The gate is **capability-aware**: when automation is
  unavailable (`user_guided`), it is skipped and the existing user-guided flow
  is preserved unchanged.
- The gate's state machine covers `closed`/`error` (open browser), `starting`
  (wait), `active` + not logged in (log in at the window), `active` + logged in
  (continue), and `restricted` (resolve the challenge in the window).

## Capabilities

### New Capabilities

<!-- None — this change modifies existing capabilities. -->

### Modified Capabilities

- `dashboard`: a new **Browser gate prompt** requirement — the dashboard SHALL
  prompt (and wait) before any browser-dependent action when the account's
  session is not open and logged in, and SHALL NOT prompt when it is.
- `browser-agent`: a new **Session login-state reporting** requirement — the
  agent's session report SHALL carry whether the session is sitting on the
  Instagram login page, so the session state can report `loggedIn`.

## Impact

- **Dashboard** (`apps/dashboard`): new gate store, `<BrowserGateDialog>`
  component, and `useRequireBrowser` hook; wiring in `use-operation-flow`,
  Operations, StoryViewer, and Browser screens plus `App.tsx`; a polling-interval
  option on `useBrowserState`; new `gate.*` i18n keys (en + es).
- **Browser agent + adapter** (`packages/infrastructure/src/browser`):
  `describe()` reports `onLoginPage`; `AgentSessionReport` carries it;
  `playwright-session.ts` maps it to `loggedIn`; `unavailable-session.ts`
  returns `loggedIn: null`.
- **Application port** (`packages/application/src/ports.ts`):
  `BrowserSessionState` gains `loggedIn: boolean | null`.
- **API** (`apps/api/src/schemas.ts`): `browserStateSchema` gains `loggedIn`.
- **Tests**: a new dashboard gate test; existing screen tests' fetch routers
  serve `/api/browser/state`; backend session-state tests updated for the new
  field.
- **Account-changing execution is unchanged**: supervised execution with
  read-back verification (ADR 0013) is untouched. The gate is a UX prerequisite
  checked *before* those actions start — never a bypass, never an auto-retry,
  and authentication remains the user's manual act in the visible window.