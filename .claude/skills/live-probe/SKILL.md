---
name: live-probe
description: Investigate live Instagram DOM before writing or changing browser-agent selectors. Use when a feature must read or click a real Instagram page and the layout is unknown or suspected to have changed: visible window, the user's own authenticated session, read-only probes with bounded waits — and findings recorded back into the agent file header, feasibility matrix, and fixtures.
---

# Live probe — learn the real DOM before touching the agent

The agent's selectors are written against a *live census*, never imagination.
When a feature needs a page not yet covered (or a covered page that started
failing), probe first, record, then implement.

## 0. Invariants (specs `auth-sessions` + `browser-agent` — never relaxed, even for a "quick look")

- **Authentication is the user's manual act** in the visible window. The probe
  never enters or touches a password, a cookie, or storage state — it launches
  headed Chromium against the account's existing persistent profile (0700) and
  the user logs in if needed.
- **No stealth, no device spoofing, no proxy rotation, no remote-debug port.**
- **Read-only by default.** The probe navigates and reads. The only permitted
  clicks are *read gestures a person would make* (opening one's own follower
  modal via its count). **Never** probe an account-changing click
  (unfollow/remove/toggle) outside the consented supervised flows.
- **A challenge page = stop.** Record the URL/text signature for the
  restriction heuristic if it's a new one; do not click past it.
- One visible window at a time: the persistent profile is locked by whichever
  Chromium holds it — the app must not be running that session while a probe
  script owns the profile.

## 1. Read the map before opening the browser

`packages/infrastructure/src/browser/playwright-agent.mjs` **file header** is
the census (2026-11-18/19): profile-header stat markup, list-modal structure,
trusted-click mechanics, the wbloks "Hide story from" layout, hydration
races. Also `docs/feasibility/instagram-capabilities.md` (dated, live-verified).
Probe only what is *missing* from these — if the answer is already in the
header, go straight to implementation.

## 2. The probe recipe

A throwaway Node script (Playwright, headed, the account's profile dir):

- **Every read is a bounded poll, never one-shot.** Live pages are
  client-rendered shells: profile widgets hydrate ~300 ms after
  `domcontentloaded`, story-page rows ~3.5 s. Pattern:
  ```js
  async function until(page, fn, { deadlineMs = 15_000, pollMs = 300 } = {}) {
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      const value = await page.evaluate(fn);
      if (value !== null && value !== undefined) return value;
      if (Date.now() > deadline) return null; // report "not rendered", move on
      await new Promise((r) => setTimeout(r, pollMs));
    }
  }
  ```
- **Anchor on semantics, never on obfuscated class tokens** (`wbloks_*`
  rotate). Use: `role`, `aria-label`, element text, and structural position
  (e.g. "the new top-level body child whose inner card is
  `role='dialog'`").
- For each target: record (a) the selector/anchor, (b) the hydration wait
  observed, (c) the state encoding (e.g. which icon-mask token = hidden),
  (d) what a click does — and **read the state back after any click** to see
  whether it committed, re-sorted, or re-rendered the list.
- Capture one `page.screenshot()` before and after each click when behavior is
  surprising — identical screenshots are the signature of a silent
  (synthetic-dispatch) click failure; use Playwright's **trusted mouse at the
  element's measured center** for anything that must hit a real handler.

## 3. Record before implementing (this is where the value lands)

In the same session, in this order (see the `doc-sync` skill for the docs):

1. **Agent file header** — append the census bullet(s), dated, in the header's
   existing style (layout facts, state encoding, commit behavior, failure
   modes observed). This is the source of truth for live-DOM facts.
2. **`docs/feasibility/instagram-capabilities.md`** — the dated,
   live-verified capability line for the new page/behavior.
3. **A hermetic fixture** mirroring the live layout (the static `file://`
   fixtures in the browser tests must re-enact the exact structure: the same
   roles, the same state tokens, the same commit/re-sort behavior, the
   hydration delay if it matters to the flow).
4. Only then: implement the agent selectors against the census, and verify
   with the `verify` skill.

## 4. Cleanup

Kill the probe's Chromium and confirm the profile dir is released. The app
respawns its agent with the new code on next use (the respawn gotcha) — if the
agent file changed, the running app's old agent must be dead before testing
the live path.
