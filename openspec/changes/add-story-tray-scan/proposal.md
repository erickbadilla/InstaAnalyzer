# Proposal

## Why

The story-viewing feature (ADR 0024) silently views and downloads specific accounts' stories —
but the user must already know WHO has a story right now. There is no way to discover which of
the people the user follows currently have active stories. The home feed's stories tray is a clean,
receipt-free discovery source: feasibility §5.8 (live-verified 2026-12-07) found the home page's
SSR ships a `"tray":[…]` array — per user `{id, seen, user:{pk, username, …}}` — telling which
users have active stories plus the viewer's seen-state, and reading it triggers NO view-record
(those fire only when a story is actually opened). This change adds a tray scan that answers
"which of the people I follow have stories right now" and hands the selected targets to the
existing story-viewing feature.

## What Changes

- **New agent method `scanStoryTray`** — navigates to the home feed in the account's visible
  browser and reads the stories tray (the SSR `"tray":[…]` blob as the primary source, the DOM
  `DIV[aria-label="Story by <username>"]` strip as a mirror), returning which users have active
  stories plus the viewer's seen-state. Read-only: no request interception, no view-record, no
  account-changing action.
- **New `StoryTrayScanUseCase`** — runs the scan and cross-references the tray against the latest
  followings snapshot (keeping only the hits that are people the user follows). Results are an
  **ephemeral snapshot** — no new DB table, because stories expire in ~24 h and a persisted list
  goes stale; the user re-scans to refresh.
- **New dashboard screen** — "Active stories": lists only the people the user follows who have
  active stories, with NEW (unseen) stories marked and sorted first; clicking a user selects them,
  and a "view selected" action hands the selection to story-viewing as one run (single consent).
  The hand-off respects the story-viewing opt-in and prompts to enable it when off.
- **New API endpoints** — trigger a scan; fetch the current snapshot (loopback, token-gated like
  every `/api` route).
- **i18n** (en + es) for the new screen.

This change is **not account-changing**: it is read-only discovery. The supervised-execution +
read-back invariants (ADR 0013) do not apply, but the challenge hard-stop does — a challenge or
restriction during the scan stops it for user review (browser-agent: Account safety).

## Capabilities

### New Capabilities

- `story-tray-scan`: discovering which profiles have active stories right now by reading the home
  feed's stories tray (receipt-free), cross-referencing the hits with the people the user follows,
  and handing selected targets off to story-viewing.

### Modified Capabilities

None. The scan is read-only discovery that fits within the browser-agent's existing requirements
(visible user-controlled session, bounded polling, read scope, isolated selectors, account
safety) — it introduces no new agent behavior the way story-viewing's request interception did.
The hand-off reuses story-viewing's existing target selection, so story-viewing's requirements are
unchanged.

## Impact

- **Agent** (`packages/infrastructure/src/browser/`): new `scanStoryTray` method in
  `playwright-agent.mjs` + a tray page adapter (role-based selectors, bounded poll).
- **Application** (`packages/application/`): new `StoryTrayScanUseCase`, a
  `BrowserSessionPort.scanStoryTray` method, and a test fake.
- **API** (`apps/api/`): new story-tray-scan endpoints (loopback, token-gated).
- **Dashboard** (`apps/dashboard/`): new screen/section + queries + i18n (en/es).
- **Data**: no new table, no migration (ephemeral snapshot).
- **Dependencies**: none new.

A fresh **validation probe** of the tray structure precedes implementation (the §5.8 census is
from 2026-12-07 and Instagram's home layout drifts). It is read-only and lighter than
story-viewing's Phase 0 gate — there is no interception to validate, only the tray's current
shape.