# Tasks

## 1. Dependency + detector

- [x] 1.1 Add `@jsquash/webp` (pure WASM WebP codec) to `packages/infrastructure/package.json`
  and run `bun install`. Verify: install succeeds and `import { decode } from "@jsquash/webp"`
  resolves under Bun.
- [x] 1.2 Implement the default-placeholder detector in
  `packages/infrastructure/src/filesystem/` (a sibling of `avatar-cache.ts`, e.g.
  `default-avatar.ts`): decode the WebP to RGBA, compute unique 12-bit quantized colors + mean
  saturation, apply the conservative AND threshold (design D1/D3). Verify: a unit test in
  `packages/infrastructure/tests/` flags a low-detail gray WebP as the default and a
  colorful/high-detail WebP as real, with fixtures generated at runtime (the repo commits no
  image files — mirror `tests/helpers/png-fixture.ts`).

## 2. Cache-side skip

- [x] 2.1 Wire the detector into `cacheOne` in
  `packages/infrastructure/src/filesystem/avatar-cache.ts`: after the WebP bytes are produced and
  before `writeFileSync`, run the check; a default returns `{ key: null, error: null }` and writes
  no file; a decode failure caches (conservative, design D2). Verify: extend
  `packages/infrastructure/tests/avatar-cache.test.ts` — a default-avatar download writes no file
  and returns `key: null`; a real avatar still caches; the existing per-item tolerance tests still
  pass.

## 3. Threshold validation (broad sample)

- [x] 3.1 Run the detector across the existing live avatar cache
  (`~/Library/Application Support/instagram-privacy-manager/avatars`, ~4,699 files, ~205 suspected
  defaults) and confirm the default/real clusters separate with no overlap; finalize the threshold
  constant. Verify: a recorded separation report (default cluster vs. real cluster counts + the
  chosen threshold) BEFORE the cleanup runs — this gates task 6.1.

## 4. Cleanup: repository + routine

- [x] 4.1 Add `clearProfilePicUrls` to the `ProfileRepository` port
  (`packages/application/src/ports.ts`) and `SqliteProfileRepository`
  (`packages/infrastructure/src/database/profile-repo.ts`): set `profile_pic_url = NULL` for the
  given serve references. Verify: a profile-repo test confirms the column is cleared (the
  `COALESCE` upsert cannot do this — design D5).
- [x] 4.2 Implement the cleanup routine (scan `avatarsDir` → detect defaults → remove the flagged
  files → clear their references via 4.1), exposed from `packages/infrastructure`. Verify: a test
  with a temp avatars dir + temp DB — default files removed and references cleared, real files and
  references untouched.

## 5. Cleanup: CLI command

- [x] 5.1 Expose the cleanup as `data cleanup-avatars` in `apps/cli/src/commands/data.ts`, wired
  through the dispatch + help text in `apps/cli/src/index.ts`. Verify: the command dispatches and
  `help` lists it; running it reports the removed/cleared counts.

## 6. Integration + gate

- [x] 6.1 Run `data cleanup-avatars` against the live cache and confirm a previously-default
  account (e.g. `social.ker`) now reports `hasProfilePic: false` in the enriched relationship view.
  Verify: observable behavior (the manual checks left over from `enriched-relationship-view`:
  `hasProfilePic:false` row, gained/lost movement, single-snapshot `movement:null`, scope-denial
  refusal).
- [x] 6.2 Run the full gate from the repo root (`bun install && bun run typecheck && bun run lint
  && bun test --parallel && bun run build`). Verify: green.

## Workflow follow-up

- Run the `doc-sync` skill (merge the `data-collection` / `account-tracking` delta specs on
  archive; update the security review + README test count if they shift).
- Archive the change after the project's review requirements are satisfied.

## Resume notes

- **This session produced the planning artifacts only** (proposal, specs, design, tasks) — no code
  was changed. The detector approach was validated during the live probe: `@jsquash/webp` decodes
  the cached WebP to RGBA; the default placeholder measured 26 quantized colors / 0.05 mean
  saturation vs. real photos at 254–634 colors / 0.14+ (design D1).
- **Decisions are settled in design.md D1–D5** — notably D5: the `mergeProfileObservation`
  "stickiness fix" the change was originally scoped with was DROPPED. `null` is ambiguous (no
  picture vs. download failed), the SQL upsert `COALESCE` re-sticks anyway, and the cache-side
  skip + cleanup already clear every case. Do not re-add a merge change without revisiting D5.
- **Next session, start at task 1.1** (add the dependency), then 1.2 (detector). The live cache is
  at `~/Library/Application Support/instagram-privacy-manager/avatars`; task 3.1's separation
  report must precede the cleanup run (6.1). The app + agent may still be running from the prior
  session — confirm no browser window is open before any probe.