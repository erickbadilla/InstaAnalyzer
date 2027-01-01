# Design

## Context

See proposal.md — Why. The avatar cache
(`packages/infrastructure/src/filesystem/avatar-cache.ts`) downloads each collected row's
avatar and stores it as a 144px WebP keyed by username. It has no notion of "this is
Instagram's default placeholder," so the placeholder is cached like any picture and
`hasProfilePic` — derived from the stored `profilePicUrl` — reports `true` for accounts
that have no picture.

Constraints that shape the fix:

- **No pixel access in the current stack.** `Bun.Image` (the cache's encoder) exposes only
  transforms and encoded terminals — no raw-pixel or stats method — so a content check needs
  a decoder. `@jsquash/webp` (pure WASM, repackaged from Squoosh) decodes WebP to RGBA and
  was validated under Bun during the probe.
- **Stickiness is enforced twice.** `mergeProfileObservation` keeps the prior `profilePicUrl`
  when the observation is `null` (`observed.profilePicUrl ?? existing`), AND the SQL upsert
  uses `COALESCE(excluded.profile_pic_url, …)`. A `null` observation never clears a stored
  reference at either layer.
- **One reference column serves both paths.** Collect and account-tracking both resolve a
  person to an `instagram_profiles` row (`tracked_snapshot_entries.profile_id` FKs to it), so
  the avatar reference is `instagram_profiles.profile_pic_url` in both cases.

The collect flow: the agent reads each row's signed avatar URL, `cacheAvatars` downloads +
caches it, and the outcome carries the LOCAL cache key (`avatarKey`). The application layer
turns a non-null `avatarKey` into `profilePicUrl = /api/avatars/<key>`; a null `avatarKey`
yields `profilePicUrl = null`. So making `cacheOne` return a null key for a default is enough
to stop a NEW default from ever getting a reference.

## Goals / Non-Goals

**Goals**

- A collect (or scan) that observes the default placeholder caches nothing for that account.
- The ~205 already-cached defaults are removed — file **and** stored reference — without a
  re-collect.
- `hasProfilePic` reflects whether a REAL picture exists.

**Non-Goals**

- An account that later REMOVES a real picture keeps its stale cached file (the cache dedupes
  by filename and never re-checks an existing file). Out of scope — it would require
  re-validating existing files on every collect.
- No change to the merge / `COALESCE` stickiness (see D5).
- No URL- or media-ID-based detection (see D1).

## Decisions

### D1 — Detect by image content, not URL or DOM

The default is served as an ordinary CDN `<img>` with no distinguishing markup (live probe,
2027-01-01), and its CDN bucket / extension can change, so URL / media-ID matching is
fragile. Instead, decode the cached WebP and measure it: the placeholder is a nearly colorless,
low-detail gray silhouette; real photos are colorful and detailed.

`@jsquash/webp` (pure WASM, no native module — consistent with the repo's "no sharp" stance)
decodes to RGBA. Two statistics separate the classes decisively on the probe sample (default:
26 quantized colors, mean saturation 0.05; real photos: 254–634 colors, saturation 0.14+):

- **unique quantized colors** (12-bit: `r>>4, g>>4, b>>4`) — detail / colorfulness.
- **mean saturation** (`(max−min)/max` per pixel) — colorfulness.

A real grayscale photo has low saturation but HIGH color count; a colored logo has low color
count but HIGH saturation. The rule is the **AND** of both being low, so neither is
misclassified.

### D2 — Detection runs in `cacheOne`, before the file is written

After the WebP bytes are produced and before `writeFileSync`, decode them and run the check. A
default returns `{ key: null }` — no file is written, so the account gets no `avatarKey`, no
`profilePicUrl`, and `hasProfilePic: false`. The outcome shape is unchanged; `error` stays
`null` (a default is not a failure). A decode failure is treated as "not a default" (the file
is cached) — conservative: never discard a real picture on a codec hiccup.

The detector is a shared helper (decode → stats → threshold) so the cleanup (D4) uses the exact
same check as the cache.

### D3 — Conservative threshold, calibrated on a broader sample

The probe validated 1 default + 5 real photos. The implementation uses a conservative
threshold — a wide margin below the real-photo range, so a real avatar is never discarded (a
false negative, keeping a default, is the lesser harm) — starting at `uniqueColors < 100 AND
meanSaturation < 0.10`. A task re-runs the check across the whole existing cache (~4,699
files, ~205 suspected defaults) to confirm the separation and finalize the numbers before the
cleanup runs.

### D4 — Cleanup is a one-time CLI command

Existing default files are never re-checked by a collect (the dedupe skips any file that
already exists), so the ~205 need an explicit pass. It is exposed as a CLI command
(`data cleanup-avatars`) rather than a startup task: it decodes every cached file, which is too
slow to run on every start, and an explicit command keeps startup fast and the operation
testable. The command scans `layout.avatarsDir`, removes the files the detector flags, and
clears their stored references (D5). Both collect and tracking references live in
`instagram_profiles.profile_pic_url`, so one pass covers both.

### D5 — Clear references with a new repository method; do NOT touch the merge

`ProfileRepository` has no way to set `profile_pic_url` back to `null` — `upsertMany` uses
`COALESCE`, which keeps the old value. The cleanup adds a targeted method
(`clearProfilePicUrls`) that sets `profile_pic_url = NULL` for the flagged keys.

The merge / `COALESCE` stickiness is deliberately left alone: `null` is ambiguous (it means
both "no picture" and "no data — download failed / sparse source"), and clearing on `null`
would wipe a good avatar whenever a download fails. With the cache-side skip, a NEW default
account stores `null` from the start (`null ?? null`), and the cleanup clears the EXISTING ones
directly — so the stickiness never needs to change for this fix.

## Risks / Trade-offs

- **[False positive: a real simple/grayscale avatar is flagged as default]** → the AND rule +
  conservative threshold; broad-sample validation; the harm is mild (the picture isn't cached,
  `hasProfilePic: false`).
- **[Instagram changes the placeholder's look]** → detection is content-based, so a new
  placeholder shape would need re-calibration; the threshold task re-validates.
- **[WASM decode cost per avatar]** → avatars are 144×144; decode is sub-millisecond and runs
  inside the collect's existing download/resize step.
- **[Cleanup decodes the whole cache]** → one-time, explicit command; not on the hot path.
- **[Clearing a reference while the file is still served]** → the command removes the file and
  clears the reference together; only `instagram_profiles.profile_pic_url` references avatars.

## Migration Plan

1. Add `@jsquash/webp`.
2. Implement the detector + wire it into `cacheOne` (initial conservative threshold).
3. Broad-sample validation across the existing cache → finalize the threshold.
4. Add `clearProfilePicUrls` to the profile repository (+ port).
5. Implement the `data cleanup-avatars` command (scan → remove → clear).
6. Run the cleanup once against the live cache.

Rollback: the detector is additive (a collect that previously cached a default now caches
nothing); removing the dependency and the `cacheOne` hook reverts to the old behavior. The
cleanup is destructive (it deletes files + clears references), so it runs only after the
threshold is validated; there is no undo, but the files are re-downloadable on a re-collect.