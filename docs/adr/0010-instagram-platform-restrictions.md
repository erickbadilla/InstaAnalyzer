# ADR 0010: Instagram platform restrictions

- **Status:** accepted (superseded in part by [ADR 0013](0013-supervised-visible-execution.md),
  2026-11-17, and by [ADR 0017](0017-browser-collection-sole-data-path.md), 2026-12-01 — data
  path)
- **Date:** 2026-11-14

## Context

The tool's _point_ is to act on Instagram (unfollow, remove followers, hide stories, plan post
audiences). But Instagram does not offer an authorized API for these actions, and its platform rules
(and the spec's §16.3) forbid the usual shortcuts: no disguising automation as an official device,
no stealth, no CAPTCHA or challenge bypass, no proxy rotation, no private API scraping, no automatic
retry of restricted requests, and no guarantee of non-suspension. The feasibility study (Phase 1)
confirmed that the only _authorized_ data path is the official "Download your information" export.

## Decision

- **The application performs no unapproved automation.** There is no DOM scraping, no scripted
  clicking, no stealth plugin, no fingerprint spoofing, and no challenge bypass anywhere in the
  codebase. The Playwright browser is a _visible, user-driven_ window (ADR 0008), not an actor.
- Relationship **data** comes from the **visible browser session** (in-session data collection
  the spec authorizes; ADR 0008/0017). The historical source was the **official Instagram data
  export** — a read-only, user-initiated download, the one capability Instagram genuinely
  authorizes — imported by the user (ADR 0007/0009); that import path was removed 2026-12-01
  (ADR 0017). _(Since ADR 0013 a read-only fast path was added under the same authorization the
  spec gives for in-session data collection: the visible session reads the user's own profile —
  header counts, then the list modals opened by clicking a count — and builds a minutes-scale
  snapshot. The browser path only surfaces what the standard UI shows the user. Since ADR 0017
  the official export is no longer part of the app, so this browser path is the sole data path.
  See the feature boundary note in ADR 0008.)_
- Relationship **actions** follow a **human-in-the-loop** model: the application _prepares and
  plans_ (selections, batches, ordering, previews) and _verifies_, and the user performs each real
  Instagram action themselves in the visible browser and confirms the outcome. The app never
  performs **unattended or hidden** clicks. _(Superseded in part by ADR 0013, which adds a
  supervised mode for unfollow/remove-follower: an explicit per-run consent, the user's own visible
  window, human pace, per-item read-back, and a hard stop on any challenge. The user-guided flow
  remains the default and the fallback.)_
- **Restriction detection is report-only.** A conservative heuristic
  (challenge/checkpoint/suspension markers in URL + bounded page text) maps a suspected restriction
  to a `restricted` browser state with a "review it in the browser window" message. The app stops
  and waits; it **never retries, never clicks through, and never escalates** (ADR 0008).
- An explicit **`RelationshipManagementPort`** seam is reserved for a future _authorized_ Instagram
  API. When (and only when) Instagram offers an official capability for an action, an adapter can
  implement the port and the operation moves from user-guided to executor-backed — without touching
  use cases (ADR 0003). _(Since ADR 0013 the port is implemented by the supervised browser adapter;
  `null` — and the fully user-guided workflow — remains the state whenever the browser runtime is
  absent. The `authorized_api` mode branch stays reserved for the official API.)_

## Alternatives considered

1. **DOM-scrape the logged-in session and auto-click.** Rejected: it is unapproved automation
   against fragile private selectors, it violates §16.3 and the terms of service, and it is
   precisely the behavior that gets accounts suspended — the worst possible outcome for a _privacy_
   tool.
2. **Third-party / unofficial Instagram API.** Rejected by the spec ("never use private Instagram
   APIs without authorization") and by basic due diligence: it is a credential and account-safety
   hazard.
3. **Stealth/anti-detection automation.** Rejected outright by the spec; it is detection evasion,
   which the tool must never do.
4. **Do nothing but list data.** Rejected: it would abandon the management half of the product. The
   human-in-the-loop model is the middle path — full local planning and verification, with the user
   as the only actor on Instagram.

## Consequences

- Real actions are **slower** (the user is in the loop) — an accepted cost of not risking the user's
  account. (ADR 0013 adds a supervised fast path for unfollow/remove-follower: the user chooses it
  per run, with the residual platform risk disclosed in the consent wording; the user-guided flow
  remains available for everything else.)
- Verification is honest and two-tier: `user_confirmed` (the user says it happened) vs.
  `externally_verified` (a trustworthy mechanism confirms it). The app never claims an external
  action succeeded without adequate evidence (spec §28).
- The UI and CLI state plainly that the app cannot guarantee an account won't be restricted; the
  `restricted` state and the visible browser give the user the final word.
- If Instagram ever ships an authorized API for these actions, the reserved port makes it a new
  adapter, not a redesign — and the tool can then offer genuinely authorized automation instead of
  stopping short.
