# Proposal

## Why

The Followers, Following, and Blocked lists render initials instead of profile pictures, while
the story-tray scan shows each user's photo. People can't be identified at a glance in the lists
that matter most for cleanup. The tray scan gets away with hotlinking a signed fbcdn URL because
its result is ephemeral; the lists are persisted, and signed avatar URLs **expire and can carry
session material**, so they can never be stored the way the tray scan delivers them. The lists need
a durable path: download the picture at capture time, keep a small local copy, serve it loopback-only.

## What Changes

- The browser collect run now captures each collected person's profile picture. It reads the
  avatar URL from every list row (the followers/following modal and the blocked-accounts page —
  both render the avatar as a native `<img>` with a signed fbcdn `src`, confirmed by live probe
  2026-12-17), then downloads and processes it **at capture time**, before the signed URL expires.
- Each picture is resized and re-encoded to **WebP** with Bun's built-in `Bun.Image` (zero new
  dependencies) into a local avatar cache (`<dataDir>/avatars/`, 0700 dir / 0600 files). Existing
  avatars are not re-downloaded (re-collects stay fast).
- **Signed URLs are never persisted** — not in the database, logs, or dashboard. The cache holds
  only small local WebP files; the database stores a local serve URL, never the signed source.
- A new loopback, token-gated, traversal-safe endpoint (`GET /api/avatars/:key`) serves the cached
  pictures. The Relationships and Blocked lists display them — the dashboard already renders an
  `<Avatar>` with an initials fallback, so no new UI is introduced.
- `instagram_profiles.profile_pic_url` (always `null` from browser collect until now) stores the
  local serve URL. No schema change.

This change is **read-only**: it reads avatar URLs from pages the collect already opens and fetches
public CDN images server-side. It performs **no account-changing action** (no ADR 0013 supervised
flow is touched), and the browser read stays read-only and human-paced — the download is a
server-side fetch, not a browser interaction.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `data-collection`: the collect run gains a profile-picture capture step — it reads each row's
  avatar URL and downloads/processes it into a local cache at capture time, with signed URLs never
  persisted. (New requirement; the existing read-only / human-paced / snapshot requirements are
  unchanged.)

## Impact

- **Agent** (`playwright-agent.mjs`): the list-modal row reader and the blocked-page row reader
  capture the avatar `<img>` src (CDN-host allowlist). The 2026-12-07 census note that the blocked
  avatar is a "background-image div" is stale and gets corrected (live probe 2026-12-17: native
  `<img>`).
- **Infrastructure**: a new avatar-cache module (server-side download + `Bun.Image` resize/WebP +
  dedupe), mirroring `story-capture.ts`.
- **API**: a new `GET /api/avatars/:key` endpoint (token-gated, traversal-safe — reuses the
  `resolveUnderRoot` pattern from `story-media.ts`); `browser-collect.ts` maps the local cache path
  to a serve URL instead of `null`.
- **Dashboard**: no UI change (the `<Avatar>` component already renders `profilePicUrl` with an
  initials fallback); avatar `src`s get the session token appended (same as `StoryViewer`).
- **Database**: `profile_pic_url` is populated with a local serve URL (column already exists; no
  migration). Complies with "No secrets in ordinary tables" (signed URLs never stored).
- **Dependencies**: none added (`Bun.Image` is built into Bun; WebP encodes identically on
  macOS/Windows/Linux).