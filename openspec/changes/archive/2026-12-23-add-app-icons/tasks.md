# Tasks

## 1. Icon sources and PNGs

- [x] 1.1 Create `apps/dashboard/public/icon-full.svg` — a full-bleed (square, no rounded
  corners, no transparent outside) variant of the brand mark, same colours/geometry as
  `icon.svg`. Verify: the file exists and renders as a full-bleed square.
- [x] 1.2 Create `scripts/gen-icons.mjs` (rasterizes the SVG sources → PNGs with the repo's
  Playwright Chromium) and run it to generate the five PNGs into `apps/dashboard/public/`:
  `icon-96.png` (96, from `icon.svg`), `apple-touch-icon.png` (180, from `icon-full.svg`),
  `icon-192.png` (192, from `icon.svg`), `icon-512.png` (512, from `icon.svg`),
  `icon-maskable-512.png` (512, from `icon-full.svg`). Verify: all five files exist at the
  correct dimensions.

## 2. Hygiene-gate allowlist + documentation

- [x] 2.1 Add an exact-path `IMAGE_ALLOWLIST` (the five PNG paths from 1.2) to
  `scripts/check-no-secrets.mjs` and gate the `image-file` finding on it. Verify:
  `bun scripts/check-no-secrets.mjs` passes with the PNGs present.
- [x] 2.2 Add a regression test to `scripts/check-no-secrets.test.ts`: the five icon paths
  are allowlisted; an arbitrary `foo.png` is not. Verify:
  `bun test scripts/check-no-secrets.test.ts` passes.
- [x] 2.3 Document the exception in `docs/security/review.md` §13 — the allowlisted
  generated brand icons, derived from in-repo text SVGs, containing no personal information.
  Verify: the section names the allowlisted files.

## 3. HTML + manifest wiring

- [x] 3.1 Add the icon links to `apps/dashboard/index.html`: SVG favicon first, then a 96×96
  PNG fallback, then `apple-touch-icon` (no `type` attribute). Verify: the three links are
  present in `<head>`.
- [x] 3.2 Add the PNG icons to `apps/dashboard/public/manifest.webmanifest` (192/512 `any`,
  512 `maskable`), keeping the SVG entry. Verify: the manifest is valid JSON and lists all
  icons.

## 4. Integration verification

- [x] 4.1 Run the repo gate (`bun run typecheck && bun run lint && bun test --parallel && bun
  run build`). Verify: all four pass.
- [x] 4.2 Visual check: open the dashboard and confirm the browser tab shows the brand mark;
  inspect `apple-touch-icon.png` and confirm it is the full-bleed brand mark (not a
  screenshot/blank). Verify: both surfaces show the brand mark.

## Workflow follow-up

- Archive the change (`bunx openspec archive add-app-icons`) once review requirements are
  satisfied — this merges the mobile-pwa + dashboard deltas into the main specs.
- Run the `doc-sync` skill afterwards to sync the periphery (security review, ADR index,
  AGENTS.md module-status table).

## Resume notes

Just attempted: proposed the change `add-app-icons` — all planning artifacts (proposal.md,
the `specs/mobile-pwa` + `specs/dashboard` deltas, design.md, tasks.md) are created and the
change is ready for review. Next session: start the apply workflow and implement the tasks
above — begin with group 1 (icon sources + PNG generation), since the allowlist (group 2)
and the HTML/manifest wiring (group 3) depend on the PNGs existing.