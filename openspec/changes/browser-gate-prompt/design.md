# Design

## Context

See `proposal.md` — Why. The current state that shapes the approach:

- The browser session is per-account with phases `closed | starting | active |
  restricted | error`, exposed via `GET /api/browser/state` and mapped from the
  agent's `describe()` report (`{ active, url, title, looksRestricted }`).
- The agent **already** detects the Instagram login page: `LOGIN_URL_RE` is
  tested against `page.url()` at every navigation to report `not_logged_in`
  during collect/action runs. The URL is already in the session report — the
  adapter currently discards it.
- No dashboard screen checks the session before a browser-dependent action; the
  failure mode is a half-created operation settling to `paused` with an error.
- The dashboard has a reusable `Modal` (native `<dialog>`, focus trap, Esc /
  light-dismiss) and a zustand pattern (`useToastStore`) to follow.
- Security invariants are absolute: authentication is the user's manual act in
  the visible window; the app never enters credentials; a challenge hard-stops
  and is never auto-retried (ADR 0013; specs `auth-sessions`, `browser-agent`).

## Goals / Non-Goals

**Goals:**

- One consistent, in-place prompt before **every** browser-dependent action.
- Proceed silently (no prompt, no re-launch) when the session is already active
  and the user is logged in.
- Auto-continue the original action once the session is ready.
- Preserve the existing user-guided flow when automation is unavailable.

**Non-Goals:**

- Changing how account-changing actions execute — supervised execution with
  read-back verification (ADR 0013) is untouched; the gate is a prerequisite
  checked *before* those actions start.
- Detecting login via DOM scraping, a probe navigation, or anything that reads
  credentials or interacts with the page.
- Changing the operation state machine or the `not_logged_in` → `awaiting_user`
  fallback (it remains the graceful backstop).

## Decisions

### 1. A global gate dialog + store + hook (not per-screen banners)

A single `<BrowserGateDialog>` mounted once in `App.tsx` (next to `ToastHost`),
driven by a small zustand store (`browser-gate-store`) and a `useRequireBrowser`
hook. The store holds the one pending `{ reason, resolve }`; `openGate(reason)`
returns a `Promise<boolean>` that resolves when the dialog completes.

- **Why:** one source of truth for the prompt, consistent across screens,
  survives navigation, and the modal blocks interaction while open. A second
  trigger while a gate is open reuses the pending promise (no stacked dialogs).
- **Alternative considered:** per-screen inline banners — rejected: duplicated
  UI, inconsistent wording, and each screen would re-implement the wait/continue
  logic.

### 2. Login detection reuses the agent's existing login-page signal

The agent's `describe()` adds `onLoginPage: LOGIN_URL_RE.test(url)` (the URL is
already read — zero extra navigation). The adapter maps it to
`loggedIn = active ? !onLoginPage : null`; the port `BrowserSessionState` gains
`loggedIn: boolean | null`; `browserStateSchema` exposes it.

- **Why:** it is the *same* signal the agent already uses to report
  `not_logged_in`, so the gate and the runs agree; it needs no new navigation,
  no DOM scraping, and no credential access.
- **Alternatives considered:** DOM markers (fragile against Instagram changes);
  a probe navigation to a logged-in-only URL (invasive — it would move the
  user's current page). Both rejected.

### 3. Ready = `phase === "active"` AND `loggedIn !== false`; then auto-continue

The pending action proceeds only when the session is active and not explicitly on
the login page. `loggedIn !== false` (rather than `=== true`) keeps the
pre-change behavior as the fallback if the field is ever absent. On ready, the
dialog resolves `true` and the original action runs — the initial Apply/Execute
click already was the consent; opening + logging in are prerequisites.

- **Alternative considered:** require an explicit "Continue" click after login —
  rejected by the user in favor of auto-continue (fewer clicks; the consent
  already happened).

### 4. Confirm the logged-in reading once right after the gate's own launch

Immediately after the gate launches the browser, Instagram's redirect to the
login page may not have fired yet (client-side). The dialog re-checks once
(~1.5 s later, bounded polling) before trusting `loggedIn: true`; if the second
reading shows the login page, it switches to the "log in" state. Readings are
trusted immediately when the session was already active (settled).

- **Why:** avoids a premature start; bounded polling is the spec-sanctioned
  synchronization mechanism (never a one-shot read).
- **Backstop:** even if a premature start slips through, the action's own
  `not_logged_in` detection settles the operation to `awaiting_user` — the
  existing graceful path.

### 5. Capability-aware skip for operation flows

`useOperationFlow` (Privacy, Blocked) and the Operations execute/resume check the
operation type's capability first: `user_guided` (automation unavailable) → skip
the gate and run the existing user-guided flow unchanged. While the capability is
still loading, the gate applies (the safe default).

- **Why:** in the unavailable build the gate would otherwise prompt "Open
  browser" and fail on launch; the user-guided flow must be preserved.
- Collect and story-viewing have no capability, so they rely on decision 6.

### 6. The dialog surfaces the runtime-unavailable reason

When the session state is `closed`/`error` **with a non-null `message`** (the
unavailable-runtime stub always sets one; the real adapter sets `null` when
closed), the dialog shows that message and offers no "Open browser" button —
there is no runtime to launch.

- **Why:** a general fallback for collect / story-viewing (which lack a
  capability check), so they explain the situation instead of failing on launch.

### 7. Fresh state fetch at decision time; faster polling while open

`requireBrowser` does a direct `GET /api/browser/state` (not the cached query) so
it never prompts when the browser is already open. While the dialog is open it
polls via `useBrowserState` at a faster interval (~2 s; the hook gains an
`intervalMs` option — screens keep 5 s). The launch mutation already invalidates
the `["browser"]` query key.

### 8. Gate placement per entry point

- `useOperationFlow.run()` — gate **before prepare** (a cancelled prompt creates
  no operation). Covers Privacy + Blocked.
- Operations execute/resume — gate before `execute`.
- Story Viewer — gate before execute (prepare opens no browser, stays ungated).
- Browser collect — gate replaces the disabled-button pattern.

## Risks / Trade-offs

- **[URL-based detection false-positive right after launch]** (client-side
  redirect race) → confirm with a second poll (decision 4); worst case degrades
  to the existing `not_logged_in` → `awaiting_user` path.
- **[URL-based detection false-positive if the user browses a public page while
  logged out]** → rare; the action still detects `not_logged_in` gracefully.
- **[Adding a required `loggedIn` field to `BrowserSessionState` /
  `browserStateSchema`]** → additive and nullable; the adapter always provides
  it; dashboard + API ship together (single repo/executable), so no version skew.
  Tests that construct the shape are updated.
- **[The gate adds one loopback API call per gated action]** → negligible; it is
  the correctness cost of never prompting when already open.
- **[Auto-continue after login could feel abrupt]** → the dialog states the
  session state explicitly at every step; the user can cancel at any point.

## Migration Plan

No data migration. The change is additive:

- The agent is a spawned co-process — `onLoginPage` takes effect on the next
  agent respawn (no state to migrate).
- `loggedIn` is a new nullable field; existing consumers that ignore it are
  unaffected.
- Rollback is a straight revert (removing the field is safe — nothing persists
  it).