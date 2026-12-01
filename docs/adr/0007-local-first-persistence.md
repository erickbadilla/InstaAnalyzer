# ADR 0007: Local-first persistence

- **Status:** accepted
- **Date:** 2026-11-14

## Context

The entire product premise is privacy: the user's Instagram relationships are sensitive data, and
the tool must work **on the user's machine** with nothing sent anywhere. There is no backend
service, no account system, and no cloud. Storage must therefore be local, user-visible, and under
the user's control.

## Decision

- **All state lives in a single per-user data directory** resolved per platform (ADR 0012):
  - macOS `~/Library/Application Support/instagram-privacy-manager`
  - Windows `%APPDATA%\instagram-privacy-manager`
  - Linux `$XDG_DATA_HOME/…` (or `~/.local/share/…`)
  - overridable with `IGPM_DATA_DIR`.
- Inside it: the SQLite database (`0600`, in a `0700` directory) and one `0700` browser-profile
  subdirectory per account (ADR 0008/0009). Nothing else — no caches of remote content, no
  telemetry.
- The directory and its sensitive subdirectories are created with restrictive permissions at startup
  (`ensureAppDataLayout`), so a second local user cannot read the data even on a shared machine.
- **The user owns the data end to end.** `bun data export <file.json>` writes a complete, readable
  JSON copy; `bun data delete --yes` removes the entire directory. There is no lock-in and no
  server-side copy.
- There is **no sync, no backup service, and no network persistence**. The application never phones
  home; the only outbound traffic is the user's own browser talking to Instagram.

## Alternatives considered

1. **Cloud storage / sync.** Rejected outright: it is the direct opposite of the product's privacy
   promise and would make the data an asset an attacker or a vendor could reach.
2. **Browser `localStorage`/IndexedDB only.** Rejected: the CLI (data export, delete,
   browser reset) has no browser, so the source of truth must be a file both the CLI and the local
   server can open.
3. **A hidden fixed path (e.g. always `~/.igpm`).** Rejected: non-conventional paths surprise each
   platform's users and its cleanup tools; the conventional locations keep the data where users
   expect app data to be.

## Consequences

- Durability and backup are the **user's** responsibility; `data export` is the provided mechanism,
  and the README explains it.
- Multi-device use is not a feature: a user who wants the data on another machine exports it
  deliberately; the app has no import counterpart — the browser collection is the only way new
  data enters (ADR 0017).
- The restrictive-permission story is per-platform and is called out in the security review (POSIX
  modes vs. Windows ACLs); the directory is the primary boundary on every platform.
- Deleting the data directory is a complete, sufficient "forget me" — a property a server-backed
  design would not have.
