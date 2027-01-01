# Proposal

## Why

The avatar cache stores Instagram's **default gray placeholder avatar** as if it were a real
profile picture. An account with no profile picture (the primary dead/spam-account signal)
therefore reports `hasProfilePic: true` — the signal is inverted for exactly the accounts the
enriched relationship view exists to flag. A live probe (2027-01-01) confirmed the default is
served as a real CDN `<img>` with no DOM signature, and ~205 of 4,699 cached avatars (~4.4%)
are default placeholders. Pixel analysis separates them decisively (default: 26 quantized
colors, saturation 0.05; real photos: 254–634 colors, saturation 0.14+).

## What Changes

- The avatar cache **detects Instagram's default placeholder avatar and does not cache it** —
  a content check (decode the WebP, count unique colors + mean saturation) runs before the file
  is written. A default-placeholder account ends up with no cached avatar.
- **One-time cleanup** of already-cached defaults: existing placeholder avatars are identified
  with the same check, removed, and their stored picture reference cleared — so already-collected
  accounts (the ~205) become `hasProfilePic: false` without re-collecting.
- New dependency: **`@jsquash/webp`** (pure WASM WebP decoder, no native module — consistent with
  the repo's "no sharp" stance; `Bun.Image` exposes no pixel access).

This change performs **no Instagram account-changing operations** — it only downloads public CDN
images and writes local data (the avatar cache + profile storage). No supervised-execution or
read-back invariant applies (ADR 0013 is not engaged).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `data-collection`: gains a requirement that Instagram's default placeholder is **not** a profile
  picture and SHALL NOT be cached, and that an account whose only avatar is the default ends up
  with no cached picture and no stored picture reference.
- `account-tracking`: gains the same clarification — the default placeholder is not captured
  (treated as absent), since scans share the same cache.

## Impact

- `packages/infrastructure/src/filesystem/avatar-cache.ts` — detection + skip-before-write.
- A one-time cleanup: scan the cache, remove the default files, and clear their stored references
  (a new `ProfileRepository.clearProfilePicUrls` method), exposed as `data cleanup-avatars`.
- New dependency: `@jsquash/webp`.
- `hasProfilePic` in the enriched relationship view (`ai-tools`) becomes trustworthy — its spec is
  unchanged (it still derives from `profilePicUrl !== null`; the stored value is now correct).
- **Pre-existing limitation, out of scope:** the cache dedupes by filename, so an account that
  later *removes* a real picture keeps its stale cached avatar until the file is refreshed. This
  change does not address that direction (it would require re-checking existing files).