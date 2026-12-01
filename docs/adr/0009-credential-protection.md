# ADR 0009: Credential protection

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The application manages Instagram _relationships_, which means it touches accounts that require
authentication. Instagram credentials are among the most sensitive data a user holds. The spec is
explicit (and the security acceptance criteria repeat it): **never collect passwords, never automate
password entry, never intercept authentication submissions, never harvest session cookies, never
read passwords from other browsers.**

## Decision

- **The application never sees credentials, in any form.** There is no password field, no credential
  input, and no credential storage anywhere in the codebase. Authentication is _always_ the user's
  manual act in the visible browser window (ADR 0008).
- The only place an Instagram session _can_ exist is inside the browser's own per-account profile
  directory, which:
  - is created `0700` and lives outside the database (ADR 0007),
  - is opaque to the application — the adapter launches the context and reads only URL/title/bounded
    text; it never reads cookies or storage,
  - is deleted whole when the account is deleted or on `bun browser reset`.
- **Application-local tokens** (the loopback session token — see the security review, §1) are a
  separate, much weaker secret: 256-bit, generated per startup, held in memory only, never
  persisted, and scoped to the local process. They protect the local API from _other local actors_;
  they are not Instagram credentials and grant nothing to Instagram.
- Defense in depth for anything resembling a secret: error messages from the browser adapter are
  redacted (`password`/`token`/`cookie`/`sessionid` → `[redacted]`) before reaching the API or logs
  (ADR 0008).

## Alternatives considered

1. **Ask the user to paste their Instagram password / email a code.** Rejected by the spec; it would
   make the app a credential handler and a far more attractive target, and it is exactly the
   behavior Instagram's restrictions are designed to prevent.
2. **Have the app read and manage the session cookie itself.** Rejected by the spec ("never harvest
   session cookies"); it would turn the local database into a credential store and defeat the whole
   point of keeping authentication in the browser.
3. **Use an official Instagram OAuth token.** Rejected as the _primary_ mechanism: Instagram does
   not expose the account-management capabilities this tool needs (unfollow, remove-follower, story
   privacy) through an authorized API (ADR 0010), and token storage reintroduces a credential store.
   The seam exists for a future authorized capability, but the default is manual, in-browser
   authentication.

## Consequences

- The user logs in manually once per account profile; the browser remembers the session, and the app
  never handles the credential that makes that work.
- If Instagram flags or invalidates a session, the remedy is the user's own (log in again, or
  `bun browser reset` for a clean profile) — the app can detect and _report_ a restricted state, but
  it never tries to fix authentication itself.
- The database is safe to treat as "only relationship data": a leaked or exported copy contains
  usernames and lists, **never** a way to sign in.
- This is a hard product constraint, not a performance trade-off: any future feature that would
  require the app to hold credentials is out of scope by design.
