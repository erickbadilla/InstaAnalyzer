# Proposal

## Why

Instagram records a "Seen" receipt every time a Direct thread is opened — the sender
learns their message was read, and there is no incognito mode. The user wants to read DM
messages **without** triggering that receipt, mirroring the silent story-viewing strategy
(ADR 0024). This is an experimental, opt-in, at-the-user's-own-risk feature; the mechanism
is unproven for Direct, so a Phase 0 live probe is a hard gate before any feature code.

## What Changes

- **New experimental capability `dm-reading`:** a visible-but-automatic browser run that,
  for user-selected threads, opens the thread with the read-receipt **blocked**, captures
  the recent messages, and renders them in a **read-only** dashboard viewer.
- **Phase 0 live probe is a hard gate.** No feature code is written until a throwaway probe
  (gitignored, like the story probes) confirms: (1) the read-receipt is a blockable action
  (GraphQL mutation or WebSocket frame), (2) thread-loading does **not** itself mark the
  thread read as a side effect, and (3) messages are capturable from the page document /
  GraphQL. If the receipt is unblockable or load-marks-read, the feature is abandoned.
- **Two-step flow** (mirroring story-tray-scan → story-viewing): a read-only **inbox scan**
  enumerates threads, then the user picks which to open silently. Each thread's preview is the
  **other participant's** last message — the logged-in user's own are excluded (design D9,
  amended 2026-12-19).
- **Gating:** global opt-in setting (off by default) + per-run consent in the ADR 0013
  disclosure style. Preparation/confirmation never open the browser or block a request.
- **Honest suppression reporting:** "the read-receipt was blocked by the agent (N aborted)"
  — never claimed as externally verified (the sender-side seen state is not read).
- **v1 is recent messages only** (no scroll / pagination). Reel/GIF/link messages render as
  **Instagram-style link-preview cards**: the agent captures the `xma` preview thumbnail and
  downloads it **server-side** to a **session-only** temp folder (the signed fbcdn URL never
  reaches the database / logs / API). Captures are **session-only** (design D8, amended
  2026-12-19): the rows are purged at startup alongside the temp media, so a re-read never
  duplicates a previous session's captures. The card is **clickable** — the
  agent also captures the `xma` tap-through permalink (`target_url`, host-guarded to a public
  https instagram.com URL) and stores it with the row, so the card opens the reel in a new tab.
- **Out of scope — replying is deferred.** Sending a message is an account-changing action
  with a separate feasibility wall (an out-of-UI send likely trips Instagram's
  request-authenticity layer, and opening the thread to reply re-fires the receipt). Reply
  will be reconsidered only after the probe, in a separate change.

## Capabilities

### New Capabilities

- `dm-reading`: silent (read-receipt-suppressed) reading of Instagram Direct threads —
  read-only inbox discovery, intercepted thread open, message capture, read-only dashboard
  viewer, opt-in + per-run-consent gating, honest suppression reporting.

### Modified Capabilities

- `browser-agent`: the **Experimental request interception** requirement is currently scoped
  to `story-viewing` only and states interception "SHALL NOT be used for any other feature or
  purpose." It is amended so the read-only, consent-gated interception carve-out also covers
  the `dm-reading` read-receipt block. The Account-safety requirement is unchanged; the
  carve-out stays read-only (no account-changing interception is authorized).

## Impact

- **Not account-changing.** v1 is read-only — it reads DMs and *prevents* a receipt rather
  than performing an account action, exactly like story-viewing (ADR 0024). The supervised
  execution + read-back invariants (ADR 0013) do **not** apply to v1; the deferred reply
  feature would be account-changing and would then fall under ADR 0013.
- **Agent** (`packages/infrastructure/src/browser/playwright-agent.mjs`): new inbox-scan and
  `readDMs` methods, read-receipt interception, message capture, server-side `xma` preview
  thumbnail download (the signed URL never crosses the agent boundary), and host-guarded
  `target_url` tap-through capture (a public instagram.com permalink, persisted with the row).
- **Docs:** a new ADR (probe outcome + decision), a feasibility-doc DM section, and
  agent-header census entries.
- **Dashboard / API / DB / settings:** a read-only DM viewer screen (with media preview cards that
  open the reel), new loopback endpoints (incl. a temp-file serve endpoint), a messages table (with
  media temp path + tap-through columns), and an opt-in toggle.
- **Sensitive data:** DM message text must never reach logs/stderr — stricter redaction than
  the story diagnostics (which safely logged usernames / `product_type`). Data files stay
  0700/0600; the API stays loopback-only with a per-startup token.