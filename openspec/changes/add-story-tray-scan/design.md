# Design

> See proposal.md — Why. This change is the discovery companion to the story-viewing feature
> (ADR 0024; spec `story-viewing`): it answers "who has stories right now" and feeds targets into
> story-viewing.

## Context

The current state that shapes the approach:

- The agent (`packages/infrastructure/src/browser/playwright-agent.mjs`) dispatches stdio
  JSON-RPC methods (`launch|…|viewStories`); `BrowserSessionPort` exposes them to the application
  layer. Browser behavior lives in the infrastructure/browser layer with role-based selectors and
  bounded polls (spec `browser-agent`).
- Feasibility §5.8 (live-verified 2026-12-07) established the home tray as a receipt-free
  discovery source: the home page's SSR ships a `"tray":[…]` array — per user `{id, seen,
  user:{pk, username, profile_pic_url}}` — mirrored in the DOM as
  `DIV[aria-label="Story by <username>, not seen|seen"]`. Reading it triggers no view-record;
  hovering preloads nothing.
- Followings are collected by the data-collection feature into a snapshot; the tray scan
  cross-references against the latest one.
- Story-viewing already owns target selection, per-run consent, execution, and the opt-in gate —
  the tray scan hands off to it rather than duplicating any of it.

## Goals / Non-Goals

**Goals:**

- A receipt-free, read-only scan that discovers which users have active stories.
- Cross-reference the hits with the latest followings snapshot (keeping only people the user follows).
- An ephemeral snapshot, a dashboard view, and a hand-off into story-viewing.

**Non-Goals:**

- Viewing or downloading story media — that is story-viewing's job; the tray carries no items.
- Persisting scan history or adding a DB table (stories expire in ~24 h).
- Continuous / background scanning — the scan is on-demand.
- Showing tray users the user does not follow (they are filtered out — the view is followings only).

## Decisions

**D1 — Capture source: SSR `"tray":[…]` primary, DOM `aria-label` mirror.** Extract from the home
page's SSR blob first (it carries the seen-state and user ids), falling back to the DOM
`aria-label="Story by …"` scan if the SSR shape is absent. This mirrors story-viewing's
page-document-first capture. **Why:** the SSR is the complete, structured source; the DOM is a
resilience fallback. **Alternative considered:** DOM-only — rejected, it lacks the seen-state
timestamp and user ids the SSR carries.

**D2 — Ephemeral snapshot, no DB table.** The scan result is held in the API's memory per account
for the session: `POST` triggers the scan and returns the snapshot, `GET` re-fetches the current
one. No migration, no table. **Why:** stories expire in ~24 h, so a persisted list goes stale and
would need expiry handling; an ephemeral snapshot plus a visible scan time is honest and simple.
**Alternative considered:** a `story_tray_scan` table — rejected, it ages immediately and adds a
purge path for no user value.

**D3 — Read-only: no interception, no view-record.** The scan navigates to the home feed and reads
the tray. It does NOT install the story-view block — that is story-viewing's, and scoped to it by
spec `browser-agent` ("No interception outside the feature"). No request is intercepted or
aborted. **Why:** the tray is receipt-free by nature; adding interception would be unnecessary and
would cross the browser-agent boundary.

**D4 — Scan shape: one agent method with a bounded poll.** `scanStoryTray(accountId)` navigates to
the home feed and bounded-polls for the tray (deadline + poll interval, per spec `browser-agent`),
then returns the hits. Exposed as a single API call that returns the snapshot. **Why:** the home
feed is one page (no list scrolling like data-collection), so a single call with a bounded poll
suffices; async status-polling would add machinery for little gain.

**D5 — Following cross-reference lives in the use case.** `StoryTrayScanUseCase` calls the agent,
then cross-references the hits against the latest followings snapshot (keeping only people the user
follows; prompting to collect followings when there is no snapshot). **Why:** the cross-reference is
application logic, not browser behavior; keeping it in the use case keeps the agent a pure reader.

**D6 — Dashboard view + hand-off: new-first, click-to-select, one run.** The active-stories view
lists the scan's users with NEW (unseen) stories marked and sorted first (the tray's `seen` field
distinguishes them). Clicking a user selects them as a story-viewing target (several can be
selected); a "view selected" action hands the selected usernames to the existing story-viewing flow
as ONE run (pre-filling its target selection), which enforces the opt-in gate and a single per-run
consent. When the opt-in is off, the hand-off prompts the user to enable it and does not view.
**Why:** story-viewing already owns target selection, consent, and execution; the tray scan should
not duplicate any of it, and batching keeps it to one consent for several targets.

**D7 — Validation probe before implementation.** A fresh read-only probe confirms the tray's
current shape (SSR `"tray":[…]` + DOM mirror) before any code, since the §5.8 census is from
2026-12-07 and Instagram's home layout drifts. It is lighter than story-viewing's Phase 0 gate —
there is no interception to validate, only the tray's current shape.

## Risks / Trade-offs

- **The tray is the home feed's ranked tray, not an exhaustive list of every following with a
  story.** → It is the only receipt-free discovery source; the view is framed as "from your home
  tray," and story-viewing remains available for known targets.
- **The tray shape drifts (Instagram changes).** → D7 probe before implementation; SSR-first with a
  DOM fallback; a bounded poll that reports "no tray found" rather than guessing.
- **Reading the tray surfaces other users' usernames.** → It is the user's own home feed (their
  visible data); no other account's page or private data is read (spec `browser-agent` read scope).
- **The home feed may not render the tray for every account/layout.** → The scan reports "no tray
  found" honestly; it never fabricates hits.

## Migration Plan

None — no data-model change. The validation probe (D7) precedes implementation; rollback is simply
not shipping the feature (it is additive and leaves existing behavior untouched).

## Open Questions

- The exact home-feed URL / navigation the agent should use (instagram.com vs. a feed route) —
  resolved by the D7 probe.
- Whether the SSR tray blob needs de-duplication or ordering beyond `ranked_position` — resolved
  during implementation against the probe output.