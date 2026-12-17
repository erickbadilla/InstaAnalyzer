# Proposal

## Why

The Relationships screen warns that its data is stale after 7 days but offers no way to
refresh — the user must leave the screen and navigate to the Browser session screen to
re-collect. At the same time, the Browser screen's collect button is labeled "Fetch
followers & following" while it actually runs the **full** collect (followers + following +
blocked, the third channel of ADR 0023), so the UI understates what the button does. And the
Blocked screen's "Sync lists" button calls the collect mutation directly, bypassing the
browser gate that the dashboard spec requires for *every* browser-dependent action
(including data collection) — with a closed session the user gets a raw error instead of the
gate prompt.

## What Changes

- **New fetch control on the Relationships screen** — a browser-gated button that runs the
  same full collect as the Browser menu (followers + following + blocked; the API exposes no
  targeted run), shows live progress while it runs, and refreshes the relationship views when
  it lands. This is the quick-update path the stale warning currently implies but lacks.
- **Accurate collect wording** — the Browser screen's collect button label changes to state
  that it fetches followers, following **and blocked** (behavior unchanged — it already
  performs the full collect). The new Relationships control is labeled for the data its screen
  presents ("Fetch followers & following") — it still runs the full collect, but the blocked
  list is managed on the Blocked screen. The Blocked screen's existing "Sync lists (incl.
  blocked)" label is already accurate and stays.
- **Browser gate on the Blocked screen's sync button** — route it through the existing
  browser gate like every other browser-dependent action. This is conformance to the
  dashboard spec's existing browser-gate requirement (data collection is explicitly listed);
  the only behavior change is the gate prompt instead of a raw error when the session is not
  ready.

No API, agent, or database changes: all entry points trigger the same existing full collect
(`POST /api/browser/collect`).

This change is **not account-changing**: collect is read-only (it opens the user's own
profile lists and scrolls them). The supervised-execution + read-back invariants (ADR 0013)
do not apply; the challenge hard-stop does — a challenge or restriction during collect stops
the run for user review (data-collection: Challenge-stopped), exactly as today.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `dashboard`: a new requirement — the screens that consume the collected relationship data
  offer an in-place, browser-gated collect refresh (Relationships), and collect controls are
  labeled for the data in context (the Browser primary control names all three lists; the
  Relationships refresh names its screen's relationship data). The Blocked screen's sync
  gating is conformance to the existing browser-gate requirement, not a new requirement.

## Impact

- **Dashboard** (`apps/dashboard/src/`):
  - `screens/Relationships.tsx` — new fetch control (gate + collect mutation + status
    polling + progress/result display).
  - `screens/Browser.tsx` — collect button label (and optionally the blocked count in its
    progress line, which today shows only followers/following).
  - `screens/Blocked.tsx` — sync button routed through `useRequireBrowser`.
  - `i18n/en.ts` + `i18n/es.ts` — new/updated labels.
- **API / application / agent / database**: none — the existing full-collect path is reused
  as-is.
- **Dependencies**: none new.
